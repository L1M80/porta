/**
 * Starts a command-line agent and talks to it in lines of JSON.
 *
 * The agent runs in a process group of its own, so stopping it also stops the
 * commands it started. When Porta dies, its standard input closes. An agent then
 * ends by itself, but it can finish its turn first.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { delimiter, extname, isAbsolute, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { runCommand } from "../platform/shared.js";
import { AdapterError } from "./types.js";

/** How long a process gets to end by itself before it is killed. */
const STOP_GRACE_MS = 3_000;
/** Kept to explain a process that ends unexpectedly. */
const STDERR_TAIL_CHARS = 2_000;
/** What cmd.exe does not act on, inside and outside of quotes. */
const CMD_SAFE_ARGUMENT = /^[\w@+=:,./\\[\]{}"-]+$/;

export interface AgentCommand {
  /** Name on the PATH, or an absolute path. */
  command: string;
  /** Arguments that come before the adapter's own. */
  args?: string[];
}

export interface AgentProcessOptions extends AgentCommand {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  onMessage: (message: Record<string, unknown>) => void;
  /** Called once, after the last message. */
  onExit: (reason: string) => void;
}

/** Finds the file to run. Undefined when the command is not installed. */
export function findCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const extensions =
    platform === "win32" && !extname(command) ? [".exe", ".cmd", ".bat"] : [""];
  const folders = isAbsolute(command)
    ? [""]
    : (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  for (const extension of extensions) {
    for (const folder of folders) {
      const file = folder
        ? join(folder, command + extension)
        : command + extension;
      if (existsSync(file)) return file;
    }
  }
  return undefined;
}

/** Passes an argument through cmd.exe, which npm's `.cmd` launchers need. */
export function quoteForCmd(arg: string): string {
  // The program would read a backslash before a quote as an escape.
  if (!CMD_SAFE_ARGUMENT.test(arg) || /\\("|$)/.test(arg)) {
    throw new AdapterError(
      "agent_error",
      "An argument cannot be passed safely.",
    );
  }
  return arg.includes('"') ? `"${arg.replaceAll('"', '\\"')}"` : arg;
}

/** How a program was started. Undefined when the system does not say. */
export async function commandLineOf(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  try {
    if (platform === "linux") {
      const args = await readFile(`/proc/${pid}/cmdline`, "utf8");
      return args.replaceAll("\0", " ").trim() || undefined;
    }
    const text = await (platform === "win32"
      ? runCommand("powershell.exe", [
          "-NoProfile",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`,
        ])
      : runCommand("ps", ["-ww", "-o", "args=", "-p", String(pid)]));
    return text.trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Splits a stream at "\n" only. Node's readline also splits at U+2028 and
 * U+2029, which are legal inside a JSON string.
 */
export function readLines(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
): void {
  const decoder = new StringDecoder("utf8");
  let line = "";
  stream.on("data", (chunk: Buffer) => {
    // Only the new part is searched, because one line can have many megabytes.
    const [first, ...others] = decoder.write(chunk).split("\n");
    line += first;
    for (const next of others) {
      if (line.trim()) onLine(line);
      line = next;
    }
  });
  stream.on("end", () => {
    if (line.trim()) onLine(line);
  });
}

export class AgentProcess {
  private readonly child: ChildProcess;
  private stderrTail = "";
  private readonly exited: Promise<void>;
  private hasExited = false;

  constructor(options: AgentProcessOptions) {
    const file = findCommand(options.command, options.env);
    if (!file) {
      throw new AdapterError(
        "agent_unavailable",
        `Porta could not find "${options.command}" on this machine.`,
      );
    }
    // Node refuses to start .cmd and .bat files without a shell.
    const shell = process.platform === "win32" && /\.(cmd|bat)$/i.test(file);
    const args = options.args ?? [];
    this.child = spawn(
      shell ? `"${file}"` : file,
      shell ? args.map(quoteForCmd) : args,
      {
        cwd: options.cwd,
        env: options.env,
        shell,
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    this.exited = new Promise((resolve) => {
      const end = (reason: string) => {
        if (this.hasExited) return;
        this.hasExited = true;
        resolve();
        options.onExit(reason);
      };
      this.child.once("error", (err) => end(err.message));
      // "close" comes after the output was read to its end, unlike "exit".
      this.child.once("close", (code, signal) =>
        end(
          this.stderrTail.trim() ||
            `It ended with ${signal ?? `code ${code}`}.`,
        ),
      );
    });
    // Writing to a process that just ended must not crash the server.
    this.child.stdin?.on("error", () => {});
    this.child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_CHARS);
    });
    readLines(this.child.stdout!, (line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return; // Some agents print a plain line before they start.
      }
      if (message && typeof message === "object" && !Array.isArray(message)) {
        options.onMessage(message as Record<string, unknown>);
      }
    });
  }

  send(message: Record<string, unknown>): void {
    if (this.child.stdin?.writable) {
      this.child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  }

  /** Lets the agent finish what it writes, then ends it. */
  async stop(graceMs = STOP_GRACE_MS): Promise<void> {
    if (this.hasExited) return;
    this.child.stdin?.end();
    const timer = setTimeout(() => this.kill(), graceMs);
    await this.exited;
    clearTimeout(timer);
  }

  /** Ends the agent and everything it started, now. */
  kill(): void {
    const { pid } = this.child;
    if (this.hasExited || pid === undefined) return;
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        windowsHide: true,
      });
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      this.child.kill("SIGKILL");
    }
  }
}
