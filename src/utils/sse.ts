/** SSE/流式工具：客户端断开时主动取消上游 LLM 调用，避免空烧 token，供对话流式输出复用。 */
import type { Response } from "express";

/**
 * 客户端断开即主动取消：监听响应 'close'，未正常完成则 abort()。
 * 返回 { signal, done }：把 signal 透传给上游 LLM 调用；正常结束前调用 done() 以免误触发取消。
 */
export function abortOnClientClose(res: Response): { signal: AbortSignal; done: () => void } {
  const ac = new AbortController();
  let finished = false;
  res.on("close", () => {
    if (!finished) ac.abort(); // 客户端断开 → 中止上游，停止继续烧 token
  });
  return { signal: ac.signal, done: () => (finished = true) };
}
