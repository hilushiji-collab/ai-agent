/**
 * Agent 护栏单元测试（成本护栏）。
 * 用法：npx tsx tests/agent-guard.ts
 *
 * 验证：① 重复调用检测(防打转) ② 工具扇出上限 ③ 首次调用正常执行。
 * 纯逻辑，不打 LLM。
 */
import { execGuarded } from "../src/services/agent.service";
import { config } from "../src/config";

let pass = 0;
const fails: string[] = [];
const check = (name: string, cond: boolean, extra = "") => {
  if (cond) {
    pass++;
    console.log("  ✅ " + name);
  } else {
    fails.push(name);
    console.log("  ❌ " + name + (extra ? "  → " + extra : ""));
  }
};

async function main() {
  console.log(`agentMaxToolCalls = ${config.agentMaxToolCalls}\n`);
  const seen = new Set<string>();

  // ① 首次调用：真实执行
  const r1: any = await execGuarded(seen, 0, "calculator", { expression: "(23+19)*7" });
  check("首次调用真实执行(得出 294)", r1?.value === 294, JSON.stringify(r1));

  // ② 相同工具+参数再调：被去重，返回提示而非重复执行
  const r2: any = await execGuarded(seen, 1, "calculator", { expression: "(23+19)*7" });
  check("相同参数重复调用 → 去重提示(不再执行)", !!r2?.note && r2?.value === undefined, JSON.stringify(r2));

  // ③ 不同参数：正常执行(不误伤)
  const r3: any = await execGuarded(seen, 2, "calculator", { expression: "2+2" });
  check("不同参数不被误伤(得出 4)", r3?.value === 4, JSON.stringify(r3));

  // ④ 超过每步扇出上限的调用：不执行，回 skipped 占位
  const r4: any = await execGuarded(seen, config.agentMaxToolCalls, "calculator", { expression: "9+9" });
  check("超扇出上限的调用 → skipped 占位(不执行)", !!r4?.skipped && r4?.value === undefined, JSON.stringify(r4));

  // ⑤ 模拟"搜索空结果反复重搜"：同一 web_search 查询第二次即被拦
  const seen2 = new Set<string>();
  const s1: any = await execGuarded(seen2, 0, "web_search", { query: "北京天气" });
  const s2: any = await execGuarded(seen2, 1, "web_search", { query: "北京天气" });
  check("重复搜索同一词 → 第二次被去重拦截(打转被止住)", !!s2?.note, JSON.stringify(s2).slice(0, 80));
  void s1;

  console.log(`\n${"═".repeat(48)}`);
  console.log(`  通过 ${pass}${fails.length ? `，失败 ${fails.length}: ${fails.join("; ")}` : " / 全部通过 🎉"}`);
  console.log(`${"═".repeat(48)}`);
  process.exit(fails.length ? 1 : 0);
}

main().catch((e) => {
  console.error("测试出错:", e);
  process.exit(1);
});
