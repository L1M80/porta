/** Finds the transcripts of Claude Code and tells what each one is about. */

import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { oneLine } from "../text.js";
import { promptOf } from "./entries.js";
import { asText, parseLine } from "./json.js";
import { isFolderOf, mayBelongTo } from "./projects.js";

/** Subagents have transcripts too, but their names are not UUIDs. */
const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EXTENSION = ".jsonl";
/** Read from both ends of a transcript. Titles are repeated near the end. */
const EDGE_BYTES = 256 * 1024;
/** Read from the beginning until there is a message, which can have pictures. */
const MAX_BEGINNING_BYTES = 64 * EDGE_BYTES;
const MAX_TITLE_CHARS = 100;

export interface Transcript {
  sessionId: string;
  path: string;
  /** Name of the project folder that holds it. */
  folder: string;
  size: number;
  mtimeMs: number;
}

export interface Summary {
  title: string;
  /** False when the human only used commands that need no model. */
  isConversation: boolean;
  /** The directory the session was started in. */
  cwd?: string;
  createdAt?: string;
}

/** Stored titles, the best one first. The last entry of each type counts. */
const TITLE_FIELDS: Record<string, string> = {
  "custom-title": "customTitle",
  "ai-title": "aiTitle",
  summary: "summary",
};

export class Transcripts {
  private readonly root: string;
  private readonly summaries = new Map<
    string,
    { size: number; mtimeMs: number; summary: Promise<Summary | undefined> }
  >();

  constructor(configDir: string) {
    this.root = join(configDir, "projects");
  }

  async find(sessionId: string): Promise<Transcript | undefined> {
    if (!SESSION_ID.test(sessionId)) return undefined;
    const folders = await readdir(this.root).catch(() => []);
    const found = await Promise.all(
      folders.map((folder) => this.look(folder, sessionId)),
    );
    return newestFirst(
      found.filter((transcript) => transcript !== undefined),
    )[0];
  }

  /** Most recently changed first. */
  async list(project?: string): Promise<Transcript[]> {
    const found: Transcript[][] = [];
    // One folder at a time, because thousands of answers at once would keep
    // Porta from doing anything else.
    for (const folder of await readdir(this.root).catch(() => [])) {
      if (!project || mayBelongTo(folder, project))
        found.push(await this.inFolder(folder));
    }
    const seen = new Set<string>();
    return newestFirst(found.flat()).filter(
      ({ sessionId }) => !seen.has(sessionId) && seen.add(sessionId),
    );
  }

  /** Undefined when the file cannot be read. */
  summarize(transcript: Transcript): Promise<Summary | undefined> {
    const { path, size, mtimeMs } = transcript;
    const known = this.summaries.get(path);
    if (known?.size === size && known.mtimeMs === mtimeMs) return known.summary;
    const summary = readSummary(transcript).catch(() => {
      // Another program can lock the file for a moment.
      this.summaries.delete(path);
      return undefined;
    });
    this.summaries.set(path, { size, mtimeMs, summary });
    return summary;
  }

  private async inFolder(folder: string): Promise<Transcript[]> {
    const names = await readdir(join(this.root, folder)).catch(() => []);
    const found = await Promise.all(
      names
        .filter((name) => name.endsWith(EXTENSION))
        .map((name) => name.slice(0, -EXTENSION.length))
        .filter((name) => SESSION_ID.test(name))
        .map((sessionId) => this.look(folder, sessionId)),
    );
    return found.filter((transcript) => transcript !== undefined);
  }

  private async look(
    folder: string,
    sessionId: string,
  ): Promise<Transcript | undefined> {
    const path = join(this.root, folder, sessionId + EXTENSION);
    const info = await stat(path).catch(() => undefined);
    return info?.isFile()
      ? { sessionId, path, folder, size: info.size, mtimeMs: info.mtimeMs }
      : undefined;
  }
}

const newestFirst = (transcripts: Transcript[]) =>
  transcripts.sort((a, b) => b.mtimeMs - a.mtimeMs);

async function readSummary({
  path,
  folder,
  size,
}: Transcript): Promise<Summary> {
  const titles = new Map<string, string>();
  const directories: string[] = [];
  let createdAt = "";
  let firstPrompt = "";
  let lastPrompt = "";
  let command = "";
  let isAnswered = false;

  for (const line of await linesAtEdges(path, size)) {
    const type =
      /"type":"(user|assistant|custom-title|ai-title|summary|last-prompt)"/.exec(
        line,
      )?.[1];
    const entry = type && parseLine(line);
    if (!entry) continue;
    const field = TITLE_FIELDS[asText(entry.type)];
    if (field) {
      titles.set(asText(entry.type), asText(entry[field]));
      continue;
    }
    lastPrompt = asText(entry.lastPrompt) || lastPrompt;
    createdAt ||= asText(entry.timestamp);
    if (entry.cwd) directories.push(asText(entry.cwd));
    if (entry.type === "assistant") isAnswered = true;
    const prompt = firstPrompt ? undefined : promptOf(entry);
    if (prompt?.isCommand) command ||= prompt.text;
    else if (prompt) firstPrompt = prompt.text || "[Image]";
  }

  const prompt = firstPrompt || lastPrompt;
  const stored = Object.keys(TITLE_FIELDS).map((type) => titles.get(type));
  return {
    title: oneLine(
      stored.find(Boolean) ?? (prompt || command),
      MAX_TITLE_CHARS,
    ),
    isConversation: prompt !== "" || (command !== "" && isAnswered),
    // The agent can change its directory. The session stays in the first one.
    cwd: directories.find((cwd) => isFolderOf(folder, cwd)) ?? directories[0],
    createdAt: createdAt || undefined,
  };
}

/**
 * The whole file when it is small, else its first and last lines. The first
 * ones tell where the session began, so they go up to the first message.
 */
async function linesAtEdges(path: string, size: number): Promise<string[]> {
  const file = await open(path);
  try {
    const read = async (start: number, end: number) => {
      const { buffer, bytesRead } = await file.read(
        Buffer.alloc(end - start),
        0,
        end - start,
        start,
      );
      return buffer.toString("utf8", 0, bytesRead).split("\n");
    };
    const tailStart = size - EDGE_BYTES;
    for (let end = EDGE_BYTES; end < tailStart; end *= 4) {
      // The cut goes through a line on either side.
      const head = (await read(0, end)).slice(0, -1);
      const hasBegun = head.some((line) => line.includes('"cwd":"'));
      if (hasBegun || end >= MAX_BEGINNING_BYTES)
        return [...head, ...(await read(tailStart, size)).slice(1)];
    }
    return await read(0, size);
  } finally {
    await file.close();
  }
}
