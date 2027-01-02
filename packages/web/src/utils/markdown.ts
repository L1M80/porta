import {
  Marked,
  type TokenizerAndRendererExtension,
  type Tokens,
} from "marked";
import { pathFromUri } from "../transforms/projectFolders";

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

/**
 * Agents also link to files by their paths, and Porta has no page for those.
 * Neither do its messages have places that a link can lead to.
 */
function leadsSomewhere(address: string): boolean {
  return /^((https?:)?\/\/|mailto:)/i.test(address);
}

const marked = new Marked();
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
  if (!leadsSomewhere(token.href)) return this.parser.parseInline(token.tokens);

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

/** Read TeX before Markdown processes escapes, emphasis or line breaks.
 * Let Marked handle code spans, fenced blocks and link destinations itself. */
function math(level: "inline" | "block"): TokenizerAndRendererExtension {
  const block = level === "block";
  const name = block ? "blockMath" : "inlineMath";
  const opening = block ? /^ {0,3}(\$\$|\\\[)/ : /^(\$\$?|\\\(|\\\[)/;
  return {
    name,
    level,
    start(src) {
      if (!block) return src.search(/\$|\\\(|\\\[/);
      const line = src.search(/\n {0,3}(?:\$\$|\\\[)/);
      if (line >= 0) return line + 1;
    },
    tokenizer(src) {
      // Marked also parses link labels as plain text for image alt attributes.
      if (this.lexer.state.inLink) return;
      const match = opening.exec(src);
      if (!match) return;
      const open = match[1];
      const close = open === "\\(" ? "\\)" : open === "\\[" ? "\\]" : open;
      const display = open === "$$" || open === "\\[";
      const from = match[0].length;
      if (open === "$" && /\s/.test(src[from])) return;
      for (let i = from; i < src.length; i++) {
        if (src[i] === "`" || (!display && src[i] === "\n")) break;
        if (open === "$" && src.startsWith("](", i)) break;
        if (src.startsWith(close, i)) {
          const end = i + close.length;
          // A block must occupy whole lines. Short displays can also
          // occur inside prose, where the inline tokenizer takes them.
          if (block && !/^[ \t]*(?:\n|$)/.test(src.slice(end))) return;
          if (!src.slice(from, i).trim()) break;
          // Don't pair prices ($5–$10) or variables ($HOME/$USER).
          if (
            open === "$" &&
            (/\s/.test(src[i - 1]) || /\w/.test(src[end] ?? ""))
          )
            return;
          return { type: name, raw: src.slice(0, end), display };
        }
        if (src.startsWith(open, i)) break;
        if (src[i] === "\\") i++;
      }
      // During streaming, keep the opener intact. In particular, a
      // partial $$…$ is not a complete inline expression.
      if (!block && open.length === 2)
        return { type: "text", raw: open, text: open };
    },
    renderer({ raw, display }) {
      return `<span data-math="${display ? "display" : "inline"}">${escapeHtml(raw.trim())}</span>`;
    },
  };
}

marked.setOptions({ gfm: true, breaks: true, renderer });
marked.use({ extensions: [math("block"), math("inline")] });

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
