import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { requireFolder } from "../folder.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("requireFolder", () => {
  it("returns the full path", async () => {
    expect(await requireFolder(here)).toBe(here);
    expect(await requireFolder(join(here, "/"))).toBe(here);
  });

  it("understands ~ as the home folder", async () => {
    expect(await requireFolder("~")).toBe(homedir());
    expect(await requireFolder("~/..")).toBe(resolve(homedir(), ".."));
  });

  it.each([
    ["is not there", join(here, "no-such-folder")],
    ["is a file", fileURLToPath(import.meta.url)],
    ["would be looked for where Porta was started", "."],
    ["belongs to somebody else", "~nobody"],
  ])("refuses one that %s", async (_, path) => {
    await expect(requireFolder(path)).rejects.toThrow(
      `There is no folder ${path} on this machine.`,
    );
  });

  it("asks for one when there is none", async () => {
    await expect(requireFolder("")).rejects.toThrow("Choose a project folder");
  });
});
