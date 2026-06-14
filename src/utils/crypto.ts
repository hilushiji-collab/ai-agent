/**
 * 信封加密（对应技术文档 §5.2 / ADR-C3）。
 * - CMK：主密钥，从 config.masterKey 派生 32 字节（生产环境应放 KMS/密管，不进代码库）。
 * - DEK：每条密钥随机生成的数据密钥；用 DEK 加密明文，用 CMK 加密 DEK。
 * 库里只存两段密文(api_key_enc + api_key_dek)，明文绝不落库/落日志(BR-密钥1)。
 */
import crypto from "node:crypto";
import { config } from "../config";

// 主密钥(CMK)：把任意长度的 masterKey 哈希成固定 32 字节
const CMK = crypto.createHash("sha256").update(config.masterKey).digest();

// AES-256-GCM 加密：输出 base64(iv | authTag | ciphertext)
function aesEnc(key: Buffer, data: Buffer): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(data), c.final()]);
  const tag = c.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64");
}
function aesDec(key: Buffer, b64: string): Buffer {
  const blob = Buffer.from(b64, "base64");
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const ct = blob.subarray(28);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

/** 信封加密一段明文 → 返回两段密文。 */
export function encryptSecret(plaintext: string): { enc: string; dek: string } {
  const dek = crypto.randomBytes(32); // 数据密钥
  return {
    enc: aesEnc(dek, Buffer.from(plaintext, "utf8")), // 用 DEK 加密明文
    dek: aesEnc(CMK, dek), // 用 CMK 加密 DEK
  };
}

/** 解密：先用 CMK 解出 DEK，再用 DEK 解出明文（仅在内存中使用）。 */
export function decryptSecret(enc: string, dek: string): string {
  const rawDek = aesDec(CMK, dek);
  return aesDec(rawDek, enc).toString("utf8");
}
