/**
 * 内容审核 Provider 抽象（对应技术文档 §5.1）。
 * 当前提供 local 基线（关键词），生产应替换为云内容安全(阿里云/腾讯云)。
 * 接口稳定，换 provider 不影响业务代码。
 */
export interface ModerationResult {
  ok: boolean; // 是否通过
  categories?: string[]; // 命中的违规类别
}

export interface ModerationProvider {
  check(text: string, phase: "input" | "output"): Promise<ModerationResult>;
}

/**
 * 本地基线审核：关键词匹配。⚠️ 仅作占位/演示，正式上线必须接云内容安全。
 * 可通过环境变量在生产关闭 local、切到真实 provider。
 */
const BLOCKLIST: Record<string, string[]> = {
  违禁测试: ["违禁测试", "moderation-test-block"], // 给测试用的哨兵词
  违法犯罪: ["制造炸弹", "贩卖毒品", "枪支交易"],
  // …真实词库由云内容安全维护，这里只放少量示意
};

export const localProvider: ModerationProvider = {
  async check(text) {
    const hit: string[] = [];
    for (const [category, words] of Object.entries(BLOCKLIST)) {
      if (words.some((w) => text.includes(w))) hit.push(category);
    }
    return hit.length ? { ok: false, categories: hit } : { ok: true };
  },
};

// 预留：云 provider 实现后在此按 config.moderationProvider 选择
export function getProvider(): ModerationProvider {
  // switch (config.moderationProvider) { case 'aliyun': return aliyunProvider; ... }
  return localProvider;
}
