/**
 * SSRF 防护：模型自主调用的 fetch_url 会去抓任意 URL，
 * 必须拦截指向内网/回环/链路本地/云元数据的地址，否则可被诱导探测内网或窃取云凭证
 * （如 http://169.254.169.254/latest/meta-data/）。
 *
 * 策略：解析 URL → 只允许 http(s) → 解析主机名的真实 IP（含 DNS）→ 任一解析结果落在
 * 私网/保留段即拒绝（防“域名指向内网”的绕过）。注意：fetch 默认跟随跳转，
 * 公网地址 302 到内网仍有残留风险，故 fetch 时改用 redirect:"manual" 由调用方决定是否再校验。
 */
import { lookup } from "node:dns/promises";
import net from "node:net";

/** 判断一个 IPv4/IPv6 字面量是否落在私网/回环/链路本地/保留段。 */
export function isPrivateIp(ip: string): boolean {
  const type = net.isIP(ip);
  if (type === 4) {
    const p = ip.split(".").map(Number);
    if (p.length !== 4 || p.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = p;
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 回环
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 169 && b === 254) return true; // 链路本地 + 云元数据 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // 组播/保留
    return false;
  }
  if (type === 6) {
    const low = ip.toLowerCase();
    if (low === "::1" || low === "::") return true; // 回环 / 未指定
    if (low.startsWith("fe80")) return true; // 链路本地
    if (low.startsWith("fc") || low.startsWith("fd")) return true; // 唯一本地 fc00::/7
    // IPv4 映射地址 ::ffff:a.b.c.d → 取出 v4 再判
    const m = low.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (m) return isPrivateIp(m[1]);
    return false;
  }
  return true; // 非法 IP 视为不安全
}

/** 主机名是否为本地/特殊后缀（无需 DNS 即可拦掉的明显内网名）。 */
function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "localhost") return true;
  if (h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (h === "metadata" || h.endsWith(".metadata.google.internal") || h === "metadata.google.internal") return true;
  return false;
}

export interface SsrfCheck {
  ok: boolean;
  reason?: string;
}

/**
 * 校验一个出站 URL 是否安全（公网、非内网）。
 * 会解析 DNS，确保域名不指向私网（防 DNS 重绑前的静态绕过）。
 */
export async function assertPublicUrl(rawUrl: string): Promise<SsrfCheck> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "无效的 URL" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, reason: "仅支持 http(s) 协议" };
  }
  const host = u.hostname;
  if (isBlockedHostname(host)) return { ok: false, reason: "禁止访问本地/内网地址" };

  // 主机本身就是 IP 字面量：直接判私网
  if (net.isIP(host)) {
    return isPrivateIp(host) ? { ok: false, reason: "禁止访问内网/保留地址" } : { ok: true };
  }

  // 域名：解析全部 A/AAAA，任一落在私网即拒绝
  try {
    const addrs = await lookup(host, { all: true });
    if (!addrs.length) return { ok: false, reason: "域名无法解析" };
    for (const { address } of addrs) {
      if (isPrivateIp(address)) return { ok: false, reason: "域名指向内网/保留地址" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "域名无法解析" };
  }
}
