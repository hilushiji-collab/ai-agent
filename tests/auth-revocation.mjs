/**
 * 鉴权吊销专项测试（#1）。
 * 用法：node tests/auth-revocation.mjs   (需后端在 http://localhost:3000 运行)
 *
 * 覆盖：单设备登出 / 全部登出 / 封号即时断访 / 改密失效旧 token / 改角色即时生效 / 正常态不误伤。
 * 自带清理：结束时删除本次创建的测试用户(保持演示库干净)。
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
const sec = (t) => console.log("\n══ " + t + " ══");

async function api(path, { method, token, body } = {}) {
  const res = await fetch(BASE + path, {
    method: method || (body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": `10.77.${SUF.slice(0, 2)}.${SUF.slice(2, 4)}`,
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

const meOk = async (token) => (await api("/api/auth/me", { token })).status === 200;
const me401 = async (token) => (await api("/api/auth/me", { token })).status === 401;

let n = 0;
async function newUser() {
  n += 1;
  const phone = `13${SUF}${String(n).padStart(2, "0")}`.slice(0, 11);
  const pwd = md5("Pw!" + n);
  const r = await api("/api/auth/register", { body: { phone, password: pwd } });
  return { phone, pwd, token: r.data?.token, id: r.data?.user?.id, raw: r.data };
}
const loginToken = async (phone, pwd) => (await api("/api/auth/login", { body: { login: phone, password: pwd } })).data?.token;

async function main() {
  console.log(`目标: ${BASE}\n`);
  const adminToken = await loginToken("admin", md5("admin12345"));
  check("管理员登录拿到 token", !!adminToken);

  const phones = [];

  // 1) 单设备登出：只失效当前 token，另一台仍可用
  sec("1. 单设备登出");
  const u1 = await newUser();
  phones.push(u1.phone);
  const t1a = await loginToken(u1.phone, u1.pwd);
  const t1b = await loginToken(u1.phone, u1.pwd);
  check("登录前两枚 token 均有效", (await meOk(t1a)) && (await meOk(t1b)));
  const lo = await api("/api/auth/logout", { method: "POST", token: t1a });
  check("登出当前设备返回 204", lo.status === 204, `status=${lo.status}`);
  check("被登出的 token 立即失效(401)", await me401(t1a));
  check("同账号另一台设备的 token 不受影响(仍 200)", await meOk(t1b));

  // 2) 全部设备登出：所有旧 token 失效，重新登录可用
  sec("2. 全部设备登出");
  const loAll = await api("/api/auth/logout-all", { method: "POST", token: t1b });
  check("全部登出返回 204", loAll.status === 204, `status=${loAll.status}`);
  check("剩余旧 token 全部失效(401)", await me401(t1b));
  const t1c = await loginToken(u1.phone, u1.pwd);
  check("重新登录的新 token 可用(200)", await meOk(t1c));

  // 3) 管理员封号 → 即时断访
  sec("3. 封号即时生效");
  const u2 = await newUser();
  phones.push(u2.phone);
  check("封号前 token 有效", await meOk(u2.token));
  const dis = await api(`/api/admin/users/${u2.id}`, { method: "PATCH", token: adminToken, body: { status: "disabled" } });
  check("管理员禁用返回 204", dis.status === 204, `status=${dis.status}`);
  check("被禁用用户的旧 token 立即失效(401)", await me401(u2.token));

  // 4) 改密 → 旧 token 失效，新登录可用
  sec("4. 改密失效旧 token");
  const u3 = await newUser();
  phones.push(u3.phone);
  const newPwd = md5("NewPw!" + u3.phone);
  const cp = await api("/api/auth/password", { method: "POST", token: u3.token, body: { oldPassword: u3.pwd, newPassword: newPwd } });
  check("改密返回 204", cp.status === 204, `status=${cp.status} ${JSON.stringify(cp.data)}`);
  check("改密后旧 token 失效(401)", await me401(u3.token));
  check("用新密码登录可用(200)", await meOk(await loginToken(u3.phone, newPwd)));

  // 5) 改角色 → 旧 token 失效；新 token 角色生效
  sec("5. 改角色即时生效");
  const u4 = await newUser();
  phones.push(u4.phone);
  check("升级前普通用户访问后台被拒(403)", (await api("/api/admin/users", { token: u4.token })).status === 403);
  const promo = await api(`/api/admin/users/${u4.id}`, { method: "PATCH", token: adminToken, body: { role: "superadmin" } });
  check("管理员改角色返回 204", promo.status === 204, `status=${promo.status}`);
  check("改角色后旧 token 失效(401，role 不再烤死)", await me401(u4.token));
  const t4 = await loginToken(u4.phone, u4.pwd);
  check("重新登录的新 token 带新角色，可进后台(200)", (await api("/api/admin/users", { token: t4 })).status === 200);

  // 6) 正常态不误伤
  sec("6. 正常态不误伤");
  const u5 = await newUser();
  phones.push(u5.phone);
  check("未发生任何吊销时 token 持续可用", (await meOk(u5.token)) && (await meOk(u5.token)));

  // 清理：删除本次测试用户(直连 PG)
  try {
    const list = phones.map((p) => `'${p}'`).join(",");
    execSync(
      `docker exec -i ai-agent-pg psql -U aiagent -d ai_agent -c "DELETE FROM users WHERE phone IN (${list});"`,
      { stdio: "ignore" },
    );
    console.log(`\n🧹 已清理 ${phones.length} 个测试用户`);
  } catch (e) {
    console.log("\n⚠️ 清理测试用户失败(可手动删):", String(e).split("\n")[0]);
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
