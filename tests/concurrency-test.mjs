/**
 * 并发/竞态可复现测试（第二类“代码确认但难复现”的问题，转成实证）。
 * 用法：node tests/concurrency-test.mjs   (需后端在 http://localhost:3000 运行 + 有效 DEEPSEEK_API_KEY)
 *
 * 含两类用例：
 *   A. 计费幂等/事务在并发下是否正确 —— 验证本轮修复(期望:通过=绿)
 *   B. 配额竞态(check-then-charge 非原子) —— 复现尚未修复的问题(期望:复现=证据)
 *
 * B 需要把测试账户的 month_used 直接调到接近上限，故用 docker exec 写一次 SQL 作为 setup。
 */
import crypto from "node:crypto";
import { execSync } from "node:child_process";

const BASE = process.env.BASE || "http://localhost:3000";
const PG = process.env.PG_CONTAINER || "ai-agent-pg";
const PG_USER = process.env.PG_USER || "aiagent";
const PG_DB = process.env.PG_DB || "ai_agent";
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
const SUF = Date.now().toString().slice(-7);

let pass = 0;
const fails = [];
function check(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log("  ✅ " + name);
  } else {
    fails.push(name);
    console.log("  ❌ " + name + (extra ? "  → " + extra : ""));
  }
}
function note(name, detail) {
  console.log("  🔎 " + name + (detail ? "  → " + detail : ""));
}
function sec(t) {
  console.log("\n══ " + t + " ══");
}

async function api(path, { method, token, body } = {}) {
  const res = await fetch(BASE + path, {
    method: method || (body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      // 每次运行用独立伪造 IP，避免注册限流跨运行累计(本机=受信代理，XFF 生效)
      "X-Forwarded-For": `10.99.${SUF.slice(0, 2)}.${SUF.slice(2, 4)}`,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data };
}

async function newUser(tagNum) {
  const phone = `13${SUF}${String(tagNum).padStart(2, "0")}`.slice(0, 11);
  const r = await api("/api/auth/register", { body: { phone, password: md5("Pw!" + tagNum) } });
  return { phone, token: r.data?.token, uid: r.data?.user?.id ?? r.data?.uid, raw: r.data };
}

function sql(q) {
  return execSync(`docker exec ${PG} psql -U ${PG_USER} -d ${PG_DB} -t -A -c ${JSON.stringify(q)}`, {
    encoding: "utf8",
  }).trim();
}

async function main() {
  console.log(`目标: ${BASE}  (PG=${PG}/${PG_DB})\n`);

  // 检查 docker/psql 可用（B 用例依赖）
  let pgOk = true;
  try {
    sql("SELECT 1");
  } catch (e) {
    pgOk = false;
    console.log("⚠️  无法连到 PG 容器，B 组(配额竞态)将跳过：" + String(e).split("\n")[0]);
  }

  // ============================================================
  // A. 计费幂等 + 事务在并发下的正确性（验证本轮修复）
  // ============================================================
  sec("A. 并发 mock-pay 同一订单：应只开通一次(幂等+事务)");
  const A = await newUser(1);
  if (!A.token) {
    check("A 注册成功", false, JSON.stringify(A.raw));
  } else {
    const order = await api("/api/billing/orders", { token: A.token, body: { planCode: "standard" } });
    const orderId = order.data?.orderId;
    const N = 12;
    const results = await Promise.all(
      Array.from({ length: N }, () =>
        api(`/api/billing/orders/${orderId}/mock-pay`, { method: "POST", token: A.token }).catch(() => ({
          status: 0,
          data: null,
        })),
      ),
    );
    const firstWins = results.filter((r) => r.status === 200 && r.data?.alreadyProcessed === false).length;
    const idem = results.filter((r) => r.status === 200 && r.data?.alreadyProcessed === true).length;
    note(`并发${N}次 mock-pay`, `首次开通=${firstWins}, 幂等返回=${idem}`);
    check("恰好一次真正开通(firstWins===1)", firstWins === 1, `firstWins=${firstWins}`);
    check("其余均幂等返回(无第二次开通)", firstWins + idem === N, `200合计=${firstWins + idem}/${N}`);

    // 订阅确实升级且只升一次（standard）
    const sub = await api("/api/billing/subscription", { token: A.token });
    check("账户升级为 standard", sub.data?.plan?.code === "standard", JSON.stringify(sub.data?.plan));

    // 营收里这张订单只计一次（金额=2900，不翻倍）—— 用 DB 直接核对该账户已支付订单数
    if (pgOk) {
      const paidCount = sql(
        `SELECT count(*) FROM orders WHERE id=${Number(orderId)} AND status='paid'`,
      );
      check("订单状态恰为 paid 一行(无重复入账)", paidCount === "1", `paid rows=${paidCount}`);
    }
  }

  // ============================================================
  // A2. 越权防护回归：B 不能支付 A 的订单（本轮修复）
  // ============================================================
  sec("A2. 越权防护：他人订单 mock-pay → 404");
  const B = await newUser(2);
  if (A.token && B.token) {
    const ord = await api("/api/billing/orders", { token: A.token, body: { planCode: "pro" } });
    const r = await api(`/api/billing/orders/${ord.data?.orderId}/mock-pay`, { method: "POST", token: B.token });
    check("B 支付 A 的订单被拒为 404", r.status === 404, `status=${r.status}`);
    const aSub = await api("/api/billing/subscription", { token: A.token });
    check("A 未被异常升级到 pro", aSub.data?.plan?.code !== "pro", `A.plan=${aSub.data?.plan?.code}`);
  }

  // ============================================================
  // B. 配额竞态：check-then-charge 非原子 → 并发穿透上限（复现未修复问题）
  // ============================================================
  sec("B. 配额竞态(复现：并发请求能否突破月额度上限)");
  if (!pgOk) {
    note("跳过", "需要 PG 容器访问");
  } else {
    const C = await newUser(3);
    if (!C.token) {
      check("C 注册成功", false, JSON.stringify(C.raw));
    } else {
      // 取该用户账户 id 与月额度上限
      const accId = sql(
        `SELECT a.id FROM accounts a JOIN users u ON u.id=a.owner_user_id WHERE u.phone='${C.phone}'`,
      );
      const quota = Number(
        sql(`SELECT p.quota_tokens FROM accounts a JOIN plans p ON p.id=a.plan_id WHERE a.id=${accId}`),
      );
      // 把 month_used 调到“仅剩 3000 token”——远小于 12 次并发的预扣总量，逼出竞态/越限
      const ROOM = 3000;
      sql(`UPDATE accounts SET month_used=${quota - ROOM} WHERE id=${accId}`);
      note("setup", `account=${accId}, quota=${quota}, 预置 month_used=${quota - ROOM}(仅剩${ROOM})`);

      const conv = await api("/api/conversations", { token: C.token, body: { title: "race" } });
      const cid = conv.data?.id;
      const N = 12;
      const results = await Promise.all(
        Array.from({ length: N }, () =>
          api(`/api/conversations/${cid}/messages`, { token: C.token, body: { content: "写一句话" } }).catch(
            () => ({ status: 0 }),
          ),
        ),
      );
      const ok = results.filter((r) => r.status === 200).length;
      const blocked = results.filter((r) => r.status === 402).length;
      const finalUsed = Number(sql(`SELECT month_used FROM accounts WHERE id=${accId}`));
      note(
        `并发${N}请求(仅剩${ROOM} token)`,
        `成功=${ok}, 402限额拒绝=${blocked}, 最终 month_used=${finalUsed} / 上限=${quota}`,
      );

      // 核心判定：原子实现下，并发绝不能把月用量推过上限。
      //   修复前(check-then-charge 非原子)：finalUsed > quota，竞态穿透。
      //   修复后(原子预扣+对账)：finalUsed <= quota，且部分请求被如实 402 拒绝。
      const overshoot = finalUsed > quota;
      check("并发未穿透月额度上限(finalUsed <= quota)", !overshoot, `finalUsed=${finalUsed} > quota=${quota}`);
      check("额度临界时确有请求被限流拒绝(并非全放行)", blocked > 0, `blocked=${blocked}/${N}`);
      if (overshoot) {
        console.log("  🔴 配额竞态仍存在：并发穿透了上限(check-then-charge 非原子)");
      } else {
        console.log("  🟢 配额已原子化：并发被严格限制在上限内");
      }

      // 还原，避免污染
      sql(`UPDATE accounts SET month_used=0 WHERE id=${accId}`);
    }
  }

  console.log(`\n${"═".repeat(48)}`);
  console.log(`  断言通过 ${pass}${fails.length ? `，失败 ${fails.length}: ${fails.join("; ")}` : ""}`);
  console.log(`${"═".repeat(48)}`);
  process.exit(fails.length ? 1 : 0);
}

main().catch((e) => {
  console.error("测试运行出错:", e);
  process.exit(1);
});
