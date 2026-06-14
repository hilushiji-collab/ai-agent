/**
 * 文本嵌入（向量化）。
 * 当前为**本地基线**：词袋哈希成 1024 维单位向量(词法相似度)，零依赖、可离线测试。
 * ⚠️ 生产建议替换为真实嵌入模型(智谱 embedding-3 / OpenAI text-embedding-3 等)，
 *    它们语义检索质量远高于本地基线。切换时需保持 1024 维并重建索引(重新入库)。
 */
export const EMBED_DIM = 1024;

// 简单字符串哈希(djb2)
function hash(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h;
}

// 分词：英文/数字按词，中文按相邻двух字(bigram)，提升中文召回
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();
  const en = lower.match(/[a-z0-9]+/g) || [];
  tokens.push(...en);
  const zh = text.match(/[一-龥]/g) || [];
  for (let i = 0; i < zh.length - 1; i++) tokens.push(zh[i] + zh[i + 1]);
  return tokens;
}

/** 本地嵌入：返回 1024 维 L2 归一化向量。 */
export function embed(text: string): number[] {
  const vec = new Array(EMBED_DIM).fill(0);
  for (const t of tokenize(text)) vec[hash(t) % EMBED_DIM] += 1;
  let norm = 0;
  for (let i = 0; i < EMBED_DIM; i++) {
    if (vec[i] > 0) vec[i] = 1 + Math.log(vec[i]); // 次线性 tf
    norm += vec[i] * vec[i];
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < EMBED_DIM; i++) vec[i] /= norm;
  return vec;
}

/** 向量转 pgvector 字面量。 */
export function vecToSql(v: number[]): string {
  return `[${v.map((x) => x.toFixed(6)).join(",")}]`;
}
