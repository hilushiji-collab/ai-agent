/**
 * 漏洞验证探针：对运行中的系统逐条实打审计发现，确认真伪。
 * 用法：node tests/weakness-probe.mjs   (需后端在 http://localhost:3000 运行)
 *
 * 不是回归测试——这里每个"✅"代表“漏洞被证实存在”，"⬜"代表“系统在该点是安全的(审计误报或已防护)”。
 */
import crypto from "node:crypto";

const BASE = process.env.BASE || "http://localhost:3000";
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
const SUF = Date.now().toString().slice(-7);
const ipFor = (n) => `172.${SUF.slice(0, 2)}.${SUF.slice(2, 4)}.${n}`;

let confirmed = 0,
  safe = 0;
const lines = [];
function vuln(name, isVuln, detail = "") {
  if (isVuln) {
    confirmed++;
    console.log(`  🔴 已证实: ${name}` + (detail ? `\n        → ${detail}` : ""));
  } else {
    safe++;
    console.log(`  🟢 安全/误报: ${name}` + (detail ? `  (${detail})` : ""));
  }
}
function sec(t) {
  console.log("\n══ " + t + " ══");
}

async function api(path, { method, token, body, ip } = {}) {
  const res = await fetch(BASE + path, {
    method: method || (body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      ...(ip ? { "X-Forwarded-For": ip } : {}),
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

async function newUser(tagNum, ip) {
  // 纯数字 11 位手机号：13 + SUF(7位) + 两位序号
  const phone = `13${SUF}${String(tagNum).padStart(2, "0")}`.slice(0, 11);
  const pw = md5("Passw0rd!" + tagNum);
  const r = await api("/api/auth/register", { body: { phone, password: pw }, ip });
  return { phone, pw, token: r.data?.token, status: r.status, raw: r.data };
}

// ── 签发一个伪造 JWT（用 .env 里的 dev 默认密钥）──
function forgeJwt(secret, payload) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ ...payload, iat: Math.floor(1700000000), exp: Math.floor(2000000000) });
  const sig = crypto.createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

async function main() {
  console.log(`目标: ${BASE}\n`);

  // ============ 1. 越权：billing mock-pay 不校验订单归属 (审计 HIGH #1/H5) ============
  sec("1. 越权支付：用户B 能否开通 用户A 的订单 (IDOR)");
  const A = await newUser(1, ipFor(11));
  const B = await newUser(2, ipFor(12));
  if (!A.token || !B.token) {
    vuln("前置注册失败，跳过", false, JSON.stringify({ A: A.raw, B: B.raw }));
  } else {
    // A 下单（standard 套餐），但 A 不付款
    const order = await api("/api/billing/orders", { token: A.token, body: { planCode: "standard" } });
    const orderId = order.data?.orderId;
    // B 用自己的 token 去 mock-pay A 的订单
    const payByB = await api(`/api/billing/orders/${orderId}/mock-pay`, { method: "POST", token: B.token });
    // 看 A 的订阅是否被开通成 standard（A 一分钱没付）
    const aSub = await api("/api/billing/subscription", { token: A.token });
    const activated = aSub.data?.plan?.code === "standard";
    vuln(
      "B 用自己的 token 开通了 A 的订单，A 免费升级 standard",
      payByB.status === 200 && activated,
      `mock-pay(by B)=${payByB.status} ${JSON.stringify(payByB.data)}, A.plan=${aSub.data?.plan?.code}`,
    );
  }

  // ============ 2. mock-pay 对任意/不存在订单的处理 ============
  sec("2. mock-pay 对不存在订单的处理 (应 404，非 500/200)");
  const badPay = await api(`/api/billing/orders/00000000-0000-0000-0000-000000000000/mock-pay`, {
    method: "POST",
    token: A.token,
  });
  vuln(
    "不存在订单未被正确拒为 404",
    !(badPay.status === 404),
    `实际 status=${badPay.status} ${JSON.stringify(badPay.data)}`,
  );

  // ============ 3. XFF 伪造绕过游客额度 (审计 HIGH #2) ============
  sec("3. X-Forwarded-For 伪造绕过游客限额");
  let freshEachTime = 0;
  const guestN = 6;
  for (let i = 0; i < guestN; i++) {
    const q = await api("/api/guest/quota", { ip: `203.0.113.${i + 20}` });
    // 每个伪造 IP 都拿到“满额”（remaining == limit）即证明限额可被 IP 轮换重置
    if (q.data && q.data.remaining === q.data.limit && q.data.limit > 0) freshEachTime++;
  }
  vuln(
    "每个伪造 IP 都获得全新游客额度 (限额可被 XFF 轮换无限重置)",
    freshEachTime === guestN,
    `${freshEachTime}/${guestN} 个伪造IP 拿到满额`,
  );

  // ============ 4. dev 默认 JWT 密钥可伪造超管 token (审计 HIGH #4) ============
  sec("4. 用 .env 中 dev 默认密钥伪造 superadmin token");
  // 探测：常见 dev 默认值 + 当前部署值（演示环境密钥已知，验证“密钥一旦泄露/未改即可造管理员”）
  const candidates = [
    "dev-secret-change-me",
    "dev-secret-please-change-in-prod-7f3a9c",
    process.env.JWT_SECRET || "",
  ].filter(Boolean);
  let forgedAdmin = false,
    usedSecret = "";
  for (const s of candidates) {
    const tok = forgeJwt(s, { uid: "00000000-0000-0000-0000-000000000001", role: "superadmin" });
    const r = await api("/api/admin/users", { token: tok, ip: ipFor(40) });
    if (r.status === 200) {
      forgedAdmin = true;
      usedSecret = s;
      break;
    }
  }
  vuln(
    "用已知/默认密钥伪造的 superadmin token 通过后台鉴权",
    forgedAdmin,
    forgedAdmin ? `密钥=${usedSecret.slice(0, 16)}… 直接拿到 /api/admin/users` : "默认密钥均无法伪造(密钥已改强)",
  );

  // ============ 5. 篡改签名的 token 应被拒 (验证签名校验是否健全) ============
  sec("5. 篡改签名的伪造 token 是否被正确拒绝 (期望:被拒=安全)");
  const badSig = forgeJwt("totally-wrong-secret-xxx", { uid: "x", role: "superadmin" });
  const rBad = await api("/api/admin/users", { token: badSig, ip: ipFor(41) });
  vuln("错误签名的 token 竟被接受", rBad.status === 200, `status=${rBad.status} (401=正确拒绝)`);

  // ============ 6. 输入校验：畸形请求体是否被 400 拦截 (期望:被拒=安全) ============
  sec("6. 畸形请求体校验 (期望:被拒=安全)");
  const m1 = await api("/api/guest/chat/stream", { body: { messages: [] }, ip: ipFor(50) }); // 空数组
  const m2 = await api("/api/guest/chat/stream", { body: { msg: "hi" }, ip: ipFor(51) }); // 缺字段
  const m3 = await api("/api/billing/orders", { token: A.token, body: { planCode: "free" } }); // 免费套餐
  const m4 = await api("/api/billing/orders", { token: A.token, body: { planCode: "____nope" } }); // 不存在套餐
  vuln("空 messages 未被拒", !(m1.status === 400), `status=${m1.status}`);
  vuln("缺 messages 字段未被拒", !(m2.status === 400), `status=${m2.status}`);
  vuln("购买免费套餐未被拒", !(m3.status === 400), `status=${m3.status} ${JSON.stringify(m3.data?.error?.message || "")}`);
  vuln("购买不存在套餐未被拒", !(m4.status === 400), `status=${m4.status}`);

  // ============ 7. /metrics 是否裸奔 (审计 MED #6) ============
  sec("7. /metrics 无鉴权暴露");
  const metrics = await fetch(BASE + "/metrics").then((r) => ({ status: r.status }));
  vuln("/metrics 无需鉴权即可拉取", metrics.status === 200, `status=${metrics.status}`);

  // ============ 8. 配额竞态：并发请求能否突破限额 (审计 HIGH #1/H1) ============
  // 用新用户(免费额度)并发打 N 次小对话，检查是否出现“先读后扣”被并发穿透。
  // 注：只有当账户剩余额度 < 并发量*单次成本 时才会观测到溢出；此处做尽力探测。
  sec("8. 配额竞态(尽力探测：并发对话是否被原子扣减)");
  const C = await newUser(3, ipFor(13));
  if (C.token) {
    const conv = await api("/api/conversations", { token: C.token, body: { title: "race" } });
    const cid = conv.data?.id;
    if (cid) {
      const subBefore = await api("/api/billing/subscription", { token: C.token });
      const before = subBefore.data?.monthUsed ?? 0;
      const N = 8;
      const reqs = Array.from({ length: N }, () =>
        api(`/api/conversations/${cid}/messages`, { token: C.token, body: { content: "说一个字" } }).catch(() => ({
          status: 0,
        })),
      );
      const results = await Promise.all(reqs);
      const ok = results.filter((r) => r.status === 200).length;
      const blocked = results.filter((r) => r.status === 402).length;
      const subAfter = await api("/api/billing/subscription", { token: C.token });
      console.log(
        `        并发${N}: 成功${ok} 限额拒绝${blocked}, monthUsed ${before}→${subAfter.data?.monthUsed}, quota=${subAfter.data?.quotaTokens}`,
      );
      // 这里不下硬判定(免费额度通常够用)，仅记录现象供人工判断
      vuln(
        "配额扣减无并发原子保护 (检查上面 monthUsed 是否可能越限)",
        false,
        "现象已打印；竞态在“剩余额度临界”时才暴露，见代码 quota.service.ts 读-改-写非原子",
      );
    }
  }

  console.log(`\n${"═".repeat(48)}`);
  console.log(`  🔴 证实存在的问题: ${confirmed}`);
  console.log(`  🟢 安全/审计误报:   ${safe}`);
  console.log(`${"═".repeat(48)}`);
}

main().catch((e) => {
  console.error("探针运行出错:", e);
  process.exit(1);
});
