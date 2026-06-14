/** 全项目共享类型。 */
export type Role = "system" | "user" | "assistant" | "tool";

/** OpenAI/DeepSeek 兼容的消息结构（简化版，够本项目用）。 */
export interface ChatMessage {
  role: Role;
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

/** DeepSeek 返回的 token 用量。 */
export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_cache_hit_tokens?: number;
  prompt_cache_miss_tokens?: number;
}

/** 一个工具的定义：给模型看的 schema + 实际执行函数。 */
export interface Tool {
  schema: {
    type: "function";
    function: {
      name: string;
      description: string;
      parameters: Record<string, unknown>;
    };
  };
  run: (args: Record<string, any>) => Promise<unknown>;
}
