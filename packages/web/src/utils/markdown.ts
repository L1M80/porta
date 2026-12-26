import { marked, type Tokens } from "marked";
import { pathFromUri } from "../transforms/projectFolders";

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** Images on the server's machine, as `rewriteFileUris` writes them. */
const FILE_PREVIEW = `${import.meta.env.VITE_API_BASE ?? ""}/api/files?uri=`;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** A number that stands for no character must not stop the whole page. */
function characterFor(code: number): string {
  return code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
}

function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g,
    (_match, dec, hex, named) => {
      if (dec) {
        return characterFor(parseInt(dec, 10));
      }
      if (hex) {
        return characterFor(parseInt(hex, 16));
      }
      switch (named.toLowerCase()) {
        case "colon":
          return ":";
        case "tab":
          return "\t";
        case "newline":
          return "\n";
        case "amp":
          return "&";
        default:
          return _match;
      }
    },
  );
}

function stripUnsafeUriChars(text: string): string {
  return Array.from(text)
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code > 0x20 && (code < 0x7f || code > 0x9f);
    })
    .join("");
}

function isSafeUri(
  uri: string | null | undefined,
  allowedProtocols: ReadonlySet<string>,
): boolean {
  if (!uri) return false;

  const normalized = stripUnsafeUriChars(decodeHtmlEntities(uri.trim()))
    .toLowerCase();

  if (!normalized) return false;

  if (
    normalized.startsWith("#") ||
    normalized.startsWith("/") ||
    normalized.startsWith("./") ||
    normalized.startsWith("../") ||
    normalized.startsWith("?") ||
    normalized.startsWith("//")
  ) {
    return true;
  }

  const schemeMatch = normalized.match(/^([a-z][a-z0-9+.-]*:)/);
  if (!schemeMatch) {
    return true;
  }

  return allowedProtocols.has(schemeMatch[1]);
}

const renderer = new marked.Renderer();
const originalLink = renderer.link.bind(renderer);
const originalImage = renderer.image.bind(renderer);
/** More than 0 while the text of a link is rendered. */
let linkDepth = 0;
/** Where the text comes from, unless that is the server's machine. */
let otherMachine: string | undefined;

renderer.html = function ({ text }: Tokens.HTML | Tokens.Tag) {
  return escapeHtml(text);
};

renderer.link = function (token: Tokens.Link) {
  if (!isSafeUri(token.href, SAFE_LINK_PROTOCOLS)) {
    return this.parser.parseInline(token.tokens);
  }

  linkDepth++;
  const html = originalLink(token);
  linkDepth--;
  // Inject target="_blank" and security attrs into every <a> tag
  return html.replace(/^<a /, '<a target="_blank" rel="noopener noreferrer" ');
};

/** The path of the file that an address with `FILE_PREVIEW` stands for. */
function previewedPath(href: string): string {
  const query = new URLSearchParams(href.slice(href.indexOf("?")));
  return pathFromUri(query.get("uri")!);
}

renderer.image = function (token: Tokens.Image) {
  const { href, raw, text } = token;
  if (href.startsWith(FILE_PREVIEW)) {
    if (!otherMachine) return originalImage(token);
    // The server may have a different file with the same path.
    const place = `${previewedPath(href)} on ${otherMachine}`;
    return escapeHtml(text ? `${text} (${place})` : place);
  }

  // Loading a picture tells its server the address, and an agent that was
  // tricked can put anything into it. So the reader has to open it.
  const isRemote = /^(https?:)?\/\//i.test(href);
  if (!isRemote || linkDepth > 0) return escapeHtml(text);
  const label: Tokens.Text = { type: "text", raw, text: text || href };
  return renderer.link({ ...token, type: "link", tokens: [label] });
};

marked.setOptions({ gfm: true, breaks: true, renderer });

// ── Caching Markdown Rendering ──

const markdownCache = new Map<string, string>();

/** Convert file:// URIs in markdown to proxy URLs */
export function rewriteFileUris(text: string): string {
  return text.replace(
    /!\[([^\]]*)\]\((file:\/\/[^)]+)\)/g,
    (_match, alt, uri) => `![${alt}](${FILE_PREVIEW}${encodeURIComponent(uri)})`,
  );
}

/**
 * @param machine Name of the machine that the text comes from, unless it is
 *   the server's. Its images are only named, because Porta cannot load them.
 */
export function renderMarkdown(text: string, machine?: string): string {
  const key = JSON.stringify([text, machine]);
  if (markdownCache.has(key)) {
    return markdownCache.get(key)!;
  }

  const rewritten = rewriteFileUris(text);
  otherMachine = machine;
  const html = marked.parse(rewritten, { async: false }) as string;

  // Cap the cache to prevent unbounded growth
  if (markdownCache.size > 500) {
    const firstKey = markdownCache.keys().next().value!;
    markdownCache.delete(firstKey);
  }

  markdownCache.set(key, html);
  return html;
}
