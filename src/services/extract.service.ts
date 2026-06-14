/**
 * ============================================================
 * 结构化抽取：把一段自然语言抽成约定的 JSON
 * ============================================================
 * 关键点：
 *   1) 用 response_format: { type: "json_object" } 让模型只输出 JSON
 *   2) 提示词里说明目标字段，并强调"缺失填 null、不要编造"
 *   3) 服务端再解析一次，模型偶尔跑偏时能兜底
 * ============================================================
 */
import { chat, MODEL } from "../infra/llm";
import { recordUsage } from "../repositories/usage.repo";
import { Errors } from "../errors";

export async function extract(text: string, schema?: Record<string, string>) {
  // 默认抽取人物信息；也支持调用方自定义字段说明
  const fields = schema ?? { name: "string", age: "number", job: "string" };

  const system =
    "你是信息抽取助手。请从用户文本中抽取信息，只输出一个 JSON 对象，" +
    `字段为：${JSON.stringify(fields)}。` +
    "找不到的字段填 null，不要编造，不要输出 JSON 以外的任何内容。";

  const resp = await chat({
    messages: [
      { role: "system", content: system },
      { role: "user", content: text },
    ],
    response_format: { type: "json_object" }, // 强制 JSON 输出
    temperature: 0, // 抽取任务要稳定，温度调到 0
  });

  await recordUsage(null, MODEL, resp.usage as any);

  const raw = resp.choices[0]?.message?.content ?? "{}";
  try {
    const data = JSON.parse(raw);
    return { data, usage: resp.usage };
  } catch {
    // 模型万一没给合法 JSON，这里兜底报错（也可改为重试一次）
    throw Errors.llm("模型未返回合法 JSON");
  }
}
