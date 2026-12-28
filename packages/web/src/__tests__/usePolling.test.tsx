import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContractMismatchError } from "../api/client";
import { usePolling } from "../hooks/usePolling";

const INTERVAL_MS = 30_000;
const UNREACHABLE = "Porta cannot be reached.";
const lost = new TypeError("Failed to fetch");
const fetcher = vi.fn<() => Promise<string>>();

/** Lets promises settle and timers run. */
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

async function poll() {
  const { result } = renderHook(() => usePolling(fetcher, INTERVAL_MS));
  await pass();
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  fetcher.mockReset().mockResolvedValue("first");
});
afterEach(() => void vi.useRealTimers());

describe("usePolling", () => {
  it("says at once why there is nothing, and tries again soon", async () => {
    fetcher.mockRejectedValue(lost);
    const result = await poll();
    expect(result.current).toMatchObject({ data: null, error: UNREACHABLE });

    fetcher.mockResolvedValue("first");
    await pass(1_000);
    expect(result.current).toMatchObject({ data: "first", error: null });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("is quiet about a single failure while it has something", async () => {
    const result = await poll();
    fetcher.mockRejectedValue(lost);
    await pass(INTERVAL_MS);
    expect(result.current.error).toBeNull();
    await pass(1_000);
    expect(result.current).toEqual({
      data: "first",
      error: UNREACHABLE,
      loading: false,
      refresh: expect.any(Function),
    });

    fetcher.mockResolvedValue("second");
    await pass(2_000);
    expect(result.current).toMatchObject({ data: "second", error: null });
  });

  it("says at once that the server is too old, and does not hurry", async () => {
    const result = await poll();
    const tooOld = new ContractMismatchError();
    fetcher.mockRejectedValue(tooOld);
    await pass(INTERVAL_MS);
    expect(result.current.error).toBe(tooOld.message);
    await pass(INTERVAL_MS - 1_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("is patient again after a try that works, whatever else has failed", async () => {
    await poll();
    fetcher.mockRejectedValue(lost);
    await pass(INTERVAL_MS + 1_000 + 2_000 + 5_000);
    expect(fetcher).toHaveBeenCalledTimes(5);

    // The next try still waits for an answer when the usual request is due.
    let breakLine!: () => void;
    const slow = new Promise<string>((_, reject) => {
      breakLine = () => reject(lost);
    });
    fetcher.mockReturnValue(slow);
    await pass(22_000);
    expect(fetcher).toHaveBeenCalledTimes(7);
    breakLine();
    fetcher.mockResolvedValue("second");
    await pass(1_000);
    expect(fetcher).toHaveBeenCalledTimes(8);
    await pass(INTERVAL_MS - 2_000);
    expect(fetcher).toHaveBeenCalledTimes(8);
  });
});
