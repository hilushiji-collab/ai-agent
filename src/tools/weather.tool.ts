/** Agent 工具：查询指定城市的当前天气（v1 为演示用 mock 数据，后续可接真实 API）。 */
import type { Tool } from "../types";

// v1 用 mock 假数据；后续可替换为真实天气 API。
const MOCK: Record<string, string> = {
  北京: "晴，22℃，微风",
  上海: "多云，25℃，东南风 3 级",
  深圳: "阵雨，29℃，湿度较高",
};

export const weatherTool: Tool = {
  schema: {
    type: "function",
    function: {
      name: "get_weather",
      description: "查询某个城市的当前天气（演示用 mock 数据）。",
      parameters: {
        type: "object",
        properties: { city: { type: "string", description: "城市名，如 北京" } },
        required: ["city"],
      },
    },
  },
  run: async (args) => {
    const city = String(args.city ?? "");
    if (!city) return { error: "请提供城市名" };
    return { city, weather: MOCK[city] ?? `${city}：晴，24℃（mock 默认值）` };
  },
};
