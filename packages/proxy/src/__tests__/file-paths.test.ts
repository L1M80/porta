import { describe, expect, it } from "vitest";
import {
  isFullPath,
  isSamePath,
  pathFromUri,
  uriFromPath,
} from "../file-paths.js";

describe("file paths", () => {
  it.each([
    ["file:///home/me/porta", "/home/me/porta"],
    ["file:///home/me/my%20app%20%231", "/home/me/my app #1"],
    ["file:///home/me/%E8%A8%AD%E8%A8%88", "/home/me/設計"],
    ["file:///home/me/porta/", "/home/me/porta"],
    ["file://localhost/srv/app", "/srv/app"],
    ["file:///e%3A/Work/novels", "E:\\Work\\novels"],
    ["file:///C:/Users/me/My%20App", "C:\\Users\\me\\My App"],
    ["file:///C:/", "C:\\"],
    ["file://server/share/app", "\\\\server\\share\\app"],
    ["file:///home/me/100%", "/home/me/100%"],
    ["vscode-remote://ssh-remote%2Bbox/home/me/porta", undefined],
  ])("%s is %s", (uri, path) => {
    expect(pathFromUri(uri)).toBe(path);
  });

  it.each([
    ["/home/me/porta", "file:///home/me/porta"],
    ["/home/me/my app #1?", "file:///home/me/my%20app%20%231%3F"],
    ["/home/me/a\\b", "file:///home/me/a%5Cb"],
    ["C:\\Users\\me\\My App", "file:///C:/Users/me/My%20App"],
    ["\\\\server\\share\\app", "file://server/share/app"],
  ])("%s becomes %s", (path, uri) => {
    expect(uriFromPath(path)).toBe(uri);
    expect(pathFromUri(uri)).toBe(path);
  });

  it.each([
    ["/home/me/porta", "/home/me/porta/", true],
    ["/home/me/porta", "/home/me/Porta", false],
    ["c:\\Work\\Porta\\", "C:/work/porta", true],
    ["C:\\Work", "D:\\Work", false],
    ["file:///home/me/my%20notes.md", "/home/me/my notes.md", true],
    ["file:///c%3A/Work/notes.md", "C:\\Work\\notes.md", true],
  ])("%s and %s are the same: %s", (a, b, isSame) => {
    expect(isSamePath(a, b)).toBe(isSame);
  });

  it.each([
    ["/home", true],
    ["C:\\", true],
    ["c:/work", true],
    ["\\\\server\\share", true],
    ["porta", false],
    ["./porta", false],
    ["C:porta", false],
  ])("%s is a full path: %s", (path, isFull) => {
    expect(isFullPath(path)).toBe(isFull);
  });
});
