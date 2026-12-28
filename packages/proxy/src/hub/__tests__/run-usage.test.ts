import { describe, expect, it } from "vitest";
import type { TokenUsage } from "../../contract/index.js";
import { RunUsage } from "../run-usage.js";

const used = (totalTokens: number): TokenUsage => ({
  inputTokens: totalTokens - 1,
  outputTokens: 1,
  totalTokens,
});
/** Counted by an adapter that joined the run late. */
const late = (totalTokens: number): TokenUsage => ({
  ...used(totalTokens),
  estimated: true,
});

describe("what a run has used", () => {
  it.each<[string, TokenUsage | undefined, TokenUsage[], object]>([
    ["is what the agent says", undefined, [used(100), used(300)], used(300)],
    ["never gets less", undefined, [used(300), used(200)], used(300)],
    ["stays known", used(300), [], late(300)],
    ["is complete again", used(300), [used(400)], used(400)],
    [
      "goes on where Porta lost track",
      used(300),
      [late(50), late(80)],
      { totalTokens: 380, estimated: true },
    ],
    [
      "goes on when the agent's machine was away twice",
      undefined,
      [used(300), late(50), late(50), late(80), late(20)],
      { totalTokens: 400, estimated: true },
    ],
  ])("%s", (_, saved, counts, total) => {
    const usage = new RunUsage(saved);
    for (const count of counts) usage.report(count);
    expect(usage.total(undefined)).toMatchObject(total);
    expect(usage.total(undefined)?.estimated).toBe(
      "estimated" in total ? true : undefined,
    );
  });

  it("is only estimated when the agent does not say it", () => {
    const usage = new RunUsage();
    expect(usage.total(undefined)).toBeUndefined();
    expect(usage.total(late(50))).toEqual(late(50));
    usage.report(used(10));
    expect(usage.total(late(50))).toEqual(used(10));
  });

  it("does not get less by an estimate", () => {
    const usage = new RunUsage(used(300));
    expect(usage.total(late(5))).toEqual(late(300));
    expect(usage.total(late(500))).toEqual(late(500));
  });
});
