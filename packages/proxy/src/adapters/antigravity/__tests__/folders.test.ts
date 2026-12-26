import { describe, expect, it } from "vitest";
import { projectFromUri } from "../folders.js";

describe("a folder of Antigravity", () => {
  it.each([
    ["file:///home/me/my%20app%20%231", "/home/me/my app #1", "my app #1"],
    ["file:///home/me/porta/", "/home/me/porta", "porta"],
    ["file:///C:/Users/me/My%20App", "C:\\Users\\me\\My App", "My App"],
    ["file:///C:/", "C:\\", "C:"],
    ["file://server/share/app", "\\\\server\\share\\app", "app"],
  ])("%s is %s", (uri, path, name) => {
    expect(projectFromUri(uri)).toEqual({ name, path });
  });

  it("has a name but no path when it is on another host", () => {
    expect(
      projectFromUri("vscode-remote://ssh-remote%2Bbox/home/me/porta"),
    ).toEqual({ name: "porta", path: undefined });
  });
});
