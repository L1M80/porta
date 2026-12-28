import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findDataFolder } from "../data-folder.js";

const find = (PORTA_DATA_DIR?: string) => findDataFolder({ PORTA_DATA_DIR });

describe("findDataFolder", () => {
  it("is in the home folder unless the setting says otherwise", () => {
    expect(find()).toBe(join(homedir(), ".porta"));
    expect(find("")).toBe(join(homedir(), ".porta"));
    const other = resolve("/srv/porta");
    expect(find(other)).toBe(other);
  });

  it("understands ~ as the home folder", () => {
    expect(find("~/porta threads")).toBe(join(homedir(), "porta threads"));
  });

  it.each(["porta", "./porta", "~", "~other/porta"])(
    'refuses "%s", which would end up in the program folder',
    (path) => {
      expect(() => find(path)).toThrow(/PORTA_DATA_DIR .* full path/);
    },
  );
});
