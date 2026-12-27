import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPlatformAdapter } from "../platform/index.js";
import type * as shared from "../platform/shared.js";

const { runCommand } = vi.hoisted(() => ({ runCommand: vi.fn() }));

vi.mock("../platform/shared.js", async (importOriginal) => ({
  ...(await importOriginal<typeof shared>()),
  runCommand,
}));

// A daemon file can be left over, and something else can have its process ID now.
describe("whether a process is Antigravity", () => {
  beforeEach(() => runCommand.mockReset());

  it.each([
    ["darwin", "/Users/someone/.gemini/bin/agy\n", true],
    [
      "darwin",
      "/Applications/Antigravity.app/bin/language_server_macos_arm\n",
      true,
    ],
    ["darwin", "/Users/agy/bin/node\n", false],
    ["win32", '{"Name":"agy.exe"}\r\n', true],
    ["win32", '{"Name":"language_server_windows_x64.exe"}\r\n', true],
    ["win32", '{"Name":"node.exe"}\r\n', false],
  ] as const)("on %s: %j", async (platform, output, isAntigravity) => {
    runCommand.mockResolvedValue(output);
    const adapter = getPlatformAdapter(platform);
    expect(await adapter.isPidAlive(process.pid)).toBe(isAntigravity);
  });
});
