import type { TokenUsage } from "../../contract/index.js";
import { asNumber, asRecords, type Json } from "./json.js";

type Tokens = Omit<TokenUsage, "totalTokens">;

/** Adds up the tokens of a run. */
export class UsageCount {
  /** Everything up to the last result. */
  private readonly settled: Tokens = { inputTokens: 0, outputTokens: 0 };
  /** Messages since then. Their usage grows while they are written. */
  private readonly messages = new Map<string, Tokens>();

  /** Takes the usage that a message shows so far. */
  add(messageId: string, usage: Json): void {
    const known = this.messages.get(messageId) ?? {
      inputTokens: 0,
      outputTokens: 0,
    };
    const inputTokens =
      asNumber(usage.input_tokens) +
      asNumber(usage.cache_creation_input_tokens) +
      asNumber(usage.cache_read_input_tokens);
    this.messages.set(messageId, {
      inputTokens: Math.max(known.inputTokens, inputTokens),
      outputTokens: Math.max(known.outputTokens, asNumber(usage.output_tokens)),
    });
  }

  /**
   * Takes what Claude Code itself counted since the last result. Messages of
   * a subagent never say how long they became, so their sum is too small.
   */
  settle(usageByModel: Json): void {
    const models = asRecords(Object.values(usageByModel));
    if (models.length === 0) return;
    for (const usage of models) {
      this.settled.inputTokens +=
        asNumber(usage.inputTokens) +
        asNumber(usage.cacheCreationInputTokens) +
        asNumber(usage.cacheReadInputTokens);
      this.settled.outputTokens += asNumber(usage.outputTokens);
    }
    this.messages.clear();
  }

  get total(): TokenUsage {
    let { inputTokens, outputTokens } = this.settled;
    for (const message of this.messages.values()) {
      inputTokens += message.inputTokens;
      outputTokens += message.outputTokens;
    }
    return {
      inputTokens,
      outputTokens,
      totalTokens: inputTokens + outputTokens,
    };
  }
}
