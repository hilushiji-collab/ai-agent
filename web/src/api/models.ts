/** 模型相关后端接口封装：拉取已启用模型列表（供用户切换）。 */
import { api } from "./client";
import type { ModelOption } from "../types";

/** 给用户切换用：仅返回已启用模型。 */
export async function listEnabledModels() {
  const { data } = await api.get<ModelOption[]>("/models");
  return data;
}
