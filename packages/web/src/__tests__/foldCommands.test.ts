import { describe, expect, it } from "vitest";
import type { CommandItem, TranscriptItem } from "../contract";
import { foldCommands } from "../transforms/foldCommands";
import { itemsToMessages } from "../transforms/itemsToMessages";

const ran = (more: Partial<CommandItem> = {}): TranscriptItem => ({
  kind: "command",
  command: "ls",
  status: "done",
  ...more,
});
const said: TranscriptItem = { kind: "agent_message", text: "Now I know." };

/** How many commands each line stands for. */
const fold = (...items: TranscriptItem[]) =>
  foldCommands(itemsToMessages(items, 0)).map((row) =>
    Array.isArray(row) ? row.length : 1,
  );

describe("folding commands", () => {
  it("needs three in a row", () => {
    expect(fold()).toEqual([]);
    expect(fold(ran(), ran())).toEqual([1, 1]);
    expect(fold(ran(), ran(), ran())).toEqual([3]);
    expect(fold(ran(), ran(), said, ran(), ran())).toEqual([1, 1, 1, 1, 1]);
  });

  it("begins again after anything else", () => {
    const items = [ran(), ran(), ran(), said, ran(), ran(), ran(), ran()];
    expect(fold(...items)).toEqual([3, 1, 4]);
  });

  it("knows a command that worked by its exit code, or without one", () => {
    const worked = [ran({ exitCode: 0 }), ran(), ran({ status: undefined })];
    expect(fold(...worked)).toEqual([3]);
  });

  it.each([
    { exitCode: 1 },
    { status: "failed" },
    { status: "canceled" },
    { status: "interrupted" },
    { status: "running" },
    { status: "waiting" },
  ] as const)("never hides one that the reader has to see: %o", (more) => {
    const items = [ran(), ran(), ran(), ran(more), ran(), ran(), ran()];
    expect(fold(...items)).toEqual([3, 1, 3]);
  });

  it("leaves nothing out, and changes no order", () => {
    const entries = itemsToMessages(
      [said, ran(), ran(), ran(), ran({ exitCode: 1 }), said],
      7,
    );
    expect(foldCommands(entries).flat()).toEqual(entries);
  });
});
