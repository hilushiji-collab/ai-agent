/**
 * RAG 业务：知识库管理 + 文本入库(切分→嵌入→存储) + 检索增强。
 * 隔离：所有操作按 account 过滤(BR 数据隔离)。门控：知识库数量按套餐(F-B2)。
 */
import * as repo from "../../repositories/rag.repo";
import { embed } from "./embedding";
import { loadAccount, type AccountWithPlan } from "../account.service";
import { Errors } from "../../errors";

/** 套餐允许的知识库上限(free 默认 1，其它较多)。 */
function maxKb(acc: AccountWithPlan): number {
  const f = acc.plan?.features ?? {};
  if (typeof f.maxKb === "number") return f.maxKb;
  return acc.plan?.code === "free" ? 1 : 50;
}

export async function createKb(userId: string, name: string) {
  const acc = await loadAccount(userId);
  const max = maxKb(acc);
  if ((await repo.countKb(acc.id)) >= max) {
    throw Errors.forbidden(`当前套餐最多 ${max} 个知识库，请升级套餐`);
  }
  const kb = await repo.createKb(acc.id, name || "新知识库");
  return { id: kb.id, name: kb.name, createdAt: kb.created_at };
}

export async function listKb(userId: string) {
  const acc = await loadAccount(userId);
  const rows = await repo.listKb(acc.id);
  return rows.map((k: any) => ({ id: k.id, name: k.name, docCount: Number(k.doc_count), createdAt: k.created_at }));
}

export async function deleteKb(userId: string, kbId: string) {
  const acc = await loadAccount(userId);
  const kb = await repo.getOwnedKb(kbId, acc.id);
  if (!kb) throw Errors.notFound("知识库不存在");
  await repo.deleteKb(kbId);
}

export async function listDocuments(userId: string, kbId: string) {
  const acc = await loadAccount(userId);
  const kb = await repo.getOwnedKb(kbId, acc.id);
  if (!kb) throw Errors.notFound("知识库不存在");
  return repo.listDocuments(kbId);
}

/** 把长文本切成带重叠的小块（按长度，尽量在换行/句末断开）。 */
function chunkText(text: string, size = 500, overlap = 60): string[] {
  const clean = text.replace(/\r/g, "").trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const chunks: string[] = [];
  let i = 0;
  while (i < clean.length) {
    let end = Math.min(i + size, clean.length);
    // 尽量在最近的句末/换行处断开
    const slice = clean.slice(i, end);
    const m = slice.lastIndexOf("\n") >= 0 ? slice.lastIndexOf("\n") : slice.lastIndexOf("。");
    if (end < clean.length && m > size * 0.5) end = i + m + 1;
    chunks.push(clean.slice(i, end).trim());
    i = end - overlap; // 重叠，避免切断语义
    if (i < 0) i = 0;
  }
  return chunks.filter(Boolean);
}

/** 文本入库：切分 → 逐块嵌入 → 存储。 */
export async function ingestText(userId: string, kbId: string, filename: string, text: string) {
  const acc = await loadAccount(userId);
  const kb = await repo.getOwnedKb(kbId, acc.id);
  if (!kb) throw Errors.notFound("知识库不存在");
  if (!text || !text.trim()) throw Errors.badRequest("文档内容为空");

  const docId = await repo.createDocument(kbId, acc.id, filename || "未命名.txt");
  try {
    const chunks = chunkText(text);
    let seq = 0;
    for (const c of chunks) {
      await repo.insertChunk(docId, kbId, acc.id, c, embed(c), seq++);
    }
    await repo.setDocStatus(docId, "ready", chunks.length);
    return { documentId: docId, chunkCount: chunks.length };
  } catch (err: any) {
    await repo.setDocStatus(docId, "failed", 0, String(err?.message ?? err));
    throw Errors.internal("文档处理失败");
  }
}

/**
 * 检索增强：返回可注入对话的"上下文文本"。检索不到则返回 null（让模型如实说没找到）。
 * 校验知识库属主，防越权。
 */
export async function retrieveContext(
  accountId: string,
  kbId: string,
  query: string,
  k = 4,
): Promise<{ contextText: string; sources: Array<{ filename: string; score: number }> } | null> {
  const hits = await repo.search(accountId, kbId, embed(query), k);
  if (!hits.length) return null;

  const blocks = hits.map((h, i) => `【来源${i + 1}｜${h.filename}】\n${h.content}`);
  const sources = hits.map((h) => ({ filename: h.filename, score: Number(h.score) }));
  const contextText =
    "以下是从知识库检索到的资料，请**优先依据这些资料**回答；若资料不足以回答，请如实说明未在知识库中找到，不要编造：\n\n" +
    blocks.join("\n\n---\n\n");
  return { contextText, sources };
}
