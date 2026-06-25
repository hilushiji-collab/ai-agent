/**
 * Agent 工具：联网搜索与网页抓取。
 * web_search 优先 Serper、失败回退 DuckDuckGo；fetch_url 抓取并提取网页正文。
 */
import type { Tool } from "../types";
import { config } from "../config";
import { logger } from "../logger";
import { assertPublicUrl } from "../utils/ssrf";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, {
      ...init,
      headers: { "User-Agent": UA, ...(init.headers as Record<string, string> | undefined) },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(t);
  }
}

const stripTags = (s: string) =>
  s.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();

interface SearchResult {
  title: string;
  snippet: string;
  link?: string;
}

/** Serper（google.serper.dev）：稳定的 Google 搜索 API，需 SERPER_API_KEY。 */
async function serperSearch(query: string): Promise<{ results: SearchResult[]; answer?: string }> {
  const res = await fetchWithTimeout("https://google.serper.dev/search", {
    method: "POST",
    headers: { "X-API-KEY": config.serperApiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ q: query, num: 6, hl: "zh-cn" }),
  });
  if (!res.ok) throw new Error(`serper HTTP ${res.status}`);
  const data: any = await res.json();
  const organic: any[] = Array.isArray(data.organic) ? data.organic : [];
  const results: SearchResult[] = organic
    .slice(0, 6)
    .map((o) => ({ title: String(o.title ?? ""), snippet: String(o.snippet ?? ""), link: o.link }));
  // 直接答案/知识卡片作为补充(若有)
  const answer = data.answerBox?.answer || data.answerBox?.snippet || data.knowledgeGraph?.description || undefined;
  return { results, answer };
}

/** DuckDuckGo HTML 抓取（无需 key 的兜底）。 */
async function ddgSearch(query: string): Promise<{ query: string; results: SearchResult[]; note?: string; error?: string }> {
  try {
    const res = await fetchWithTimeout("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query));
    const html = await res.text();
    const titleRe = /<a[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/g;
    const snipRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
    const titles: string[] = [];
    const snips: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = titleRe.exec(html)) && titles.length < 5) titles.push(stripTags(m[1]));
    while ((m = snipRe.exec(html)) && snips.length < 5) snips.push(stripTags(m[1]));
    if (!titles.length) return { query, results: [], note: "未检索到结果" };
    return { query, results: titles.map((t, i) => ({ title: t, snippet: snips[i] ?? "" })) };
  } catch {
    return { query, results: [], error: "搜索失败（网络或被限流）" };
  }
}

/** 联网搜索：优先 Serper(稳)，未配置或失败/空则回退 DuckDuckGo。 */
export const webSearchTool: Tool = {
  schema: {
    type: "function",
    function: {
      name: "web_search",
      description: "联网搜索互联网获取实时/最新信息。当问题涉及时事、最新数据、模型不知道的内容时使用。",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "搜索关键词" } },
        required: ["query"],
      },
    },
  },
  run: async (args) => {
    const query = String(args.query ?? "").trim();
    if (!query) return { error: "缺少搜索词" };

    if (config.serperApiKey) {
      try {
        const r = await serperSearch(query);
        if (r.results.length || r.answer) {
          return { query, source: "serper", ...(r.answer ? { answer: r.answer } : {}), results: r.results };
        }
        logger.warn({ query }, "Serper 返回空，回退 DuckDuckGo");
      } catch (err: any) {
        logger.warn({ err: err?.message, query }, "Serper 搜索失败，回退 DuckDuckGo");
      }
    }
    return ddgSearch(query);
  },
};

/** 读取网页正文（无需 key）。 */
export const fetchUrlTool: Tool = {
  schema: {
    type: "function",
    function: {
      name: "fetch_url",
      description: "抓取并阅读一个网页的正文内容。当需要某个具体网址的详细信息时使用。",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "完整的 http(s) 网址" } },
        required: ["url"],
      },
    },
  },
  run: async (args) => {
    const url = String(args.url ?? "").trim();
    if (!/^https?:\/\//.test(url)) return { error: "请提供有效的 http(s) 网址" };
    // SSRF 防护：模型自主调用，必须拦截内网/回环/云元数据地址
    const guard = await assertPublicUrl(url);
    if (!guard.ok) {
      logger.warn({ url, reason: guard.reason }, "fetch_url 拦截了不安全地址(SSRF)");
      return { url, error: `禁止访问该地址：${guard.reason}` };
    }
    try {
      // redirect:"manual" → 不自动跟随跳转，避免“公网 302 到内网”绕过 SSRF 校验
      const res = await fetchWithTimeout(url, { redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        return { url, error: "该地址发生跳转，已出于安全考虑停止抓取" };
      }
      const html = await res.text();
      const text = stripTags(html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "")).slice(0, 2500);
      return { url, text };
    } catch {
      return { url, error: "抓取失败（超时或无法访问）" };
    }
  },
};
