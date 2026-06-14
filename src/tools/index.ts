/**
 * 工具注册表：集中管理所有工具。
 * 加新工具 = 往这里加一项，Agent 循环代码无需改动。
 */
import type { Tool } from "../types";
import { timeTool } from "./time.tool";
import { calculatorTool } from "./calculator.tool";
import { weatherTool } from "./weather.tool";
import { webSearchTool, fetchUrlTool } from "./websearch.tool";

export const toolRegistry: Record<string, Tool> = {
  web_search: webSearchTool, // 联网搜索(真实)
  fetch_url: fetchUrlTool, // 读网页(真实)
  get_current_time: timeTool,
  calculator: calculatorTool,
  get_weather: weatherTool, // mock，演示用
};

/** 发给模型的工具 schema 列表。 */
export const toolSchemas = Object.values(toolRegistry).map((t) => t.schema);

/** 执行一个工具：失败也返回 {error}，绝不抛出，避免中断 Agent 循环。 */
export async function execTool(name: string, args: Record<string, any>): Promise<unknown> {
  const tool = toolRegistry[name];
  if (!tool) return { error: `未知工具: ${name}` };
  try {
    return await tool.run(args);
  } catch (err: any) {
    return { error: String(err?.message ?? err) };
  }
}
