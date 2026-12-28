import type { TokenUsage } from "../contract/index.js";

/** What a run has used, as far as anybody told Porta. It never gets less. */
export class RunUsage {
  private sum: TokenUsage | undefined;
  /** What the agent said last, and what had been used before that count. */
  private count: TokenUsage | undefined;
  private before: TokenUsage | undefined;

  /** `saved` is what Porta knew before it lost track of the run. */
  constructor(saved?: TokenUsage) {
    this.sum = saved && { ...saved, estimated: true };
  }

  /**
   * Takes what the agent has counted. An estimated count began late, so what
   * was known by then comes on top. It can also start over in the middle of a
   * run, when the agent's machine was away.
   */
  report(count: TokenUsage): void {
    if (count.estimated) {
      const goesOn =
        this.count?.estimated && this.count.totalTokens <= count.totalTokens;
      if (!goesOn) this.before = this.sum;
      this.sum = this.before ? add(this.before, count) : count;
    } else {
      this.sum = larger(this.sum, count);
    }
    this.count = count;
  }

  /** Porta's own `estimate` only counts when the agent has said nothing. */
  total(estimate: TokenUsage | undefined): TokenUsage | undefined {
    return this.count ? this.sum : larger(this.sum, estimate);
  }
}

const larger = (
  known: TokenUsage | undefined,
  next: TokenUsage | undefined,
): TokenUsage | undefined =>
  known && known.totalTokens > (next?.totalTokens ?? 0) ? known : next;

const add = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  totalTokens: a.totalTokens + b.totalTokens,
  estimated: true,
});
