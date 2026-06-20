/** Agent 工具：计算器，用安全表达式解析库（非 eval）求值数学表达式并返回结果。 */
import { Parser } from "expr-eval";
import type { Tool } from "../types";

// 用安全表达式解析库，绝不用 eval —— 防代码注入。
const parser = new Parser();

export const calculatorTool: Tool = {
  schema: {
    type: "function",
    function: {
      name: "calculator",
      description: "计算一个数学表达式并返回结果。支持 + - * / % ^ 和括号，如 (23+19)*7。",
      parameters: {
        type: "object",
        properties: {
          expression: { type: "string", description: "要计算的数学表达式，如 (23+19)*7" },
        },
        required: ["expression"],
      },
    },
  },
  run: async (args) => {
    const expression = String(args.expression ?? "");
    try {
      const value = parser.evaluate(expression);
      return { expression, value };
    } catch {
      return { expression, error: "表达式无法计算，请检查格式" };
    }
  },
};
