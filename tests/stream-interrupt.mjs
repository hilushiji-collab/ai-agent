/**
 * 流式中断计费测试（#2：失败/中断的 LLM 调用不再免费）。
 * 用法：node tests/stream-interrupt.mjs   (需后端在 http://localhost:3000 + 有效 DEEPSEEK_API_KEY)
 *
 * 验证：流式生成中途客户端断开 → 服务端仍按"已消耗(输入+已下发输出)"计费，
 *       而不是 settle(0) 免单（成本泄漏）。
 * 自带清理：删除本次测试用户。
 */
import crypto from "node:crypto";
import { execSync } from "node:child_process";

const BASE = process.env.BASE || "http://localhost:3000";
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
const SUF = Date.now().toString().slice(-7);

let pass = 0;
const fails = [];
const check = (name, cond, extra = "") => {
  if (cond) {
    pass++;
    console.log("  ✅ " + name);
  } else {
    fails.push(name);
    console.log("  ❌ " + name + (extra ? "  → " + extra : ""));
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, { method, token, body } = {}) {
  const res = await fetch(BASE + path, {
    method: method || (body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": `10.66.${SUF.slice(0, 2)}.${SUF.slice(2, 4)}`,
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

const monthUsed = async (token) => Number((await api("/api/billing/subscription", { token })).data?.monthUsed ?? -1);

async function main() {
  console.log(`目标: ${BASE}\n`);
  const phone = `13${SUF}99`.slice(0, 11);
  const pwd = md5("Pw!intr");
  const reg = await api("/api/auth/register", { body: { phone, password: pwd } });
  const token = reg.data?.token;
  check("注册测试用户", !!token, JSON.stringify(reg.data));
  if (!token) return finish([phone]);

  const conv = await api("/api/conversations", { token, body: { title: "interrupt" } });
  const cid = conv.data?.id;

  const before = await monthUsed(token);
  check("初始 monthUsed = 0", before === 0, `before=${before}`);

  // 发起流式，收到若干 delta 后主动断开
  console.log("\n  发起流式生成，收到部分输出后断开连接…");
  const ac = new AbortController();
  let deltas = 0;
  try {
    const res = await fetch(`${BASE}/api/conversations/${cid}/messages/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ content: "请写一段至少200字的详细自我介绍，分点展开。" }),
      signal: ac.signal,
    });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      deltas = buf.split("event: delta").length - 1;
      if (deltas >= 2) {
        ac.abort(); // 中途断开
        break;
      }
    }
  } catch (e) {
    // abort 会让 reader 抛 AbortError，预期内
  }
  check("断开前已收到部分输出(>=2 段)", deltas >= 2, `deltas=${deltas}`);

  // 等服务端结算
  let after = before;
  for (let i = 0; i < 8; i++) {
    await sleep(700);
    after = await monthUsed(token);
    if (after > before) break;
  }
  console.log(`\n  monthUsed: ${before} → ${after}`);
  check("中断后用户被计费(monthUsed > 0，中断不再免费)", after > before, `after=${after}`);
  check("计费量合理(>0 且不超单次上限范围)", after > 0 && after < 50000, `after=${after}`);

  finish([phone]);
}

function finish(phones) {
  try {
    const list = phones.map((p) => `'${p}'`).join(",");
    execSync(`docker exec -i ai-agent-pg psql -U aiagent -d ai_agent -c "DELETE FROM users WHERE phone IN (${list});"`, {
      stdio: "ignore",
    });
    console.log(`\n🧹 已清理 ${phones.length} 个测试用户`);
  } catch {
    console.log("\n⚠️ 清理失败(可手动删)");
  }
  console.log(`\n${"═".repeat(48)}`);
  console.log(`  通过 ${pass}${fails.length ? `，失败 ${fails.length}: ${fails.join("; ")}` : " / 全部通过 🎉"}`);
  console.log(`${"═".repeat(48)}`);
  process.exit(fails.length ? 1 : 0);
}

main().catch((e) => {
  console.error("测试出错:", e);
  process.exit(1);
});
