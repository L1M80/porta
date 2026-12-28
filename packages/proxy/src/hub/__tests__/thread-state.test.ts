/** Where a message stands in the shared order. */

import { expect, it } from "vitest";
import type { Message } from "../../contract/index.js";
import { ThreadState } from "../thread-state.js";

const message: Message = {
  id: "m1",
  seq: 0,
  authorId: "codex",
  text: "It will",
  createdAt: "2026-12-01T10:00:00.000Z",
  to: [],
  audience: [],
  status: "interrupted",
};

it("keeps its place, and notes where its text changed last", () => {
  const state = new ThreadState();
  let seq = 0;
  const save = (changes: Partial<Message>) => {
    const known = state.message(message.id) ?? message;
    const placed = state.placed({ ...known, ...changes }, ++seq);
    const at = message.createdAt;
    state.apply({ type: "message.saved", message: placed, seq, at });
    return [placed.seq, placed.changedSeq];
  };
  expect(save({})).toEqual([1, undefined]);
  expect(save({ audience: ["claude"] })).toEqual([1, undefined]);
  expect(save({ text: "It will grow." })).toEqual([1, 3]);
  expect(save({ status: "complete" })).toEqual([1, 3]);
  expect(save({ text: "It will grow forever." })).toEqual([1, 5]);
});
