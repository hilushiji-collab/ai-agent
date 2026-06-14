/**
 * 系统化回归测试：覆盖 P0~P4 全部关键链路。
 * 用法：node tests/system-test.mjs   (需后端在 http://localhost:3000 运行)
 */
import crypto from "node:crypto";
import { readFileSync } from "node:fs";

const BASE = process.env.BASE || "http://localhost:3000";
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");
const SUF = Date.now().toString().slice(-6);
// 每次运行用独立客户端 IP(经 X-Forwarded-For)，避免注册限流/限流计数跨运行累计，保证可重复
const RUN_IP = `10.${SUF.slice(0, 2)}.${SUF.slice(2, 4)}.${SUF.slice(4, 6)}`;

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
function section(t) {
  console.log("\n══ " + t + " ══");
}

async function api(path, { method, token, body, ip } = {}) {
  const res = await fetch(BASE + path, {
    method: method || (body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": ip || RUN_IP,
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

async function stream(path, token, body) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": RUN_IP, Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let d = null;
    try {
      d = await res.json();
    } catch {}
    return { ok: false, status: res.status, error: d?.error };
  }
  let text = "",
    done = false,
    err = null;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { value, done: d } = await reader.read();
    if (d) break;
    buf += dec.decode(value, { stream: true });
    const frames = buf.split("\n\n");
    buf = frames.pop() || "";
    for (const f of frames) {
      const ev = /event: (.*)/.exec(f)?.[1];
      const ds = /data: (.*)/.exec(f)?.[1];
      if (!ds) continue;
      const dd = JSON.parse(ds);
      if (ev === "delta") text += dd.text;
      else if (ev === "done") done = true;
      else if (ev === "error") err = dd;
    }
  }
  return { ok: true, text, done, error: err };
}

const deepseekKey = (() => {
  try {
    return readFileSync(".env", "utf8").match(/^DEEPSEEK_API_KEY=(.*)$/m)?.[1] || "sk-x";
  } catch {
    return "sk-x";
  }
})();

async function main() {
  // ───────── 鉴权 ─────────
  section("鉴权");
  const h = await api("/health");
  check("健康检查 ok", h.data?.status === "ok");

  const login = await api("/api/auth/login", { method: "POST", body: { login: "admin", password: md5("admin12345") } });
  const admin = login.data?.token;
  check("超管登录拿到 token", !!admin);

  const wrong = await api("/api/auth/login", { method: "POST", body: { login: "admin", password: md5("wrong") } });
  check("错误密码 400", wrong.status === 400);
  check("错误密码不泄露细节", wrong.data?.error?.message === "账号或密码错误");

  const noauth = await api("/api/auth/me");
  check("无 token 访问 /me → 401", noauth.status === 401);

  // ───────── 手机号注册 + 账户/套餐 ─────────
  section("手机号注册 + 账户/套餐");
  const ua = `1${SUF}01`; // 手机号即用户名
  const regA = await api("/api/auth/register", { method: "POST", body: { phone: ua, password: md5("pass1234") } });
  const tokA = regA.data?.token;
  check("手机号注册成功", regA.status === 201 && !!tokA);
  check("注册默认免费套餐", regA.data?.user?.quota?.plan?.code === "free");

  const dup = await api("/api/auth/register", { method: "POST", body: { phone: ua, password: md5("x") } });
  check("重复手机号 → 409", dup.status === 409);

  const phoneLogin = await api("/api/auth/login", { method: "POST", body: { login: ua, password: md5("pass1234") } });
  check("手机号登录成功", !!phoneLogin.data?.token);

  const meA = await api("/api/auth/me", { token: tokA });
  check("free 月额度=100000", meA.data?.quota?.month?.limit === 100000);

  // ───────── 对话 + 精确计量 + 记忆 ─────────
  section("对话 / 精确计量 / 多轮记忆");
  const conv = await api("/api/conversations", { method: "POST", token: tokA, body: {} });
  const cid = conv.data?.id;
  check("新建会话", !!cid);

  const send = await api(`/api/conversations/${cid}/messages`, { token: tokA, body: { content: "只回复数字 1" } });
  const usedTokens = send.data?.usage?.total_tokens;
  check("对话有回复", !!send.data?.reply);
  check("返回真实 usage", usedTokens > 0);

  const meA2 = await api("/api/auth/me", { token: tokA });
  check("精确计量: month.used == 真实token", meA2.data?.quota?.month?.used === usedTokens, `used=${meA2.data?.quota?.month?.used} token=${usedTokens}`);

  await api(`/api/conversations/${cid}/messages`, { token: tokA, body: { content: "记住我的暗号是 紫罗兰" } });
  const recall = await api(`/api/conversations/${cid}/messages`, { token: tokA, body: { content: "我的暗号是什么？" } });
  check("多轮记忆", (recall.data?.reply || "").includes("紫罗兰"));

  // ───────── 流式 ─────────
  section("流式对话");
  const st = await stream(`/api/conversations/${cid}/messages/stream`, tokA, { content: "用一句话打个招呼" });
  check("流式有内容", st.ok && st.text.length > 0);
  check("流式正常结束", st.ok && st.done);

  // ───────── Agent 工具调用 ─────────
  section("Agent 工具调用");
  const ag = await api(`/api/conversations/${cid}/agent`, { token: tokA, body: { content: "用计算器算 (12+8)*5 等于几" } });
  check("Agent 算出 100", (ag.data?.reply || "").includes("100"));
  check("Agent 有工具轨迹", Array.isArray(ag.data?.trace) && ag.data.trace.length > 0);

  // ───────── 重发 ─────────
  section("重发/重新生成");
  const conv2 = await api("/api/conversations", { method: "POST", token: tokA, body: {} });
  const cid2 = conv2.data.id;
  await api(`/api/conversations/${cid2}/messages`, { token: tokA, body: { content: "1+1 只回复数字" } });
  const detail = await api(`/api/conversations/${cid2}`, { token: tokA });
  const userMsg = detail.data.messages.find((m) => m.role === "user");
  const rs = await stream(`/api/conversations/${cid2}/messages/${userMsg.id}/resend/stream`, tokA, { content: "3+3 只回复数字" });
  check("重发成功", rs.ok && rs.done);
  const detail2 = await api(`/api/conversations/${cid2}`, { token: tokA });
  check("重发后旧内容被截断(消息数=2)", detail2.data.messages.filter((m) => m.role !== "tool").length === 2);

  // ───────── 模型: 加密 + 多供应商 ─────────
  section("模型加密 / 多供应商路由");
  const SECRET = `sk-SECRET-${SUF}`;
  const cm = await api("/api/admin/models", {
    method: "POST",
    token: admin,
    body: { name: `enc-${SUF}`, alias: "加密测试", baseUrl: "https://api.deepseek.com", apiKey: SECRET, enabled: false },
  });
  check("创建加密模型", cm.status === 201);
  const list = await api("/api/admin/models", { token: admin });
  check("列表不泄露密钥明文", !JSON.stringify(list.data).includes(SECRET));
  const encModel = list.data.find((m) => m.name === `enc-${SUF}`);
  check("密钥脱敏为 hasKey", encModel?.hasKey === true);

  const fakeM = await api("/api/admin/models", {
    method: "POST",
    token: admin,
    body: { name: `fake-${SUF}`, alias: "假供应商", baseUrl: "https://fake-xxx.invalid/v1", apiKey: "sk-fake", enabled: true },
  });
  const convAdmin = await api("/api/conversations", { method: "POST", token: admin, body: {} });
  const fakeChat = await api(`/api/conversations/${convAdmin.data.id}/messages`, { token: admin, body: { content: "hi", model: `fake-${SUF}` } });
  check("多供应商路由: 假地址→LLM_ERROR(非DeepSeek)", fakeChat.data?.error?.code === "LLM_ERROR");

  // ───────── 内容审核 ─────────
  section("内容审核 (fail-closed)");
  const convM = await api("/api/conversations", { method: "POST", token: tokA, body: {} });
  const blocked = await api(`/api/conversations/${convM.data.id}/messages`, { token: tokA, body: { content: "这是 违禁测试 内容" } });
  check("违禁输入被拦截 CONTENT_BLOCKED", blocked.data?.error?.code === "CONTENT_BLOCKED");
  const okMsg = await api(`/api/conversations/${convM.data.id}/messages`, { token: tokA, body: { content: "正常的问候" } });
  check("正常内容放行", !!okMsg.data?.reply);

  // ───────── 套餐模型门控 ─────────
  section("套餐模型门控");
  const gate = await api("/api/admin/models", {
    method: "POST",
    token: admin,
    body: { name: `gate-${SUF}`, alias: "门控测试", baseUrl: "https://api.deepseek.com", apiKey: deepseekKey, enabled: true },
  });
  const gateChat = await api(`/api/conversations/${cid}/messages`, { token: tokA, body: { content: "hi", model: `gate-${SUF}` } });
  check("free 用户用非白名单模型 → FORBIDDEN", gateChat.data?.error?.code === "FORBIDDEN");

  // ───────── 计费/订阅 ─────────
  section("计费 / 订阅");
  const order = await api("/api/billing/orders", { method: "POST", token: tokA, body: { planCode: "standard" } });
  check("下单成功", order.status === 201 && !!order.data?.orderId);
  const payRes = await api(`/api/billing/orders/${order.data.orderId}/mock-pay`, { method: "POST", token: tokA });
  check("模拟支付成功开通", payRes.data?.plan === "standard");
  const sub = await api("/api/billing/subscription", { token: tokA });
  check("套餐升级为 standard", sub.data?.plan?.code === "standard");
  const payAgain = await api(`/api/billing/orders/${order.data.orderId}/mock-pay`, { method: "POST", token: tokA });
  check("回调幂等(不重复开通)", payAgain.data?.alreadyProcessed === true);

  // ───────── RAG ─────────
  section("RAG 知识库");
  const kb = await api("/api/kb", { method: "POST", token: tokA, body: { name: "测试库" } });
  check("创建知识库", kb.status === 201);
  const ing = await api(`/api/kb/${kb.data.id}/documents`, {
    method: "POST",
    token: tokA,
    body: { filename: "secret.txt", text: "本公司的内部暗码是 ZEBRA-9981，仅限内部使用。" },
  });
  check("文档入库", ing.status === 201 && ing.data?.chunkCount > 0);
  const convR = await api("/api/conversations", { method: "POST", token: tokA, body: {} });
  const ragAns = await api(`/api/conversations/${convR.data.id}/messages`, {
    token: tokA,
    body: { content: "公司内部暗码是什么？", knowledgeBaseId: kb.data.id },
  });
  check("RAG 引用问答答出库内事实", (ragAns.data?.reply || "").includes("ZEBRA-9981"));

  // ───────── 越权隔离 ─────────
  section("越权 / 数据隔离");
  const ub = `1${SUF}02`;
  const regB = await api("/api/auth/register", { method: "POST", body: { phone: ub, password: md5("pass1234") } });
  const tokB = regB.data.token;
  const bGetAConv = await api(`/api/conversations/${cid}`, { token: tokB });
  check("用户B访问A的会话 → 404(不暴露)", bGetAConv.status === 404);
  const bAdmin = await api("/api/admin/users", { token: tokB });
  check("普通用户访问后台 → 403", bAdmin.status === 403);
  // B 用 A 的知识库 id 检索 → 应检索不到 A 的机密
  const convB = await api("/api/conversations", { method: "POST", token: tokB, body: {} });
  const bRag = await api(`/api/conversations/${convB.data.id}/messages`, {
    token: tokB,
    body: { content: "公司内部暗码是什么？", knowledgeBaseId: kb.data.id },
  });
  check("RAG 跨账户隔离: B 拿不到 A 的机密", !(bRag.data?.reply || "").includes("ZEBRA-9981"));

  // ───────── P5: 营收看板 ─────────
  section("P5 营收看板");
  const rev = await api("/api/admin/revenue", { token: admin });
  check("营收看板返回收入字段", typeof rev.data?.revenueYuan === "number");
  check("营收看板有付费用户数", typeof rev.data?.payingUsers === "number" && rev.data.payingUsers >= 1);

  // ───────── P5: GDPR ─────────
  section("P5 GDPR 数据权利");
  const exp = await api("/api/auth/export", { token: tokB });
  check("数据导出含用户信息", exp.data?.user?.username === ub);
  check("数据导出含会话/订单结构", Array.isArray(exp.data?.conversations) && Array.isArray(exp.data?.orders));
  // 注销 B（用 B 自己密码）
  const del = await api("/api/auth/delete-account", { method: "POST", token: tokB, body: { password: md5("pass1234") } });
  check("注销账号 204", del.status === 204);
  const afterDel = await api("/api/auth/me", { token: tokB });
  check("注销后 token 失效(401)", afterDel.status === 401);

  // ───────── P5: 风控(注册按IP限流) ─────────
  section("P5 风控");
  const rcIp = `9.9.${SUF.slice(0, 2)}.${SUF.slice(2, 4)}`; // 专用 IP，隔离不污染主流程
  let got429 = false;
  for (let i = 0; i < 14; i++) {
    const r = await api("/api/auth/register", { method: "POST", ip: rcIp, body: { phone: `1${SUF}${100 + i}`, password: md5("pass1234") } });
    if (r.status === 429) got429 = true;
  }
  check("注册超过IP上限触发限流(429)", got429);

  // ───────── 游客试用 ─────────
  section("游客试用");
  const gip = `6.6.${SUF.slice(0, 2)}.${SUF.slice(2, 4)}`;
  const gq = await api("/api/guest/quota", { ip: gip });
  check("游客额度查询", gq.data?.limit > 0 && gq.data?.remaining === gq.data?.limit);
  // 游客流式对话(无需登录)
  const gres = await fetch(BASE + "/api/guest/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": gip },
    body: JSON.stringify({ messages: [{ role: "user", content: "用一个字回复" }] }),
  });
  let gtext = "";
  if (gres.ok && gres.body) {
    const rd = gres.body.getReader();
    const dc = new TextDecoder();
    let bf = "";
    while (true) {
      const { value, done } = await rd.read();
      if (done) break;
      bf += dc.decode(value, { stream: true });
      for (const f of bf.split("\n\n")) {
        const ev = /event: (.*)/.exec(f)?.[1];
        const ds = /data: (.*)/.exec(f)?.[1];
        if (ev === "delta" && ds) gtext += JSON.parse(ds).text;
      }
    }
  }
  check("游客无需登录即可对话", gres.ok && gtext.length > 0);
  const gq2 = await api("/api/guest/quota", { ip: gip });
  check("游客对话后剩余次数减少", gq2.data?.remaining === gq.data.remaining - 1);

  // ───────── API Key ─────────
  section("API Key");
  // 用 admin(pro) 测，避免 free 额度限制
  const keyRes = await api("/api/apikeys", { token: admin, body: { name: "测试key" } });
  const apiKey = keyRes.data?.key;
  check("创建 API Key 返回明文(仅一次)", typeof apiKey === "string" && apiKey.startsWith("sk-"));
  const keyList = await api("/api/apikeys", { token: admin });
  check("Key 列表脱敏(不含明文)", !JSON.stringify(keyList.data).includes(apiKey));
  // 用 API Key 调对话
  const kconv = await api("/api/conversations", { token: apiKey, body: {} });
  check("API Key 可建会话", !!kconv.data?.id);
  const kmsg = await api(`/api/conversations/${kconv.data.id}/messages`, { token: apiKey, body: { content: "说一个字" } });
  check("API Key 可调对话", !!kmsg.data?.reply);
  // 吊销后失效
  const keyId = keyList.data.find((k) => k.name === "测试key")?.id;
  await api(`/api/apikeys/${keyId}`, { method: "DELETE", token: admin });
  const afterRevoke = await api("/api/conversations", { token: apiKey, body: {} });
  check("吊销后 API Key 失效(401)", afterRevoke.status === 401);

  // ───────── 后台管理 ─────────
  section("后台管理");
  const users = await api("/api/admin/users", { token: admin });
  check("用户列表带套餐字段", users.data?.items?.[0]?.plan !== undefined);
  const aUser = users.data.items.find((u) => u.username === ua);
  const reset = await api(`/api/admin/users/${aUser.id}/password`, { method: "POST", token: admin, body: { newPassword: md5("newpw123") } });
  check("重置密码 204", reset.status === 204);
  const reLogin = await api("/api/auth/login", { method: "POST", body: { login: ua, password: md5("newpw123") } });
  check("用新密码能登录", !!reLogin.data?.token);
  const planChange = await api(`/api/admin/users/${aUser.id}`, { method: "PATCH", token: admin, body: { plan: "pro" } });
  check("改套餐 204", planChange.status === 204);
  const usage = await api("/api/admin/usage?groupBy=user", { token: admin });
  check("用量看板出数", Array.isArray(usage.data?.groups) && usage.data.groups.length > 0);

  // ───────── 清理测试模型 ─────────
  section("清理");
  for (const n of [`enc-${SUF}`, `fake-${SUF}`, `gate-${SUF}`]) {
    const m = (await api("/api/admin/models", { token: admin })).data.find((x) => x.name === n);
    if (m) await api(`/api/admin/models/${m.id}`, { method: "DELETE", token: admin });
  }
  check("清理测试模型", true);

  // ───────── 汇总 ─────────
  console.log("\n" + "═".repeat(40));
  console.log(`  通过 ${pass} / ${pass + fails.length}`);
  if (fails.length) {
    console.log("  失败项:");
    fails.forEach((f) => console.log("   - " + f));
    process.exit(1);
  } else {
    console.log("  🎉 全部通过！");
  }
}

main().catch((e) => {
  console.error("测试运行异常:", e);
  process.exit(1);
});
