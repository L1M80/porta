import { describe, expect, it } from "vitest";
import type { NativeSession, Thread } from "../contract";
import { agent, at, human, snapshot } from "../test/threads";
import {
  foldersInAntigravity,
  foldersOn,
  pathFromUri,
} from "../transforms/projectFolders";

const session = (environmentId: string, path: string, minute: number) =>
  ({
    environmentId,
    adapterId: "codex",
    nativeSessionId: path,
    title: "",
    project: { name: path.split("/").at(-1)!, path },
    updatedAt: at(minute),
    activity: "idle",
  }) satisfies NativeSession;

describe("foldersOn", () => {
  const remoteAgent = agent("codex", {
    agent: { environmentId: "env_1", adapterId: "codex", access: "ask" },
  });
  const thread: Thread = {
    ...snapshot().thread,
    participants: [human, remoteAgent, agent("claude")],
    project: { name: "laptop-app", path: "/home/me/laptop-app" },
    updatedAt: at(9),
  };
  const sources = {
    sessions: [
      session("local", "/work/old", 1),
      session("local", "/work/porta", 5),
      session("local", "/work/porta", 3),
      session("env_1", "/home/me/site", 7),
    ],
    threads: [thread],
    workspaces: [{ uri: "file:///work/my%20notes", name: "my notes" }],
  };

  it("lists each folder of the machine once, the last used one first", () => {
    expect(foldersOn("local", sources).map(({ path }) => path)).toEqual([
      "/work/porta",
      "/work/old",
      "/work/my notes",
    ]);
  });

  it("knows a Windows folder under each of its spellings", () => {
    const folders = foldersOn("local", {
      sessions: [
        session("local", "C:\\Work\\porta", 5),
        session("local", "c:/work/porta", 4),
        session("local", "/Work", 3),
        session("local", "/work", 2),
      ],
      threads: [],
      workspaces: [{ uri: "file:///c%3A/work/porta", name: "porta" }],
    });
    expect(folders.map(({ path }) => path)).toEqual([
      "C:\\Work\\porta",
      "/Work",
      "/work",
    ]);
  });

  it("does not offer a folder of one machine on another", () => {
    expect(foldersOn("env_1", sources).map(({ path }) => path)).toEqual([
      "/home/me/laptop-app",
      "/home/me/site",
    ]);
  });

  it("offers saved folders only locally, preserving the URI of open workspaces", () => {
    const projects = [
      { id: "a", name: "A", path: "C:\\work\\A", uri: "file:///C:/work/A" },
      { id: "b", name: "B", path: "D:\\B", uri: "file:///D:/B" },
    ];
    const workspaces = [{ name: "A", uri: "file:///c%3A/work/a" }];
    const data = { ...sources, projects, workspaces };
    expect(foldersOn("local", data).map(({ name }) => name)).toEqual([
      "porta",
      "old",
      "A",
      "B",
    ]);
    expect(foldersOn("env_1", data)).toEqual(foldersOn("env_1", sources));
    expect(
      foldersInAntigravity(workspaces, projects).map(({ uri }) => uri),
    ).toEqual([workspaces[0].uri, projects[1].uri]);
  });
});

describe("pathFromUri", () => {
  it.each([
    ["file:///work/my%20notes", "/work/my notes"],
    ["file:///c%3A/work/porta", "c:/work/porta"],
    ["file:///work/100%", "/work/100%"],
  ])("turns %s into %s", (uri, path) => {
    expect(pathFromUri(uri)).toBe(path);
  });
});
