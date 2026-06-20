/** RAG 知识库相关后端接口封装：知识库增删查/文档列表/文档入库。 */
import { api } from "./client";

export interface Kb {
  id: string;
  name: string;
  docCount: number;
  createdAt: string;
}
export interface Doc {
  id: string;
  filename: string;
  status: string;
  chunk_count: number;
  error: string | null;
  created_at: string;
}

export const rag = {
  listKb: () => api.get<Kb[]>("/kb").then((r) => r.data),
  createKb: (name: string) => api.post<Kb>("/kb", { name }).then((r) => r.data),
  deleteKb: (id: string) => api.delete(`/kb/${id}`),
  listDocs: (kbId: string) => api.get<Doc[]>(`/kb/${kbId}/documents`).then((r) => r.data),
  ingest: (kbId: string, filename: string, text: string) =>
    api.post(`/kb/${kbId}/documents`, { filename, text }).then((r) => r.data),
};
