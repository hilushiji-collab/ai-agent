/**
 * 模型数据访问层（仅 SQL）：models 表。
 * listModels / findByName / createModel / updateModel / deleteModel / countEnabled（启用数，用于约束）。
 * 密钥相关（纯函数，不查库）：decryptModelKey（信封解密出明文）/ modelHasKey（是否配密钥）/ toApiModel（前端脱敏映射，不暴露密钥）。
 */
import { pool } from "../infra/db";
import { encryptSecret, decryptSecret } from "../utils/crypto";

export interface ModelRow {
  id: string;
  name: string;
  alias: string;
  enabled: boolean;
  input_price: string;
  output_price: string;
  base_url: string | null; // 该模型的服务地址(空=用 .env 默认 DeepSeek)
  api_key: string | null; // 旧明文列(过渡用，新数据为空)
  api_key_enc: string | null; // 信封加密：密钥密文
  api_key_dek: string | null; // 信封加密：被 CMK 加密的 DEK
  created_at: Date;
}

/** 解出某模型的明文密钥（仅在内存中使用；优先密文，回退旧明文，再回退 .env）。 */
export function decryptModelKey(m: ModelRow): string | undefined {
  if (m.api_key_enc && m.api_key_dek) return decryptSecret(m.api_key_enc, m.api_key_dek);
  if (m.api_key) return m.api_key; // 过渡：未迁移的旧明文
  return undefined;
}

/** 该模型是否配置了密钥（不暴露密钥本身，BR-密钥1）。 */
export function modelHasKey(m: ModelRow): boolean {
  return !!(m.api_key_enc || m.api_key);
}

export async function listModels(onlyEnabled = false): Promise<ModelRow[]> {
  const r = await pool.query<ModelRow>(
    `SELECT * FROM models ${onlyEnabled ? "WHERE enabled=true" : ""} ORDER BY id ASC`,
  );
  return r.rows;
}

export async function findByName(name: string): Promise<ModelRow | null> {
  const r = await pool.query<ModelRow>("SELECT * FROM models WHERE name=$1", [name]);
  return r.rows[0] ?? null;
}

export async function createModel(m: {
  name: string;
  alias: string;
  enabled: boolean;
  inputPrice: number;
  outputPrice: number;
  baseUrl?: string | null;
  apiKey?: string | null;
}): Promise<ModelRow> {
  // 密钥信封加密后入库；绝不存明文(BR-密钥1)
  const env = m.apiKey ? encryptSecret(m.apiKey) : { enc: null, dek: null };
  const r = await pool.query<ModelRow>(
    `INSERT INTO models(name, alias, enabled, input_price, output_price, base_url, api_key_enc, api_key_dek)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [m.name, m.alias, m.enabled, m.inputPrice, m.outputPrice, m.baseUrl || null, env.enc, env.dek],
  );
  return r.rows[0];
}

export async function updateModel(id: string, fields: Record<string, any>): Promise<void> {
  const allowed: Record<string, string> = {
    alias: "alias",
    enabled: "enabled",
    inputPrice: "input_price",
    outputPrice: "output_price",
    baseUrl: "base_url",
  };
  const sets: string[] = [];
  const vals: any[] = [];
  for (const [k, col] of Object.entries(allowed)) {
    if (fields[k] !== undefined) {
      vals.push(fields[k]);
      sets.push(`${col}=$${vals.length}`);
    }
  }
  // api_key 仅在传入了非空值时才更新（留空=保持原 key 不变）；更新时信封加密
  if (fields.apiKey) {
    const env = encryptSecret(fields.apiKey);
    vals.push(env.enc);
    sets.push(`api_key_enc=$${vals.length}`);
    vals.push(env.dek);
    sets.push(`api_key_dek=$${vals.length}`);
    sets.push(`api_key=NULL`); // 清掉可能残留的明文
  }
  if (!sets.length) return;
  vals.push(id);
  await pool.query(`UPDATE models SET ${sets.join(", ")} WHERE id=$${vals.length}`, vals);
}

export async function deleteModel(id: string): Promise<void> {
  await pool.query("DELETE FROM models WHERE id=$1", [id]);
}

export async function countEnabled(excludeId?: string): Promise<number> {
  const r = await pool.query<{ count: string }>(
    `SELECT count(*) FROM models WHERE enabled=true AND ($1::bigint IS NULL OR id<>$1)`,
    [excludeId ?? null],
  );
  return Number(r.rows[0].count);
}

/** 映射给前端：⚠️ 绝不返回密钥(明文或密文)，只给 hasKey 标记(BR-密钥1)。 */
export function toApiModel(m: ModelRow) {
  return {
    id: m.id,
    name: m.name,
    alias: m.alias,
    enabled: m.enabled,
    inputPrice: Number(m.input_price),
    outputPrice: Number(m.output_price),
    baseUrl: m.base_url,
    hasKey: modelHasKey(m),
  };
}
