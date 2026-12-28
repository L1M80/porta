import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AgentProcess,
  commandLineOf,
  findCommand,
  quoteForCmd,
  readLines,
} from "../agent-process.js";

describe("readLines", () => {
  const collect = (chunks: Buffer[]) => {
    const stream = new PassThrough();
    const lines: string[] = [];
    readLines(stream, (line) => lines.push(line));
    for (const chunk of chunks) stream.write(chunk);
    stream.end();
    return new Promise<string[]>((resolve) =>
      stream.on("end", () => resolve(lines)),
    );
  };

  it("splits only at line feeds, not at Unicode separators", async () => {
    const text = JSON.stringify({ text: "one\u2028two\u2029three" });
    expect(await collect([Buffer.from(`${text}\n{"b":1}`)])).toEqual([
      text,
      '{"b":1}',
    ]);
  });

  it("joins a character that was cut between two chunks", async () => {
    const bytes = Buffer.from('{"text":"日本"}\n');
    expect(await collect([bytes.subarray(0, 10), bytes.subarray(10)])).toEqual([
      '{"text":"日本"}',
    ]);
  });
});

describe("AgentProcess", () => {
  let folder: string;
  const processes: AgentProcess[] = [];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "porta-process-"));
  });

  afterEach(async () => {
    for (const agent of processes.splice(0)) agent.kill();
    rmSync(folder, { recursive: true, force: true });
  });

  const start = (source: string) => {
    const file = join(folder, "agent.mjs");
    writeFileSync(file, source);
    const messages: Record<string, unknown>[] = [];
    let agent!: AgentProcess;
    let onFirst: () => void = () => {};
    const first = new Promise<void>((resolve) => (onFirst = resolve));
    const exit = new Promise<string>((resolve) => {
      agent = new AgentProcess({
        command: process.execPath,
        args: [file],
        onMessage: (message) => {
          messages.push(message);
          onFirst();
        },
        onExit: resolve,
      });
    });
    processes.push(agent);
    return { agent, messages, exit, first };
  };

  it("exchanges JSON lines and ignores plain text", async () => {
    const { agent, messages, first } = start(`
      console.log("Welcome");
      process.stdin.on("data", (d) => console.log(JSON.stringify({ got: JSON.parse(d) })));
    `);
    agent.send({ hello: "world" });
    await first;
    expect(messages).toEqual([{ got: { hello: "world" } }]);
    await agent.stop();
  });

  it("explains an unexpected end with what the agent printed", async () => {
    const { exit } = start(
      `console.error("Please sign in first"); process.exit(3);`,
    );
    expect(await exit).toBe("Please sign in first");
  });

  it("delivers the last messages before it reports the end", async () => {
    const { messages, exit } = start(
      `for (let i = 0; i < 500; i++) console.log(JSON.stringify({ i }));`,
    );
    await exit;
    expect(messages).toHaveLength(500);
  });

  it("ends an agent that ignores the closed input", async () => {
    const { agent, exit, first } = start(
      `console.log("{}"); setInterval(() => {}, 1000);`,
    );
    await first;
    await agent.stop(20);
    await exit;
  });

  it("names a command that is not installed", () => {
    expect(
      () =>
        new AgentProcess({
          command: "porta-no-such-agent",
          onMessage: () => {},
          onExit: () => {},
        }),
    ).toThrow(/porta-no-such-agent/);
  });
});

describe("commandLineOf", () => {
  // Both ways work on Linux.
  const systems = process.platform === "linux" ? ["linux", "darwin"] : [];
  it.each([process.platform, ...systems])(
    "tells how a program was started, on %s",
    async (platform) => {
      const child = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)", "--", "--name=one two"],
        { stdio: "ignore" },
      );
      try {
        const text = await commandLineOf(
          child.pid!,
          platform as NodeJS.Platform,
        );
        // Windows also tells the quotes.
        expect(text).toMatch(/ -- "?--name=one two"?$/);
      } finally {
        child.kill("SIGKILL");
      }
    },
  );

  it("knows nothing about a program that is gone", async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await once(child, "exit");
    expect(await commandLineOf(child.pid!)).toBeUndefined();
  });
});

describe("quoteForCmd", () => {
  it("only quotes what needs it", () => {
    const plain = ["-p", "--model", "claude-opus-5[1m]", "C:\\work\\porta"];
    expect(plain.map(quoteForCmd)).toEqual(plain);
    expect(quoteForCmd('--settings={"a":"b"}')).toBe(
      '"--settings={\\"a\\":\\"b\\"}"',
    );
  });

  it.each(["a&b", "%PATH%", "a b", "a^b", 'a\\"b', "C:\\"])(
    "refuses %s",
    (arg) => expect(() => quoteForCmd(arg)).toThrow("passed safely"),
  );

  it.runIf(process.platform === "win32")(
    "gets arguments through a launcher unchanged",
    async () => {
      const folder = mkdtempSync(join(tmpdir(), "porta launcher "));
      try {
        const script = join(folder, "agent.mjs");
        writeFileSync(
          script,
          "console.log(JSON.stringify({ args: process.argv.slice(2) }));",
        );
        const launcher = join(folder, "agent.cmd");
        writeFileSync(
          launcher,
          `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`,
        );
        const args = ['--settings={"a":"b"}', "--tools=A,B", "-p"];
        const messages: unknown[] = [];
        await new Promise((onExit) => {
          new AgentProcess({
            command: launcher,
            args,
            onMessage: (message) => messages.push(message),
            onExit,
          });
        });
        expect(messages).toEqual([{ args }]);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );
});

describe("findCommand", () => {
  it("prefers an .exe over an npm launcher on Windows", () => {
    const folder = mkdtempSync(join(tmpdir(), "porta-path-"));
    try {
      writeFileSync(join(folder, "agent.cmd"), "");
      expect(findCommand("agent", { PATH: folder }, "win32")).toBe(
        join(folder, "agent.cmd"),
      );
      writeFileSync(join(folder, "agent.exe"), "");
      expect(findCommand("agent", { PATH: folder }, "win32")).toBe(
        join(folder, "agent.exe"),
      );
      expect(findCommand("missing", { PATH: folder }, "win32")).toBeUndefined();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
