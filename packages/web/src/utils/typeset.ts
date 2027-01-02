import katex from "katex";
import "katex/dist/katex.min.css";

/** Typeset only the text isolated by the Markdown tokenizer. */
export function typeset(element: HTMLElement) {
  const source = element.textContent;
  const displayMode = element.dataset.math === "display";
  const width = !displayMode && source.startsWith("$") ? 1 : 2;
  try {
    katex.render(source.slice(width, -width).trim(), element, {
      displayMode,
      trust: false,
      strict: "ignore",
      maxSize: 10,
    });
  } catch {
    element.textContent = source;
  }
}
