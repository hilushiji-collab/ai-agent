/** Agent 工具：获取当前日期与时间（ISO 格式），供模型回答“现在几点/今天日期”。 */
import type { Tool } from "../types";

export const timeTool: Tool = {
  schema: {
    type: "function",
    function: {
      name: "get_current_time",
      description: "获取当前的日期和时间（ISO 格式）。当用户询问现在几点、今天日期时调用。",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  run: async () => {
    return { now: new Date().toISOString(), timezone: "server-local" };
  },
};
