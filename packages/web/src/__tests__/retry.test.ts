import { describe, expect, it } from "vitest";
import { describeRetry, retryPause } from "../utils/retry";

describe("describeRetry", () => {
  it.each([
    [new TypeError("Failed to fetch"), "Porta cannot be reached."],
    [new Error("offline"), "offline."],
    [new Error("Starting…"), "Starting…"],
  ])("makes whole sentences of %s", (err, reason) => {
    expect(describeRetry(err)).toBe(`${reason} Trying again…`);
  });
});

describe("retryPause", () => {
  it("gets longer, up to a limit", () => {
    expect([0, 1, 2, 3, 4, 50].map(retryPause)).toEqual([
      1_000, 2_000, 5_000, 10_000, 10_000, 10_000,
    ]);
  });
});
