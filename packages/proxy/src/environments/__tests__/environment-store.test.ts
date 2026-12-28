import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AddEnvironmentResponse } from "../../contract/index.js";
import { EnvironmentStore } from "../environment-store.js";
import type { OfferedAgent } from "../link-protocol.js";

const codex = {
  adapterId: "codex",
  name: "Codex",
  handle: "codex",
  capabilities: {
    newSessions: true,
    searchContent: true,
    accessLevels: [
      { level: "ask", name: "Read only", description: "Always ask" },
    ],
  },
} satisfies OfferedAgent;

describe("EnvironmentStore", { timeout: 20_000 }, () => {
  let parent: string;
  let folder: string;
  let file: string;

  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), "porta-environments-"));
    folder = join(parent, "data");
    file = join(folder, "environments.json");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(parent, { recursive: true, force: true });
  });

  /** Makes every write fail, whichever system the test runs on. */
  const breakWrites = () => mkdirSync(`${file}.tmp`);

  it.each([true, false])(
    "reads an old registration with accessLevels: %s",
    (enabled) => {
      const store = new EnvironmentStore(folder);
      const { environment, token } = store.add("Laptop");
      store.saveAgents(environment.id, [codex]);
      const data = JSON.parse(readFileSync(file, "utf8"));
      data.environments[0].agents[0].capabilities.accessLevels = enabled;
      writeFileSync(file, JSON.stringify(data));
      const reopened = new EnvironmentStore(folder);
      expect(reopened.problem).toBeUndefined();
      expect(reopened.authenticate(token)?.id).toBe(environment.id);
      const [agent] = reopened.list()[0].agents;
      expect(agent.capabilities.accessLevels.map(({ level }) => level)).toEqual(
        enabled ? ["ask", "edit"] : [],
      );
      reopened.add("Desktop");
      expect(new EnvironmentStore(folder).authenticate(token)?.id).toBe(
        environment.id,
      );
    },
  );

  it("shows a token once and keeps only its hash", () => {
    const { environment, token } = new EnvironmentStore(folder).add("Laptop");
    expect(environment).toEqual({
      id: expect.stringMatching(/^env_[0-9a-f]{16}$/),
      name: "Laptop",
      kind: "remote",
      connected: false,
      agents: [],
    });
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);

    const stored = readFileSync(file, "utf8");
    expect(stored).not.toContain(token);
    expect(stored).toContain(createHash("sha256").update(token).digest("hex"));
    expect(readdirSync(folder)).toEqual(["environments.json"]);
  });

  it.skipIf(process.platform === "win32")("keeps other users out", () => {
    const store = new EnvironmentStore(folder);
    const { environment } = store.add("Laptop");
    store.saveAgents(environment.id, [codex]);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("knows a machine by its token, also after a restart", () => {
    const store = new EnvironmentStore(folder);
    const laptop = store.add("Laptop");
    const desktop = store.add("Laptop");
    expect(laptop.environment.id).not.toBe(desktop.environment.id);

    for (const each of [store, new EnvironmentStore(folder)]) {
      expect(each.authenticate(laptop.token)?.id).toBe(laptop.environment.id);
      expect(each.authenticate(desktop.token)?.id).toBe(desktop.environment.id);
      expect(each.authenticate(`${laptop.token}x`)).toBeUndefined();
      expect(each.authenticate("")).toBeUndefined();
    }
  });

  it("revokes the token of a removed machine for good", () => {
    const store = new EnvironmentStore(folder);
    const { environment, token } = store.add("Laptop");
    const kept = store.add("Desktop");
    const removed: string[] = [];
    store.on("removed", (id) => removed.push(id));

    expect(store.remove("env_0000000000000000")).toBe(false);
    expect(store.remove(environment.id)).toBe(true);
    expect(store.remove(environment.id)).toBe(false);
    expect(removed).toEqual([environment.id]);
    for (const each of [store, new EnvironmentStore(folder)]) {
      expect(each.authenticate(token)).toBeUndefined();
      expect(each.get(environment.id)).toBeUndefined();
      expect(each.list().map(({ id }) => id)).toEqual([kept.environment.id]);
    }
  });

  describe("when another server uses the same folder", () => {
    let store: EnvironmentStore;
    let other: EnvironmentStore;
    let laptop: AddEnvironmentResponse;
    let desktop: AddEnvironmentResponse;
    let tower: AddEnvironmentResponse;
    let removed: string[];

    beforeEach(() => {
      store = new EnvironmentStore(folder);
      laptop = store.add("Laptop");
      desktop = store.add("Desktop");
      other = new EnvironmentStore(folder);
      removed = [];
      other.on("removed", (id) => removed.push(id));
      store.remove(laptop.environment.id);
      tower = store.add("Tower");
    });

    it("lets in only the machines that are known now", () => {
      expect(other.authenticate(laptop.token)).toBeUndefined();
      expect(removed).toEqual([laptop.environment.id]);
      expect(other.authenticate(tower.token)?.id).toBe(tower.environment.id);
    });

    it("lists only the machines that are known now", () => {
      expect(other.list().map(({ name }) => name)).toEqual([
        "Desktop",
        "Tower",
      ]);
      expect(removed).toEqual([laptop.environment.id]);
    });

    it("does not undo what the other one changed", () => {
      other.saveAgents(desktop.environment.id, [codex]);
      expect(removed).toEqual([laptop.environment.id]);
      const known = new EnvironmentStore(folder).list();
      expect(known.map(({ name, agents }) => [name, agents])).toEqual([
        ["Desktop", [codex]],
        ["Tower", []],
      ]);
    });
  });

  it("remembers what a machine offered", () => {
    const store = new EnvironmentStore(folder);
    const { id } = store.add("Laptop").environment;
    store.saveAgents(id, [codex]);
    const known = new EnvironmentStore(folder).get(id);
    expect(known).toEqual({ id, name: "Laptop", agents: [codex] });
  });

  it("reads a file that also says when it last saw a machine", () => {
    const { environment, token } = new EnvironmentStore(folder).add("Laptop");
    const { environments } = JSON.parse(readFileSync(file, "utf8"));
    const [laptop] = environments;
    laptop.lastSeenAt = "2026-12-01T10:00:00.000Z";
    writeFileSync(file, JSON.stringify({ environments: [laptop] }));

    const store = new EnvironmentStore(folder);
    const { id } = environment;
    expect(store.authenticate(token)).toEqual({
      id,
      name: "Laptop",
      agents: [],
    });
    store.saveAgents(id, [codex]);
    expect(readFileSync(file, "utf8")).not.toContain("lastSeenAt");
  });

  it("changes nothing when it cannot save", () => {
    const store = new EnvironmentStore(folder);
    const { environment, token } = store.add("Laptop");
    const stored = readFileSync(file, "utf8");
    breakWrites();

    expect(() => store.add("Desktop")).toThrow();
    expect(() => store.remove(environment.id)).toThrow();
    expect(store.list().map(({ name }) => name)).toEqual(["Laptop"]);
    expect(store.authenticate(token)?.id).toBe(environment.id);
    expect(readFileSync(file, "utf8")).toBe(stored);
  });

  it("lets a known machine work although the file cannot be written", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = new EnvironmentStore(folder);
    const { environment, token } = store.add("Laptop");
    breakWrites();

    store.saveAgents(environment.id, [codex]);
    expect(warn).toHaveBeenCalledOnce();
    expect(store.authenticate(token)?.id).toBe(environment.id);
    expect(store.problem).toBeUndefined();
  });

  describe("when the file cannot be read", () => {
    const error = vi.fn();

    beforeEach(() => {
      error.mockReset();
      vi.spyOn(console, "error").mockImplementation(error);
    });

    it.each([
      ["is cut off", '{"environments": [{"id": "env_secret'],
      ["has another shape", '{"environments": [{"id": "env_secret"}]}'],
      ["is empty", ""],
    ])("says why and leaves it alone when it %s", (_case, content) => {
      mkdirSync(folder);
      writeFileSync(file, content);
      const store = new EnvironmentStore(folder);
      expect(store.list()).toEqual([]);
      expect(store.problem).toContain(file);
      expect(store.problem).toContain("Repair the file");
      expect(store.problem).not.toContain("env_secret");
      expect(() => store.add("Laptop")).toThrow(store.problem);
      // Nobody can say whether there is such a machine.
      expect(() => store.remove("env_0000000000000000")).toThrow(store.problem);
      expect(readFileSync(file, "utf8")).toBe(content);
      expect(error).toHaveBeenCalledOnce();
      expect(error).toHaveBeenCalledWith(`[environments] ${store.problem}`);
    });

    it("names the file when it is something else", () => {
      mkdirSync(file, { recursive: true });
      const store = new EnvironmentStore(folder);
      expect(store.problem).toContain(`Porta cannot read ${file}: E`);
      expect(() => store.add("Laptop")).toThrow(store.problem);
      expect(statSync(file).isDirectory()).toBe(true);
    });

    it("lets nobody in until it is repaired", () => {
      const store = new EnvironmentStore(folder);
      const { environment, token } = store.add("Laptop");
      const stored = readFileSync(file, "utf8");
      writeFileSync(file, "{");
      const removed = vi.fn();
      store.on("removed", removed);
      const fresh = new EnvironmentStore(folder);
      for (const each of [store, fresh]) {
        expect(each.authenticate(token)).toBeUndefined();
        expect(each.problem).toBeDefined();
      }
      // A machine that is connected does not lose its place.
      expect(store.get(environment.id)?.name).toBe("Laptop");
      expect(removed).not.toHaveBeenCalled();

      writeFileSync(file, stored);
      expect(fresh.get(environment.id)?.name).toBe("Laptop");
      for (const each of [store, fresh]) {
        expect(each.authenticate(token)?.id).toBe(environment.id);
        expect(each.problem).toBeUndefined();
      }
    });
  });
});
