/** What was said in a turn: the prompt with its pictures, and the answer. */

import { readFile, stat } from "node:fs/promises";
import { imageExtension, mimeTypeFor } from "../../image-type.js";
import { MAX_IMAGE_CHARS, type StoredImage } from "../turn-images.js";
import type { ThreadItem, Turn, UserInput } from "./protocol.js";

/** The IDE extension puts what the editor shows in front of the prompt. */
const IDE_PROMPT =
  /^# Context from my IDE setup:[\s\S]*?\n## My request for Codex:\n([\s\S]*)$/;

/** Clocks can jump, and the times of a turn are in whole seconds. */
const TOLERANCE_MS = 3_000;

export type UserMessage = Extract<ThreadItem, { type: "userMessage" }>;

const userMessagesIn = (items: ThreadItem[]): UserMessage[] =>
  items.filter((item) => item.type === "userMessage");

const inputOf = (items: ThreadItem[]): UserInput[] =>
  userMessagesIn(items).flatMap(({ content }) => content);

export function promptOf(items: ThreadItem[]): string {
  return inputOf(items)
    .flatMap(({ type, text }) => (type === "text" && text ? [text] : []))
    .map((text) => IDE_PROMPT.exec(text)?.[1] ?? text)
    .join("\n\n");
}

/**
 * Codex only has the path of some pictures. Their files are read when the times
 * of the turn are given, in seconds as Codex counts.
 */
export async function imagesOf(
  items: ThreadItem[],
  turn?: { startedAt: number; endedAt: number },
): Promise<StoredImage[]> {
  return Promise.all(
    userMessagesIn(items).flatMap(({ content, startedAtMs }, index) => {
      // While Codex works, the human can say and show it more.
      const latest = index === 0 ? turn?.startedAt : turn?.endedAt;
      return content
        .filter(({ type }) => type === "image" || type === "localImage")
        .map(async ({ url = "", path }) => {
          if (path === undefined) return fromDataUrl(url);
          if (latest === undefined) return undefined;
          return fromFile(path, startedAtMs ?? latest * 1000);
        });
    }),
  );
}

function fromDataUrl(url: string): StoredImage {
  const [, mimeType, data] = /^data:([^;,]+);base64,(.+)$/s.exec(url) ?? [];
  return data ? { mimeType, data } : undefined;
}

/** @param sentAt When Codex got the picture at the latest, in milliseconds. */
async function fromFile(path: string, sentAt: number): Promise<StoredImage> {
  try {
    const file = await stat(path);
    // The file can be something else by now. That must not end up in a thread.
    const hasChanged = file.mtimeMs >= sentAt + TOLERANCE_MS;
    if (hasChanged || !file.isFile() || file.size > MAX_IMAGE_CHARS)
      return undefined;
    const data = await readFile(path);
    const extension = imageExtension(data);
    return (
      extension && {
        mimeType: mimeTypeFor(extension),
        data: data.toString("base64"),
      }
    );
  } catch {
    return undefined; // Many of them are temporary files.
  }
}

export function promptIdOf(items: ThreadItem[]): string | undefined {
  const prompt = items.find((item) => item.type === "userMessage");
  return prompt?.clientId ?? undefined;
}

/** Codex can take a while before it notes the first message of a turn. */
export const hasPrompt = ({ items }: Turn): boolean =>
  userMessagesIn(items).length > 0;

/** How Porta finds one of its turns again. */
export interface TurnIds {
  promptId: string;
  /** Known once Codex has the prompt. */
  nativeTurnId?: string;
}

export const isTurnOf = (
  { nativeTurnId, promptId }: TurnIds,
  { id, items }: Turn,
): boolean => id === nativeTurnId || promptIdOf(items) === promptId;

/**
 * The last message that is not a comment on the work, with the plan if there
 * is one. Only a turn that is complete may fall back to a comment.
 */
export function answerOf(
  items: Iterable<ThreadItem>,
  complete: boolean,
  finalOnly = false,
): string {
  let answer = "";
  let plan = "";
  let comment = "";
  for (const item of items) {
    if (item.type === "plan") plan = item.text;
    if (item.type !== "agentMessage" || !item.text.trim()) continue;
    if (finalOnly && item.phase != null && item.phase !== "final_answer")
      continue;
    if (item.phase === "commentary") comment = item.text;
    else answer = item.text;
  }
  if (finalOnly) return answer;
  const text = [answer, plan].filter((part) => part.trim()).join("\n\n");
  return text || (complete ? comment : "");
}
