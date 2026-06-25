/** 游客试用 API（无需登录）。 */
const BASE = import.meta.env.VITE_API_BASE || "/api/v1";

export interface GuestQuota {
  limit: number;
  used: number;
  remaining: number;
}

export async function guestQuota(): Promise<GuestQuota> {
  const res = await fetch(`${BASE}/guest/quota`);
  return res.json();
}

/** 游客流式对话。messages 由前端在内存维护（不落库）。 */
export function guestStream(
  messages: Array<{ role: string; content: string }>,
  handlers: { onDelta: (t: string) => void; onDone: (d: any) => void; onError: (e: any) => void },
) {
  const ctrl = new AbortController();
  (async () => {
    try {
      const res = await fetch(`${BASE}/guest/chat/stream`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        handlers.onError(j.error ?? { message: "请求失败" });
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
          const dd = JSON.parse(ds);
          if (ev === "delta") handlers.onDelta(dd.text);
          else if (ev === "done") handlers.onDone(dd);
          else if (ev === "error") handlers.onError(dd);
        }
      }
    } catch (e: any) {
      if (e.name === "AbortError") handlers.onDone({ aborted: true });
      else handlers.onError({ message: "连接中断" });
    }
  })();
  return () => ctrl.abort();
}
