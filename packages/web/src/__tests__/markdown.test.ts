import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock import.meta.env before importing the module
vi.stubGlobal("import.meta", {
  env: { VITE_API_BASE: "http://localhost:3100" },
});

// We need to mock `marked` since it may have issues in a Node test environment.
// Instead, let's test `rewriteFileUris` which is pure string manipulation.

describe("rewriteFileUris", () => {
  // Import dynamically to get the mocked version
  let rewriteFileUris: (text: string) => string;

  beforeEach(async () => {
    // Reset modules so import.meta.env is fresh
    vi.resetModules();

    // Stub import.meta.env for the markdown module
    const mod = await import("../utils/markdown");
    rewriteFileUris = mod.rewriteFileUris;
  });

  it("rewrites file:// image URIs to proxy URLs", () => {
    const input = "![screenshot](file:///home/user/image.png)";
    const result = rewriteFileUris(input);
    expect(result).toContain("/api/files?uri=");
    expect(result).toContain(
      encodeURIComponent("file:///home/user/image.png"),
    );
  });

  it("preserves alt text", () => {
    const input = "![my alt text](file:///path/to/img.jpg)";
    const result = rewriteFileUris(input);
    expect(result).toContain("![my alt text]");
  });

  it("handles multiple file:// URIs", () => {
    const input = "![a](file:///one.png) text ![b](file:///two.jpg)";
    const result = rewriteFileUris(input);
    expect(result).toContain(encodeURIComponent("file:///one.png"));
    expect(result).toContain(encodeURIComponent("file:///two.jpg"));
  });

  it("does not modify non-file:// image URIs", () => {
    const input = "![pic](https://example.com/img.png)";
    const result = rewriteFileUris(input);
    expect(result).toBe(input);
  });

  it("does not modify plain text containing file://", () => {
    const input = "See file:///docs/readme.md for details";
    const result = rewriteFileUris(input);
    expect(result).toBe(input);
  });

  it("handles empty alt text", () => {
    const input = "![](file:///path/image.png)";
    const result = rewriteFileUris(input);
    expect(result).toContain("![]");
    expect(result).toContain("/api/files?uri=");
  });

  it("rewrites Windows file URIs without dropping the drive letter", () => {
    const input = "![win](file:///C:/Users/test/image.png)";
    const result = rewriteFileUris(input);
    expect(result).toContain(
      encodeURIComponent("file:///C:/Users/test/image.png"),
    );
  });
});

describe("renderMarkdown", () => {
  let renderMarkdown: (text: string, machine?: string) => string;

  beforeEach(async () => {
    vi.resetModules();
    const mod = await import("../utils/markdown");
    renderMarkdown = mod.renderMarkdown;
  });

  it("converts markdown to HTML", () => {
    const result = renderMarkdown("**bold**");
    expect(result).toContain("<strong>bold</strong>");
  });

  it("caches repeated calls", () => {
    const first = renderMarkdown("# heading");
    const second = renderMarkdown("# heading");
    // Same reference from cache
    expect(first).toBe(second);
  });

  it("converts code blocks", () => {
    const result = renderMarkdown("```js\nconst x = 1;\n```");
    expect(result).toContain("<code");
    expect(result).toContain("const x = 1;");
  });

  it("escapes raw HTML tags", () => {
    const result = renderMarkdown("hello <img src=x onerror=alert(1)>");
    expect(result).toContain("&lt;img");
    expect(result).not.toContain("<img");
  });

  it("drops unsafe markdown links", () => {
    const result = renderMarkdown("[x](javascript:alert(1))");
    expect(result).toContain(">x<");
    expect(result).not.toContain("<a");
    expect(result).not.toContain("javascript:");
  });

  it("drops entity-obfuscated javascript links", () => {
    const result = renderMarkdown("[x](jav&#x61;script:alert(1))");
    expect(result).toContain(">x<");
    expect(result).not.toContain("<a");
    expect(result).not.toContain("javascript:");
  });

  it("drops unsafe markdown images", () => {
    const result = renderMarkdown("![x](javascript:alert(1))");
    expect(result).toContain(">x<");
    expect(result).not.toContain("<img");
  });

  it("shows an image from the server's machine", () => {
    const result = renderMarkdown("![shot](file:///home/user/shot.png)");
    expect(result).toContain('<img src="');
    expect(result).toContain(
      `/api/files?uri=${encodeURIComponent("file:///home/user/shot.png")}"`,
    );
    expect(result).toContain('alt="shot"');
  });

  it.each([
    ["![](file:///home/me/shot.png)", "/home/me/shot.png on Laptop"],
    [
      "![a <b>](file:///home/me/my%20shot%2B1.png)",
      "a &lt;b&gt; (/home/me/my shot+1.png on Laptop)",
    ],
    ["![x](file:///home/me/100%.png)", "x (/home/me/100%.png on Laptop)"],
    ["![x](file:///c%3A/app/shot.png)", "x (c:/app/shot.png on Laptop)"],
    [
      "[![x](file:///home/me/shot.png)](https://example.com)",
      ">x (/home/me/shot.png on Laptop)</a>",
    ],
    // An agent can write the address of Porta itself.
    ["![x](/api/files?uri=file:///a.png)", "x (/a.png on Laptop)"],
    ["![x](/api/files?uri=%zz)", "x (%zz on Laptop)"],
  ])("only names the image of another machine in %s", (text, expected) => {
    const result = renderMarkdown(text, "Laptop");
    expect(result).not.toContain("<img");
    expect(result).toContain(expected);
  });

  it("does not take the same text from two machines for one", () => {
    const text = "![shot](file:///home/me/shot.png)";
    const here = renderMarkdown(text);
    expect(renderMarkdown(text, "Laptop")).toContain("on Laptop)");
    expect(renderMarkdown(text, "Mini")).toContain("on Mini)");
    expect(renderMarkdown(text)).toBe(here);
    expect(here).toContain("<img");
  });

  it.each([
    "https://example.com/a.png?secret=1",
    "HTTP://example.com/a.png",
    "//example.com/a.png",
  ])("links to the image %s instead of loading it", (address) => {
    const result = renderMarkdown(`![a <b> chart](${address})`);
    expect(result).not.toContain("<img");
    expect(result).toContain(`href="${address}"`);
    expect(result).toContain('target="_blank" rel="noopener noreferrer"');
    expect(result).toContain(">a &lt;b&gt; chart</a>");
  });

  it("shows the address of a remote image without a description", () => {
    const result = renderMarkdown("![](https://example.com/a.png)");
    expect(result).toContain(">https://example.com/a.png</a>");
  });

  it("keeps the link around a remote image, as in a badge", () => {
    const result = renderMarkdown(
      "[![build](https://example.com/badge.svg)](https://example.com/ci)",
    );
    expect(result).not.toContain("<img");
    expect(result).not.toContain("badge.svg");
    expect(result.match(/<a /g)).toHaveLength(1);
    expect(result).toContain('href="https://example.com/ci"');
    expect(result).toContain(">build</a>");
  });

  it.each([
    "/api/conversations/1/stop",
    "/api/files/../conversations?uri=1",
    "\\\\example.com/a.png",
    "picture.png",
    "data:image/png;base64,AAAA",
  ])("loads nothing for an image at %s", (address) => {
    const result = renderMarkdown(`![what it shows](${address})`);
    expect(result).not.toContain("<img");
    expect(result).not.toContain("<a ");
    expect(result).toContain("what it shows");
  });

  it.each([
    "/home/me/porta/src/cache.ts:42",
    "src/cache.ts#L42",
    "./README.md",
    "../README.md",
    "README.md",
    "?page=2",
    "#usage",
    "https:cache.ts",
    "https:/home/me/cache.ts",
    "file:///home/me/cache.ts",
    "vscode://file/home/me/cache.ts",
  ])("shows only the text of a link to %s", (address) => {
    const result = renderMarkdown(`See [\`the\` cache](${address}).`);
    expect(result).toBe("<p>See <code>the</code> cache.</p>\n");
  });

  it.each([
    "https://example.com/a?b=1#c",
    "HTTP://example.com",
    "//example.com",
    "mailto:me@example.com",
  ])("links to %s", (address) => {
    const result = renderMarkdown(`[there](${address})`);
    expect(result).toContain(`href="${address}"`);
    expect(result).toContain(">there</a>");
  });

  it("shows text with a number that stands for no character", () => {
    const result = renderMarkdown(
      "[a](//x&#99999999999;) [b](//&#x110000;y) [c](https://example.com)",
    );
    expect(result).toContain(">a</a>");
    expect(result).toContain(">b</a>");
    expect(result).toContain('href="https://example.com"');
  });

  it("handles empty string", () => {
    const result = renderMarkdown("");
    expect(typeof result).toBe("string");
  });
});
