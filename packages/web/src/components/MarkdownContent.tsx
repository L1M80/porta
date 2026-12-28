import { memo, type ReactNode } from "react";
import { renderMarkdown } from "../utils/markdown";
import { CopyButton } from "./ui/CopyButton";

interface Props {
  /** Markdown. */
  text: string;
  /** Name of the machine it comes from, unless it is the one of the server. */
  machine?: string;
}

/**
 * Formatted text, with a button on every block of code. It renders only when
 * the text changes, or it would lose what the reader has selected in it.
 */
export const MarkdownContent = memo(function MarkdownContent({
  text,
  machine,
}: Props) {
  const all = newTemplate();
  all.innerHTML = renderMarkdown(text, machine);
  return <div>{partsOf(all.content)}</div>;
});

/** While an agent writes, everything above the last part stays as it is. */
const Html = memo(function Html({ html }: { html: string }) {
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
});

interface CodeProps {
  html: string;
  text: string;
}

const CodeBlock = memo(function CodeBlock({ html, text }: CodeProps) {
  return (
    <div style={{ position: "relative" }}>
      <pre dangerouslySetInnerHTML={{ __html: html }} />
      <CopyButton className="code-copy-btn" text={text} label="Copy code" />
    </div>
  );
});

/** Holds HTML. An element of the page would load the pictures in it. */
const newTemplate = () => document.createElement("template");

const hasCode = (node: Node): node is Element =>
  node instanceof Element &&
  (node.localName === "pre" || node.querySelector("pre") !== null);

/** Splits a text at its blocks of code. The HTML in between stays whole. */
function partsOf(parent: ParentNode): ReactNode[] {
  const parts: ReactNode[] = [];
  let between = newTemplate();
  const endHtml = () => {
    const html = between.innerHTML.trim();
    if (html) parts.push(<Html key={parts.length} html={html} />);
    between = newTemplate();
  };

  for (const node of parent.childNodes) {
    if (hasCode(node)) {
      endHtml();
      parts.push(blockOf(node, parts.length));
    } else {
      between.content.append(node.cloneNode(true));
    }
  }
  endHtml();
  return parts;
}

/** A block of code, or a quote or a list with one in it. */
function blockOf(element: Element, key: number): ReactNode {
  if (element.localName === "pre") {
    const { innerHTML, textContent } = element;
    // With a line break at its end, a terminal would run it at once.
    const text = textContent.replace(/\n$/, "");
    return <CodeBlock key={key} html={innerHTML} text={text} />;
  }
  if (element.localName === "blockquote") {
    return <blockquote key={key}>{partsOf(element)}</blockquote>;
  }
  const entries = [...element.children].map((entry, index) => (
    <li key={index}>{partsOf(entry)}</li>
  ));
  return element instanceof HTMLOListElement ? (
    <ol key={key} start={element.start}>
      {entries}
    </ol>
  ) : (
    <ul key={key}>{entries}</ul>
  );
}
