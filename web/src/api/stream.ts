/**
 * SSE 流式消费（axios 不擅长流，用原生 fetch + ReadableStream）。
 * 支持中断(AbortController)，用于"停止生成"。
 */
import { tokenStore } from "../utils/tokenStore";

const BASE = import.meta.env.VITE_API_BASE || "/api/v1";

export interface StreamHandlers {
  onDelta: (text: string) => void;
  onDone: (data: any) => void;
  onError: (err: { code?: string; message: string }) => void;
}

/** 通用：向某 SSE 接口 POST 并消费事件流。返回中断函数。 */
function streamPost(path: string, body: unknown, handlers: StreamHandlers) {
  const ctrl = new AbortController();

  (async () => {
    try {
      const res = await fetch(`${BASE}${path}`, {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenStore.load()}`,
        },
        body: JSON.stringify(body),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        handlers.onError(j.error ?? { message: `请求失败(${res.status})` });
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const frames = buf.split("\n\n");
        buf = frames.pop() || "";
        for (const f of frames) {
          const ev = /event: (.*)/.exec(f)?.[1];
          const dataStr = /data: (.*)/.exec(f)?.[1];
          if (!dataStr) continue;
          const data = JSON.parse(dataStr);
          if (ev === "delta") handlers.onDelta(data.text);
          else if (ev === "done") handlers.onDone(data);
          else if (ev === "error") handlers.onError(data);
        }
      }
    } catch (e: any) {
      if (e.name === "AbortError") handlers.onDone({ aborted: true });
      else handlers.onError({ message: "连接中断" });
    }
  })();

  return () => ctrl.abort();
}

/** 发送新消息（流式）。可挂载知识库(RAG)、可带图片(图像识别，base64 data URL)。 */
export function streamMessage(
  convId: string,
  body: { content: string; model?: string; knowledgeBaseId?: string; images?: string[] },
  handlers: StreamHandlers,
) {
  return streamPost(`/conversations/${convId}/messages/stream`, body, handlers);
}

export interface AgentHandlers {
  onStep: (s: { tool: string; args: any }) => void;
  onToolResult: (r: { tool: string; ok: boolean; preview: string }) => void;
  onDelta: (text: string) => void;
  onDone: (data: any) => void;
  onError: (err: { code?: string; message: string }) => void;
}

/** 流式 Agent：消费 step/tool_result/delta/done/error 事件。 */
export function agentStream(convId: string, body: { content: string; model?: string }, h: AgentHandlers) {
  const ctrl = new AbortController();
  (async () => {
    try {
      const res = await fetch(`${import.meta.env.VITE_API_BASE || "/api/v1"}/conversations/${convId}/agent/stream`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenStore.load()}` },
        body: JSON.stringify(body),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        h.onError(j.error ?? { message: `请求失败(${res.status})` });
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const frames = buf.split("\n\n");
        buf = frames.pop() || "";
        for (const f of frames) {
          const ev = /event: (.*)/.exec(f)?.[1];
          const ds = /data: (.*)/.exec(f)?.[1];
          if (!ds) continue;
          const data = JSON.parse(ds);
          if (ev === "step") h.onStep(data);
          else if (ev === "tool_result") h.onToolResult(data);
          else if (ev === "delta") h.onDelta(data.text);
          else if (ev === "done") h.onDone(data);
          else if (ev === "error") h.onError(data);
        }
      }
    } catch (e: any) {
      if (e.name === "AbortError") h.onDone({ aborted: true });
      else h.onError({ message: "连接中断" });
    }
  })();
  return () => ctrl.abort();
}

/**
 * 重发 / 重新生成（流式）。
 * - 编辑重发：传 content
 * - 重新生成：不传 content
 */
export function resendMessage(
  convId: string,
  messageId: string,
  body: { content?: string; model?: string },
  handlers: StreamHandlers,
) {
  return streamPost(`/conversations/${convId}/messages/${messageId}/resend/stream`, body, handlers);
}
