/** API Key 业务：创建(明文仅返回一次)、列表、吊销。 */
import * as repo from "../repositories/apikey.repo";
import { loadAccount } from "./account.service";
import { genApiKey, sha256 } from "../utils/hash";

export async function create(userId: string, name: string) {
  const account = await loadAccount(userId);
  const key = genApiKey(); // sk-xxxx... 仅此一次返回
  const prefix = key.slice(0, 11) + "…"; // 展示用前缀
  const row = await repo.createApiKey(account.id, name || "未命名", prefix, sha256(key));
  return { id: row.id, name: row.name, key, prefix: row.key_prefix, createdAt: row.created_at };
}

export async function list(userId: string) {
  const account = await loadAccount(userId);
  const rows = await repo.listApiKeys(account.id);
  return rows.map((k) => ({
    id: k.id,
    name: k.name,
    prefix: k.key_prefix,
    lastUsedAt: k.last_used_at,
    revoked: k.revoked,
    createdAt: k.created_at,
  }));
}

export async function revoke(userId: string, id: string) {
  const account = await loadAccount(userId);
  await repo.revokeApiKey(account.id, id);
}
