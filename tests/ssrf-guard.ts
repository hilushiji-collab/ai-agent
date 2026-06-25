/**
 * SSRF 防护单测（纯逻辑，无需 DB/Redis/LLM）。
 * 运行：npx tsx tests/ssrf-guard.ts
 */
import { isPrivateIp, assertPublicUrl } from "../src/utils/ssrf";

async function main() {
  let ok = true;
  const fail = (...a: unknown[]) => {
    ok = false;
    console.log("FAIL", ...a);
  };

  // 1) IP 字面量判定
  const ipCases: [string, boolean][] = [
    ["169.254.169.254", true], // 云元数据
    ["127.0.0.1", true],
    ["10.1.2.3", true],
    ["172.16.0.1", true],
    ["172.31.255.255", true],
    ["172.32.0.1", false], // 172.32 已出 12 段
    ["192.168.1.1", true],
    ["100.64.0.1", true], // CGNAT
    ["0.0.0.0", true],
    ["8.8.8.8", false],
    ["1.1.1.1", false],
    ["::1", true],
    ["fd00::1", true],
    ["fe80::1", true],
    ["2001:4860:4860::8888", false],
  ];
  for (const [ip, exp] of ipCases) {
    const got = isPrivateIp(ip);
    if (got !== exp) fail("ip", ip, "got", got, "exp", exp);
  }

  // 2) URL 校验（含 DNS 解析）
  const urlCases: [string, boolean][] = [
    ["http://169.254.169.254/latest/meta-data/", false],
    ["http://localhost:8080", false],
    ["http://127.0.0.1", false],
    ["https://foo.local", false],
    ["https://anything.internal", false],
    ["ftp://example.com", false], // 非 http(s)
    ["http://10.0.0.5", false],
    ["not a url", false],
    ["https://example.com", true], // 真实公网域名
  ];
  for (const [u, exp] of urlCases) {
    const r = await assertPublicUrl(u);
    if (r.ok !== exp) fail("url", u, "got", JSON.stringify(r), "exp", exp);
    else console.log(r.ok ? "  ✔ 放行" : "  ⛔ 拦截", u, r.reason ? `(${r.reason})` : "");
  }

  console.log(ok ? "\n✅ SSRF 防护全部通过" : "\n❌ 有用例未通过");
  process.exit(ok ? 0 : 1);
}

main();
