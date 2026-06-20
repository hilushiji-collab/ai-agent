/**
 * RAG 知识库数据访问层（仅 SQL）：knowledge_bases/documents/chunks 表。
 * 知识库：createKb / listKb / getOwnedKb（校验属主）/ countKb / deleteKb。
 * 文档：createDocument / setDocStatus（处理状态/分块数/错误）/ listDocuments。
 * 向量：insertChunk（写入分块向量）/ search（按账户+知识库隔离的向量 top-k 检索）。
 */
import { pool } from "../infra/db";
import { vecToSql } from "../services/rag/embedding";

export interface KbRow {
  id: string;
  account_id: string;
  name: string;
  created_at: Date;
}

export async function createKb(accountId: string, name: string): Promise<KbRow> {
  const r = await pool.query<KbRow>(
    "INSERT INTO knowledge_bases(account_id, name) VALUES($1,$2) RETURNING *",
    [accountId, name],
  );
  return r.rows[0];
}

export async function listKb(accountId: string) {
  const r = await pool.query(
    `SELECT k.*,
            (SELECT count(*) FROM documents d WHERE d.kb_id = k.id) AS doc_count
     FROM knowledge_bases k WHERE k.account_id = $1 ORDER BY k.id DESC`,
    [accountId],
  );
  return r.rows;
}

/** 取知识库并校验属主，否则返回 null。 */
export async function getOwnedKb(id: string, accountId: string): Promise<KbRow | null> {
  const r = await pool.query<KbRow>(
    "SELECT * FROM knowledge_bases WHERE id=$1 AND account_id=$2",
    [id, accountId],
  );
  return r.rows[0] ?? null;
}

export async function countKb(accountId: string): Promise<number> {
  const r = await pool.query<{ count: string }>(
    "SELECT count(*) FROM knowledge_bases WHERE account_id=$1",
    [accountId],
  );
  return Number(r.rows[0].count);
}

export async function deleteKb(id: string): Promise<void> {
  await pool.query("DELETE FROM knowledge_bases WHERE id=$1", [id]);
}

export async function createDocument(kbId: string, accountId: string, filename: string): Promise<string> {
  const r = await pool.query<{ id: string }>(
    "INSERT INTO documents(kb_id, account_id, filename, status) VALUES($1,$2,$3,'processing') RETURNING id",
    [kbId, accountId, filename],
  );
  return r.rows[0].id;
}

export async function setDocStatus(id: string, status: string, chunkCount = 0, error: string | null = null) {
  await pool.query("UPDATE documents SET status=$1, chunk_count=$2, error=$3 WHERE id=$4", [
    status,
    chunkCount,
    error,
    id,
  ]);
}

export async function listDocuments(kbId: string) {
  const r = await pool.query(
    "SELECT id, filename, status, chunk_count, error, created_at FROM documents WHERE kb_id=$1 ORDER BY id DESC",
    [kbId],
  );
  return r.rows;
}

export async function insertChunk(
  documentId: string,
  kbId: string,
  accountId: string,
  content: string,
  embedding: number[],
  seq: number,
) {
  await pool.query(
    `INSERT INTO chunks(document_id, kb_id, account_id, content, embedding, seq)
     VALUES($1,$2,$3,$4,$5::vector,$6)`,
    [documentId, kbId, accountId, content, vecToSql(embedding), seq],
  );
}

/** 向量检索 top-k（强制按账户+知识库隔离）。 */
export async function search(accountId: string, kbId: string, queryEmbedding: number[], k: number) {
  const r = await pool.query(
    `SELECT c.content, c.document_id, d.filename,
            1 - (c.embedding <=> $3::vector) AS score
     FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE c.account_id = $1 AND c.kb_id = $2
     ORDER BY c.embedding <=> $3::vector
     LIMIT $4`,
    [accountId, kbId, vecToSql(queryEmbedding), k],
  );
  return r.rows as Array<{ content: string; document_id: string; filename: string; score: number }>;
}
