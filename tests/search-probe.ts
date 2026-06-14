/**
 * 联网搜索探针：验证 Serper 是否生效（含原先失败的"北京天气"）。
 * 用法：npx tsx tests/search-probe.ts
 */
import { config } from "../src/config";
import { toolRegistry } from "../src/tools";

async function main() {
  console.log(`SERPER_API_KEY: ${config.serperApiKey ? "已配置 ✅" : "未配置（当前走 DuckDuckGo 回退）⚠️"}\n`);
  for (const q of ["北京天气", "今天的新闻", "OpenAI 最新消息"]) {
    const r: any = await toolRegistry.web_search.run({ query: q });
    const n = r.results?.length ?? 0;
    const tag = r.source === "serper" ? "[serper]" : "[ddg]";
    const extra = r.answer ? ` | 直接答案: ${String(r.answer).slice(0, 40)}…` : r.error ? ` | ${r.error}` : r.note ? ` | ${r.note}` : "";
    console.log(`${tag} 「${q}」→ ${n} 条${extra}`);
    if (n) console.log(`        例: ${r.results[0].title} — ${String(r.results[0].snippet).slice(0, 50)}…`);
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
