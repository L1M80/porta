import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { registerFileRoutes, resolveSafeHomeFilePath } from "../routes/files.js";

describe("resolveSafeHomeFilePath", () => {
  it("allows files under home", () => {
    expect(resolveSafeHomeFilePath("/home/test/image.png", "/home/test")).toBe(
      "/home/test/image.png",
    );
  });

  it("allows relative paths rooted at home", () => {
    expect(resolveSafeHomeFilePath("pics/cat.png", "/home/test")).toBe(
      "/home/test/pics/cat.png",
    );
  });

  it("rejects parent traversal outside home", () => {
    expect(resolveSafeHomeFilePath("../other/image.png", "/home/test")).toBeNull();
  });

  it("rejects prefix collisions outside home", () => {
    expect(resolveSafeHomeFilePath("/home/test2/image.png", "/home/test")).toBeNull();
  });

  it("allows file URIs under home", () => {
    expect(
      resolveSafeHomeFilePath("file:///home/test/pics/cat.png", "/home/test"),
    ).toBe("/home/test/pics/cat.png");
  });

  it("allows Windows drive-letter URIs under home", () => {
    expect(
      resolveSafeHomeFilePath(
        "file:///C:/Users/test/image.png",
        "C:\\Users\\test",
        true,
      ),
    ).toBe("C:\\Users\\test\\image.png");
  });

  it("allows legacy Windows drive-letter paths under home", () => {
    expect(
      resolveSafeHomeFilePath(
        "/C:/Users/test/image.png",
        "C:\\Users\\test",
        true,
      ),
    ).toBe("C:\\Users\\test\\image.png");
  });

  it("infers Windows paths from a Windows home", () => {
    expect(
      resolveSafeHomeFilePath("file:///C:/Users/test/pics/cat.png", "C:\\Users\\test"),
    ).toBe("C:\\Users\\test\\pics\\cat.png");
  });

  it("rejects Windows paths outside home", () => {
    expect(
      resolveSafeHomeFilePath(
        "file:///D:/shared/image.png",
        "C:\\Users\\test",
        true,
      ),
    ).toBeNull();
  });
});

describe("GET /api/files", () => {
  it("serves an image that cannot run scripts when it is opened as a page", async () => {
    const folder = mkdtempSync(join(tmpdir(), "porta-files-"));
    vi.stubEnv("HOME", folder);
    vi.stubEnv("USERPROFILE", folder);
    try {
      const file = join(folder, "chart.svg");
      writeFileSync(file, "<svg xmlns='http://www.w3.org/2000/svg'/>");
      const app = new Hono();
      registerFileRoutes(app);
      const response = await app.request(
        `/api/files?uri=${encodeURIComponent(file)}`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/svg+xml");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      const policy = response.headers.get("content-security-policy");
      expect(policy).toMatch(/^sandbox; default-src 'none';/);
      expect(await response.text()).toContain("<svg");
    } finally {
      vi.unstubAllEnvs();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
