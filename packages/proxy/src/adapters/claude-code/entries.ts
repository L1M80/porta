/**
 * The entries of a transcript that belong to the conversation. A transcript
 * holds many others, which are bookkeeping of Claude Code.
 */

import type { StoredImage } from "../turn-images.js";
import { asRecord, asText, contentBlocks, textOf, type Json } from "./json.js";

const INTERRUPTION = "[Request interrupted by user";
const NOTIFICATION = "<task-notification>";
/** Tags around text that Claude Code writes in the human's name. */
const ADDED_TEXT =
  /^\s*<(local-command-\w+|bash-\w+|task-notification|system-reminder|user-memory-input|teammate-message|ide_\w+)\b/;
const COMMAND = /^\s*<command-(name|message)>/;

export interface Prompt {
  /** Empty when there is nothing but pictures. */
  text: string;
  images: StoredImage[];
  /** Claude Code handles some slash commands itself, without the model. */
  isCommand: boolean;
}

const messageBlocks = (entry: Json) => contentBlocks(asRecord(entry.message));

const isFromHuman = (origin: unknown) =>
  (asRecord(origin).kind ?? "human") === "human";

/** What the human wrote. Undefined for every other entry. */
export function promptOf(entry: Json): Prompt | undefined {
  if (
    entry.type !== "user" ||
    entry.isMeta ||
    entry.isSidechain ||
    entry.isCompactSummary ||
    !isFromHuman(entry.origin) ||
    isToolResult(entry) ||
    isInterruption(entry)
  ) {
    return undefined;
  }
  const blocks = messageBlocks(entry).filter(
    ({ text }) => !isAdded(asText(text)),
  );
  const text = textOf(blocks);
  if (COMMAND.test(text)) {
    const command = [
      insideTag(text, "command-name"),
      insideTag(text, "command-args"),
    ];
    const name = command.filter(Boolean).join(" ");
    return { text: name, images: [], isCommand: true };
  }
  return madeOf(blocks);
}

/** Undefined when nothing is left that the human wrote or showed. */
function madeOf(blocks: Json[]): Prompt | undefined {
  const text = textOf(blocks);
  const images = blocks
    .filter(({ type }) => type === "image")
    .map(({ source }) => {
      const { type, media_type, data } = asRecord(source);
      return type === "base64"
        ? { mimeType: asText(media_type), data: asText(data) }
        : undefined;
    });
  return text.trim() || images.length > 0
    ? { text: text.trim() ? text : "", images, isCommand: false }
    : undefined;
}

/** The human can quote such a text, and then goes on after it. */
function isAdded(text: string): boolean {
  const tag = ADDED_TEXT.exec(text)?.[1];
  // Here Claude Code goes on as well.
  if (tag === "task-notification") return text.includes(`</${tag}>`);
  return tag !== undefined && /<\/[\w-]+>\s*$/.test(text);
}

/** What the human added while the agent was working on a prompt. */
export function additionOf({ attachment }: Json): Prompt | undefined {
  const { type, commandMode, prompt, origin } = asRecord(attachment);
  return type === "queued_command" &&
    commandMode === "prompt" &&
    isFromHuman(origin)
    ? madeOf(contentBlocks({ content: prompt }))
    : undefined;
}

/** What a command printed that ran apart from the conversation. */
export function commandOutput({ subtype, content }: Json): string {
  if (subtype !== "local_command") return "";
  // More text follows when the command only started something.
  const output = /^<local-command-stdout>([\s\S]*)<\/local-command-stdout>\s*$/;
  return output.exec(asText(content))?.[1].trim() ?? "";
}

/** Messages that no model wrote only fill gaps, unless they are errors. */
export const isAnswer = (entry: Json): boolean =>
  entry.type === "assistant" &&
  (asRecord(entry.message).model !== "<synthetic>" ||
    entry.isApiErrorMessage === true);

export const isToolResult = (entry: Json): boolean =>
  messageBlocks(entry).some(({ type }) => type === "tool_result");

export const isInterruption = (entry: Json): boolean =>
  entry.type === "user" &&
  textOf(messageBlocks(entry)).startsWith(INTERRUPTION);

/** Work in the background ended, and Claude Code told the model about it. */
export const isNotification = (entry: Json): boolean =>
  entry.type === "user" &&
  textOf(messageBlocks(entry)).startsWith(NOTIFICATION);

/**
 * What such an entry says, in the shape that Claude Code prints. While the agent
 * is working, the model gets it as an attachment.
 */
export function notificationIn(entry: Json): Json | undefined {
  const { commandMode, prompt } = asRecord(entry.attachment);
  const isAttached = commandMode === "task-notification";
  if (!isAttached && !isNotification(entry)) return undefined;
  const text = textOf(
    isAttached ? contentBlocks({ content: prompt }) : messageBlocks(entry),
  );
  return {
    subtype: "task_notification",
    task_id: insideTag(text, "task-id"),
    tool_use_id: insideTag(text, "tool-use-id"),
    status: insideTag(text, "status"),
  };
}

function insideTag(text: string, tag: string): string {
  const start = text.indexOf(`<${tag}>`);
  const end = text.indexOf(`</${tag}>`, start);
  return start < 0 || end < 0
    ? ""
    : text.slice(start + tag.length + 2, end).trim();
}
