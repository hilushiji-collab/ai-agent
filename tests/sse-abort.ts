/**
 * SSE 主动取消（#3）：验证 AbortSignal 确实透传到上游 LLM 调用，断开即止损。
 * 用法：npx tsx tests/sse-abort.ts   (需有效 DEEPSEEK_API_KEY)
 *
 * 直接对 infra 层 chatStream 施加取消信号，证明上游流被提前终止（不会读完整段、不再烧 token）。
 */
import { chatStream } from "../src/infra/llm";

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
  // 1) 预先 abort：上游调用应立即被拒、不产出任何 chunk
  console.log("\n══ 1. 预先取消 → 上游不发起/立即终止 ══");
  {
    const ac = new AbortController();
    ac.abort();
    const t0 = Date.now();
    let yielded = 0;
    let threw = false;
    try {
      for await (const _ of chatStream({ messages: [{ role: "user", content: "写一篇很长的文章" }], signal: ac.signal })) {
        yielded++;
      }
    } catch {
      threw = true;
    }
    const dt = Date.now() - t0;
    check("已中止的 signal 让调用抛错(取消已透传)", threw, `threw=${threw}`);
    check("未产出任何输出(yielded=0)", yielded === 0, `yielded=${yielded}`);
    check("快速返回(<2s，未真正生成)", dt < 2000, `dt=${dt}ms`);
  }

  // 2) 中途 abort：收到第 1 段后取消 → 上游流应很快停止，而不是读完整篇长文
  //    注：SDK 对中途 abort 可能是"干净结束流"而非抛错；关键是是否提前停止(止损)。
  console.log("\n══ 2. 中途取消 → 上游提前停止(止损) ══");
  {
    const ac = new AbortController();
    let count = 0;
    const t0 = Date.now();
    try {
      for await (const ch of chatStream({
        messages: [{ role: "user", content: "请写一篇不少于800字的详细文章，分多个小节展开。" }],
        signal: ac.signal,
      })) {
        if (ch.content) count++;
        if (count === 1) ac.abort(); // 收到第一段就取消
      }
    } catch {
      // 干净结束或抛错都可接受
    }
    const dt = Date.now() - t0;
    console.log(`     取消后共收到 ${count} 段，用时 ${dt}ms`);
    check("生成已真正开始(收到过输出)", count >= 1, `count=${count}`);
    check("取消后上游提前停止(段数远少于整篇长文，未读完)", count < 15, `count=${count}`);
    check("取消后迭代很快结束(<5s)", dt < 5000, `dt=${dt}ms`);
  }

  console.log(`\n${"═".repeat(48)}`);
  console.log(`  通过 ${pass}${fails.length ? `，失败 ${fails.length}: ${fails.join("; ")}` : " / 全部通过 🎉"}`);
  console.log(`${"═".repeat(48)}`);
  process.exit(fails.length ? 1 : 0);
}

main().catch((e) => {
  console.error("测试出错:", e);
  process.exit(1);
});
