/** 模型管理业务。支持多供应商(每个模型自带 baseUrl + apiKey)。 */
import * as repo from "../repositories/model.repo";
import { addAudit } from "../repositories/audit.repo";
import { MODEL } from "../infra/llm";
import { Errors } from "../errors";

/** 给用户切换用：仅启用模型，精简字段(不含地址/密钥)。 */
export async function listForUser() {
  const rows = await repo.listModels(true);
  return rows.map((m) => ({ id: m.id, name: m.name, alias: m.alias }));
}

/** 超管：全部模型(密钥已脱敏为 hasKey)。 */
export async function listAll() {
  return (await repo.listModels(false)).map(repo.toApiModel);
}

export interface Provider {
  name: string;
  baseUrl?: string;
  apiKey?: string;
}

/**
 * 解析本次该用哪个模型 + 它的服务地址/密钥。
 * 优先级：请求显式指定 → 会话上次用的 → 第一个启用的 → .env 默认(DeepSeek)。
 * 若请求显式指定但该模型不可用 → 报错。
 */
// 把一行模型记录转成调用所需的 Provider（密钥在此解密，仅内存使用）
function toProvider(m: repo.ModelRow): Provider {
  return { name: m.name, baseUrl: m.base_url ?? undefined, apiKey: repo.decryptModelKey(m) };
}

export async function resolveModel(reqModel?: string, convModel?: string | null): Promise<Provider> {
  if (reqModel) {
    const m = await repo.findByName(reqModel);
    if (!m || !m.enabled) throw Errors.badRequest("该模型已下架，请重新选择");
    return toProvider(m);
  }
  if (convModel) {
    const m = await repo.findByName(convModel);
    if (m && m.enabled) return toProvider(m);
  }
  const enabled = await repo.listModels(true);
  if (enabled[0]) return toProvider(enabled[0]);
  return { name: MODEL }; // 没有任何模型 → 回退 .env 默认
}

export async function create(actorId: string, body: any) {
  if (await repo.findByName(body.name)) throw Errors.conflict("模型已存在");
  const row = await repo.createModel({
    name: body.name,
    alias: body.alias,
    enabled: body.enabled ?? true,
    inputPrice: body.inputPrice ?? 0,
    outputPrice: body.outputPrice ?? 0,
    baseUrl: body.baseUrl,
    apiKey: body.apiKey,
  });
  await addAudit(actorId, "create_model", "model", row.id, { name: body.name, baseUrl: body.baseUrl });
  return repo.toApiModel(row);
}

export async function update(actorId: string, id: string, body: any) {
  if (body.enabled === false) {
    if ((await repo.countEnabled(id)) < 1) throw Errors.badRequest("系统至少保留一个启用模型");
  }
  await repo.updateModel(id, body);
  // 审计不记录密钥本身
  const { apiKey, ...safe } = body;
  await addAudit(actorId, "update_model", "model", id, { ...safe, apiKeyChanged: !!apiKey });
}

export async function remove(actorId: string, id: string) {
  await repo.deleteModel(id);
  await addAudit(actorId, "delete_model", "model", id);
}
