/**
 * 会话/鉴权吊销：token 版本号(全局失效) + jti 撤销名单(单设备登出)。
 *
 * - token 版本号：每用户一个整数。Redis `auth:tv:<uid>` 为热路径缓存，PG `users.token_version` 为持久源。
 *   bump 时写穿 Redis → 即时生效；Redis 故障时回源 PG 读取，保证鉴权可用(不因缓存宕机而全员掉线)。
 * - jti 撤销名单：`auth:revoked:<jti>` = "1"，TTL=token 剩余寿命；仅 Redis，到期自动清。
 */
import { redis } from "../infra/redis";
import { getTokenVersion as dbGetTv, bumpTokenVersion as dbBumpTv } from "../repositories/user.repo";

const TV_CACHE_TTL = 3600; // 版本号缓存秒数(写穿即时刷新，TTL 仅兜底)
const tvKey = (uid: string) => `auth:tv:${uid}`;
const jtiKey = (jti: string) => `auth:revoked:${jti}`;

/** 取当前 token 版本号：优先 Redis，缺失/故障回源 PG 并回填。 */
export async function currentTokenVersion(uid: string): Promise<number> {
  try {
    const cached = await redis.get(tvKey(uid));
    if (cached !== null) return Number(cached);
  } catch {
    // Redis 不可用 → 回源 PG
  }
  const v = await dbGetTv(uid);
  try {
    await redis.set(tvKey(uid), String(v), "EX", TV_CACHE_TTL);
  } catch {}
  return v;
}

/** token 版本号 +1：吊销该用户已签发的全部 JWT(封号/改密/改角色/全局登出)。 */
export async function bumpTokenVersion(uid: string): Promise<void> {
  const v = await dbBumpTv(uid);
  try {
    await redis.set(tvKey(uid), String(v), "EX", TV_CACHE_TTL);
  } catch {
    // 写穿失败也无妨：下次读会回源 PG 拿到新值
  }
}

/** 单设备登出：把该 jti 加入撤销名单，TTL 取 token 剩余寿命。 */
export async function revokeJti(jti: string | undefined, expEpochSec: number | undefined): Promise<void> {
  if (!jti || !expEpochSec) return;
  const ttl = expEpochSec - Math.floor(Date.now() / 1000);
  if (ttl <= 0) return;
  try {
    await redis.set(jtiKey(jti), "1", "EX", ttl);
  } catch {}
}

/** 该 jti 是否已被撤销(单设备登出)。Redis 故障时按"未撤销"处理(全局失效仍由版本号兜底)。 */
export async function isJtiRevoked(jti: string | undefined): Promise<boolean> {
  if (!jti) return false;
  try {
    return (await redis.get(jtiKey(jti))) !== null;
  } catch {
    return false;
  }
}
