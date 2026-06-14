import CryptoJS from "crypto-js";

/** 计算字符串的 MD5（用于登录密码前端混淆、localStorage key 混淆）。 */
export function md5(text: string): string {
  return CryptoJS.MD5(text).toString();
}
