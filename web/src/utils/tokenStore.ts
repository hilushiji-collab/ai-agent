/**
 * Token 本地存储。
 * 按需求：localStorage 的 key 用 MD5 混淆、value 用 Base64 编码。
 * ⚠️ 注意：这只是"混淆"不是"加密"，能挡肉眼/初级抓包，挡不住真正攻击。
 *         真实安全靠后端 bcrypt + HTTPS + 短有效期。
 */
import { md5 } from "./md5";

// key 用固定串的 md5，避免 storage 里出现 "token" 这种显眼字样
const TOKEN_KEY = md5("ai-agent:token");

export const tokenStore = {
  save(token: string) {
    // 先 encodeURIComponent 兼容特殊字符，再 base64
    localStorage.setItem(TOKEN_KEY, btoa(encodeURIComponent(token)));
  },
  load(): string | null {
    const v = localStorage.getItem(TOKEN_KEY);
    if (!v) return null;
    try {
      return decodeURIComponent(atob(v));
    } catch {
      return null;
    }
  },
  clear() {
    localStorage.removeItem(TOKEN_KEY);
  },
};
