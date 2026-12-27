import { Hono } from "hono";
import { afterEach, describe, it, expect, vi } from "vitest";
import { AntigravityAdapter } from "../adapters/antigravity/adapter.js";
import type { LSInstance } from "../discovery.js";
import {
  extractStepText,
  pMap,
  registerSearchRoutes,
} from "../routes/search.js";
import { discovery, rpc } from "../routing.js";

// ── extractStepText ──

describe("extractStepText", () => {
  it("extracts user input text", () => {
    const step = {
      userInput: {
        items: [{ text: "hello" }, { text: "world" }],
      },
    };
    expect(extractStepText(step)).toBe("hello world");
  });

  it("extracts planner response", () => {
    const step = {
      plannerResponse: {
        modifiedResponse: "Here is my answer",
        thinking: "Let me think about this",
      },
    };
    const result = extractStepText(step);
    expect(result).toContain("Here is my answer");
    expect(result).toContain("Let me think about this");
  });

  it("extracts run command", () => {
    const step = {
      runCommand: {
        commandLine: "npm test",
        command: "npm",
      },
    };
    const result = extractStepText(step);
    expect(result).toContain("npm test");
    expect(result).toContain("npm");
  });

  it("extracts code action description", () => {
    const step = {
      codeAction: {
        description: "Refactored the module",
      },
    };
    expect(extractStepText(step)).toBe("Refactored the module");
  });

  it("extracts grep search query", () => {
    const step = {
      grepSearch: {
        query: "TODO",
      },
    };
    expect(extractStepText(step)).toBe("TODO");
  });

  it("returns empty string for unknown step type", () => {
    expect(extractStepText({})).toBe("");
    expect(extractStepText({ unknownField: "data" })).toBe("");
  });

  it("combines multiple fields", () => {
    const step = {
      userInput: { items: [{ text: "user question" }] },
      plannerResponse: { modifiedResponse: "agent answer" },
    };
    const result = extractStepText(step);
    expect(result).toContain("user question");
    expect(result).toContain("agent answer");
  });
});

// ── pMap ──

describe("pMap", () => {
  it("maps items with async function", async () => {
    const result = await pMap([1, 2, 3], async (x) => x * 2, 2);
    expect(result).toEqual([2, 4, 6]);
  });

  it("handles empty array", async () => {
    const result = await pMap([], async (x: number) => x * 2, 5);
    expect(result).toEqual([]);
  });

  it("respects concurrency limit", async () => {
    let concurrent = 0;
    let maxConcurrent = 0;

    const result = await pMap(
      [10, 20, 30, 40, 50],
      async (x) => {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 10));
        concurrent--;
        return x;
      },
      2,
    );

    expect(result).toEqual([10, 20, 30, 40, 50]);
    expect(maxConcurrent).toBeLessThanOrEqual(2);
  });

  it("preserves order regardless of resolution time", async () => {
    const delays = [30, 10, 20];
    const result = await pMap(
      delays,
      async (ms) => {
        await new Promise((r) => setTimeout(r, ms));
        return ms;
      },
      3,
    );
    expect(result).toEqual([30, 10, 20]);
  });
});

// ── GET /api/search ──

describe("GET /api/search", () => {
  const instance = { pid: 1, httpsPort: 2, source: "process" } as LSInstance;
  const search = async () => {
    const app = new Hono();
    registerSearchRoutes(app);
    return (await app.request("/api/search?q=needle")).json();
  };
  const run = (instances: LSInstance[]) =>
    vi.spyOn(discovery, "getInstances").mockResolvedValue(instances);
  const said = (text: string) => ({ userInput: { items: [{ text }] } });
  /** Every conversation has these steps. Returns where each page started. */
  const answer = (
    trajectorySummaries: Record<string, object>,
    steps: object[],
    pageSize = Infinity,
  ) => {
    const starts: number[] = [];
    vi.spyOn(rpc, "call").mockImplementation(async (method, body) => {
      if (method === "GetAllCascadeTrajectories")
        return { trajectorySummaries };
      const { stepOffset = 0 } = body as { stepOffset?: number };
      starts.push(stepOffset);
      return { steps: steps.slice(stepOffset, stepOffset + pageSize) };
    });
    return starts;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fails in the words of the list of sessions", async () => {
    const list = () =>
      new AntigravityAdapter()
        .listSessions({ limit: 1 })
        .catch(({ message }) => ({ error: message }));
    run([]);
    expect(await search()).toEqual({
      error:
        "Antigravity is not running on this machine. Start it, then try again.",
    });
    expect(await search()).toEqual(await list());

    run([instance]);
    vi.spyOn(rpc, "call").mockRejectedValue(new Error("refused"));
    expect(await search()).toEqual({
      error:
        "Antigravity does not answer. Check that it is still running, then try again.",
    });
    expect(await search()).toEqual(await list());
  });

  it("finds Antigravity again after a restart", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    run([instance]);
    vi.spyOn(rpc, "call")
      .mockRejectedValueOnce(new Error("refused"))
      .mockResolvedValue({
        trajectorySummaries: { c1: { summary: "A needle" } },
      });
    expect(await search()).toMatchObject({
      results: [{ id: "c1", title: "A needle" }],
    });
  });

  it("looks into the conversations of every Antigravity app", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    run([instance, { ...instance, pid: 2 }]);
    vi.spyOn(rpc, "call").mockImplementation(async (method, body, one) => {
      const id = `in-app-${one!.pid}`;
      if (method === "GetAllCascadeTrajectories")
        return { trajectorySummaries: { [id]: { summary: id } } };
      const { cascadeId, stepOffset } = body as Record<string, unknown>;
      // Each one only knows its own.
      if (cascadeId !== id) throw new Error("not found");
      return { steps: stepOffset ? [] : [said("A needle")] };
    });
    const { results } = await search();
    expect(results.map(({ id }: { id: string }) => id)).toEqual([
      "in-app-1",
      "in-app-2",
    ]);
  });

  it("reads a long conversation to its end, and every step once", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    run([instance]);
    const steps = Array.from({ length: 1_200 }, (_, index) =>
      said(index === 1_100 ? "A needle" : "Hay"),
    );
    const requests = answer({ "long-one": { summary: "Hay" } }, steps, 500);
    expect(await search()).toMatchObject({
      results: [{ id: "long-one", snippets: ["A needle"], matchCount: 1 }],
    });
    expect(requests).toEqual([0, 500, 1_000, 1_200]);
  });

  it("names what it finds like the list of conversations", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    run([instance]);
    answer(
      {
        "4f0c9a1e-shared": { summary: "[porta 3eaee9] You are Codex" },
        "8d2b7c6f-untitled": { summary: "" },
        "a93e5d10-other": { summary: "Something else" },
      },
      [said("Look for the needle")],
    );
    const { results } = await search();
    expect(results.map(({ title }: { title: string }) => title)).toEqual([
      "Shared thread",
      "8d2b7c6f",
      "Something else",
    ]);
  });
});
