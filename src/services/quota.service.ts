/**
 * ============================================================
 * 三层时间窗额度引擎（P1 改为套餐驱动）
 * ============================================================
 * 三层：近5小时 / 本周 / 本月。放行 = 三层全部未超。
 * 上限来源：套餐(plan)——月度=plan.quota_tokens，周/5h=plan.features。
 * 用量存储：月度=accounts.month_used(PG, 持久)，5h/周=Redis(自带TTL)。
 * 计量口径：以上游真实 token 入账(P1 精确计量, ADR-C2)。
 * ============================================================
 */
import { redis } from "../infra/redis";
import { config } from "../config";
import { Errors } from "../errors";
import { addMonthUsed, reserveMonthUsed, reserveOverage, adjustBalance } from "../repositories/account.repo";
import { planLimits, type AccountWithPlan } from "./account.service";

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

function fiveHourWindow(now: number) {
  const idx = Math.floor(now / FIVE_HOURS_MS);
  const resetAt = (idx + 1) * FIVE_HOURS_MS;
  return { key: idx, resetAt, ttl: Math.ceil((resetAt - now) / 1000) };
}
function weekWindow(now: number) {
  const d = new Date(now);
  const day = (d.getDay() + 6) % 7; // 周一=0
  const monday = new Date(d);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(d.getDate() - day);
  const nextMonday = monday.getTime() + 7 * 24 * 60 * 60 * 1000;
  return { key: monday.getTime(), resetAt: nextMonday, ttl: Math.ceil((nextMonday - now) / 1000) };
}

const key5h = (aid: string, k: number) => `q:5h:${aid}:${k}`;
const keyWk = (aid: string, k: number) => `q:wk:${aid}:${k}`;

/** 三层额度状态（给 /auth/me 用）。 */
export async function getQuotaStatus(acc: AccountWithPlan) {
  const now = Date.now();
  const lim = planLimits(acc);
  const w5 = fiveHourWindow(now);
  const ww = weekWindow(now);

  const used5h = Number((await redis.get(key5h(acc.id, w5.key))) ?? 0);
  const usedWk = Number((await redis.get(keyWk(acc.id, ww.key))) ?? 0);

  return {
    fiveHour: { limit: lim.limit5h, used: used5h, resetAt: new Date(w5.resetAt).toISOString() },
    week: { limit: lim.limitWeek, used: usedWk, resetAt: new Date(ww.resetAt).toISOString() },
    month: {
      limit: lim.limitMonth,
      used: Number(acc.month_used),
      resetAt: new Date(acc.month_reset_at).toISOString(),
    },
    // 超量计费状态：月额度用尽后可继续用、按 pricePerToken 从余额扣费。
    overage: {
      enabled: overageRate(acc) > 0,
      pricePerToken: overageRate(acc),
      balanceCents: Number(acc.balance_cents),
    },
    plan: acc.plan ? { code: acc.plan.code, name: acc.plan.name } : null,
  };
}

/**
 * 发送前校验：任一层超限即抛 402，并说明哪层、何时重置。
 * 例外：本月额度用尽但具备超量条件(套餐可超量 + 钱包有余额)时不拦截，
 *       交由 reserveQuota 精确地从余额预扣放行(避免预检与真实放行口径不一致)。
 */
export async function checkQuota(acc: AccountWithPlan) {
  if (!config.enforceQuota) return;
  const s = await getQuotaStatus(acc);
  const checks: Array<[string, { limit: number; used: number; resetAt: string }]> = [
    ["近5小时", s.fiveHour],
    ["本周", s.week],
    ["本月", s.month],
  ];
  for (const [name, w] of checks) {
    if (w.limit > 0 && w.used >= w.limit) {
      if (name === "本月" && overageAvailable(acc)) continue; // 月度可走超量 → 放行
      const t = new Date(w.resetAt);
      const hh = String(t.getHours()).padStart(2, "0");
      const mm = String(t.getMinutes()).padStart(2, "0");
      throw Errors.paymentRequired(`${name}额度已用尽，将于 ${hh}:${mm} 重置（可升级套餐）`);
    }
  }
}

/** 入账：把本次真实 token 同时累加到三层。 */
export async function chargeQuota(accountId: string, tokens: number) {
  if (tokens <= 0) return;
  const now = Date.now();
  const w5 = fiveHourWindow(now);
  const ww = weekWindow(now);

  const k5 = key5h(accountId, w5.key);
  await redis.incrby(k5, tokens);
  await redis.expire(k5, w5.ttl);
  const kw = keyWk(accountId, ww.key);
  await redis.incrby(kw, tokens);
  await redis.expire(kw, ww.ttl);

  await addMonthUsed(accountId, tokens); // PG 原子自增
}

// ============================================================
// 原子预扣 + 真实用量对账（关闭“先读后扣”并发竞态）
// ============================================================
// 旧的 checkQuota(读) → LLM → chargeQuota(写) 之间存在 TOCTOU：N 个并发请求都读到“未超限”
// 而后一起入账，可穿透上限。改为：发起前按估算 token 原子预扣(任一层超限即 402)，
// 调用结束后用真实 token 对账(delta=真实-估算，可正可负地回填三层)。
// ============================================================

export interface QuotaReservation {
  accountId: string;
  est: number;
  k5: string;
  kw: string;
  enforced: boolean;
  // 超量计费（月额度用尽后从余额扣费的放行）。viaOverage=false 时下列字段无意义。
  viaOverage: boolean;
  overageEstTokens: number; // 本次预扣中“超出配额”的 token 数
  overageReservedCents: number; // 已从余额预扣的金额(分)
  overagePrice: number; // 该套餐超量单价(元/token)，对账时复用
}

/** 该账户是否具备超量条件（套餐允许超量 + 钱包有余额）。 */
function overageRate(acc: AccountWithPlan): number {
  return Number(acc.plan?.overage_price ?? 0);
}
function overageAvailable(acc: AccountWithPlan): boolean {
  return overageRate(acc) > 0 && Number(acc.balance_cents) > 0;
}

/** 估算本次请求 token（保守上界，仅用于预扣；结束后按真实用量对账退还差额）。 */
export function estimateTokens(messages: Array<{ content?: unknown }>, completionBuffer = 512): number {
  let chars = 0;
  for (const m of messages) if (typeof m?.content === "string") chars += (m.content as string).length;
  return Math.ceil(chars / 2) + completionBuffer; // 中英混合的粗略上界 + 补全预留
}

function throwQuota(name: string, resetAtMs: number): never {
  const t = new Date(resetAtMs);
  const hh = String(t.getHours()).padStart(2, "0");
  const mm = String(t.getMinutes()).padStart(2, "0");
  throw Errors.paymentRequired(`${name}额度已用尽，将于 ${hh}:${mm} 重置（可升级套餐）`);
}

/**
 * 发起前原子预扣 est 个 token。任一时间窗超限 → 回滚已扣并抛 402。
 * 返回预扣凭据，调用结束后必须用 settleQuota 对账(无论成功失败)。
 */
export async function reserveQuota(acc: AccountWithPlan, estTokens: number): Promise<QuotaReservation> {
  const accountId = acc.id;
  const est = Math.max(1, Math.ceil(estTokens));
  const base = {
    accountId,
    est,
    viaOverage: false,
    overageEstTokens: 0,
    overageReservedCents: 0,
    overagePrice: overageRate(acc),
  };
  if (!config.enforceQuota) return { ...base, k5: "", kw: "", enforced: false };

  const now = Date.now();
  const w5 = fiveHourWindow(now);
  const ww = weekWindow(now);
  const lim = planLimits(acc);
  const k5 = key5h(accountId, w5.key);
  const kw = keyWk(accountId, ww.key);

  // 1) 近5小时窗：原子自增后判断；超限则回滚自身
  const new5 = await redis.incrby(k5, est);
  await redis.expire(k5, w5.ttl);
  if (lim.limit5h > 0 && new5 > lim.limit5h) {
    await redis.incrby(k5, -est);
    throwQuota("近5小时", w5.resetAt);
  }
  // 2) 本周窗：超限则回滚 周窗 + 5小时窗
  const newWk = await redis.incrby(kw, est);
  await redis.expire(kw, ww.ttl);
  if (lim.limitWeek > 0 && newWk > lim.limitWeek) {
    await redis.incrby(kw, -est);
    await redis.incrby(k5, -est);
    throwQuota("本周", ww.resetAt);
  }
  // 3) 本月窗：PG 条件原子预扣；失败则尝试超量(从余额扣费)，仍不行才回滚两 Redis 窗并 402
  const ok = await reserveMonthUsed(accountId, est, lim.limitMonth);
  if (!ok) {
    const rate = overageRate(acc);
    if (rate > 0) {
      const ov = await reserveOverage(accountId, est, lim.limitMonth, rate);
      if (ov) {
        // 超量放行：月用量已 +est（含超出配额部分），并已从余额预扣 reservedCents
        return {
          ...base,
          k5,
          kw,
          enforced: true,
          viaOverage: true,
          overageEstTokens: ov.overageTokens,
          overageReservedCents: ov.reservedCents,
        };
      }
      // 余额不足以覆盖超量
      await redis.incrby(kw, -est);
      await redis.incrby(k5, -est);
      throw Errors.paymentRequired("本月额度已用尽，钱包余额不足以继续超量使用（请充值或升级套餐）");
    }
    await redis.incrby(kw, -est);
    await redis.incrby(k5, -est);
    throwQuota("本月", new Date(acc.month_reset_at).getTime());
  }

  return { ...base, k5, kw, enforced: true };
}

/**
 * 对账：用真实 token 修正预扣（delta = 真实 - 估算，可正可负）。
 * 失败/中断时传 actualTokens=0 即释放全部预扣。incrby 不影响既有 TTL。
 */
export async function settleQuota(r: QuotaReservation, actualTokens: number): Promise<void> {
  if (!r.enforced) return;
  const actual = Math.max(0, Math.ceil(actualTokens));

  // 超量请求：按真实用量重算超出配额的 token，对钱包余额多退少补。
  //
  // 关键概念：一次请求的 est(估算) 由两段组成 —— 落在剩余配额内的 quotaPart（免费），
  // 和超出配额、要花钱的 overageEstTokens。预扣时已按 overageEstTokens 从余额扣了钱。
  // quotaPart 在预扣那一刻就定死了（= est - overageEstTokens），不随真实用量变。
  // 所以真实花钱的超量 = max(0, 真实总token - quotaPart)，据此重算应扣金额、与预扣多退少补。
  //
  // 举例：剩余配额 100，est=300（→ quotaPart=100, overageEstTokens=200），单价 0.0001 元/token
  //   预扣：200token × 0.0001 × 100 = 2 分（overageReservedCents）
  //   真实只用了 150 → 真实超量 = 150-100 = 50token → 应扣 ceil(50×0.0001×100)=1 分
  //   refund = 2 - 1 = +1 分 → 退回钱包。（estimateTokens 是保守上界，故绝大多数是退、极少补）
  if (r.viaOverage) {
    const quotaPart = r.est - r.overageEstTokens; // 预扣时定死的“免费配额段”
    const actualOverageTokens = Math.max(0, actual - quotaPart); // 真实落在收费段的 token
    const actualOverageCents = Math.ceil(actualOverageTokens * r.overagePrice * 100); // 元/token×100=分，向上取整
    const refund = r.overageReservedCents - actualOverageCents; // >0 退回钱包，<0 追扣
    if (refund !== 0) await adjustBalance(r.accountId, refund);
  }

  const delta = actual - r.est;
  if (delta === 0) return;
  await redis.incrby(r.k5, delta);
  await redis.incrby(r.kw, delta);
  await addMonthUsed(r.accountId, delta);
}
