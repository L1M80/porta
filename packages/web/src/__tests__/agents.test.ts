import { describe, expect, it } from "vitest";
import type { EnvironmentInfo } from "../contract";
import { environment } from "../test/threads";
import { canAskOthers } from "../utils/agents";

const [codex] = environment().agents;
const antigravity = { ...codex, adapterId: "antigravity" };
const off = { ...codex, state: "unavailable" as const };
const laptop = { id: "env_1", kind: "remote" as const };

describe("canAskOthers", () => {
  it.each<[boolean, string, Partial<EnvironmentInfo>]>([
    [true, "Codex", { agents: [antigravity, codex] }],
    [false, "only the Antigravity next to Porta", { agents: [antigravity] }],
    [false, "a Codex that does not work", { agents: [antigravity, off] }],
    [true, "Antigravity on a laptop", { ...laptop, agents: [antigravity] }],
    [false, "a laptop that is off", { ...laptop, connected: false }],
  ])("is %s with %s", (expected, _, more) => {
    expect(canAskOthers([environment(more)])).toBe(expected);
  });
});
