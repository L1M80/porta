import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEventHandler,
  type KeyboardEvent,
} from "react";
import { mentionBefore } from "../../../proxy/src/hub/addressing.js";
import type { Draft } from "../hooks/useDraft";
import { isMobile } from "../hooks/useViewport";
import type { MentionTarget } from "../transforms/recipients";
import { watchList } from "../utils/placeList";
import { AgentDot } from "./ui/AgentName";

const MAX_HEIGHT = 200;

/** A new thread replaces its starting page while the human is still typing. */
let wasWriting = false;

interface Props extends Pick<Draft, "input" | "text" | "setText"> {
  mentionable?: MentionTarget[];
  placeholder: string;
  onSend?: () => void;
  onPaste: ClipboardEventHandler;
  disabled: boolean;
  readOnly: boolean;
}

/** The caret stays in the draft, even while choosing a mention on a phone. */
export function MessageField({
  input: draftInput,
  text,
  setText,
  mentionable = [],
  onSend,
  ...props
}: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(draftInput, () => input.current!);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const [cursor, setCursor] = useState<{ at: number; editing: boolean }>();
  const caret = cursor?.at;
  const [index, setIndex] = useState(0);
  const query =
    caret !== undefined && !props.readOnly && !props.disabled
      ? mentionBefore(text.slice(0, caret))
      : undefined;
  const options =
    query === undefined
      ? []
      : mentionable.filter(
          ({ name, handle }) =>
            handle.toLowerCase().startsWith(query) ||
            name.toLowerCase().startsWith(query),
        );
  const open = options.length > 0;
  const active = index < options.length ? index : 0;

  useLayoutEffect(() => {
    const element = input.current!;
    if (wasWriting) element.focus();
    return () => {
      wasWriting = document.activeElement === element;
      queueMicrotask(() => (wasWriting = false));
    };
  }, []);

  useLayoutEffect(() => {
    const element = input.current!;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
  }, [text]);

  useLayoutEffect(() => {
    const menu = list.current;
    if (!menu) return;
    const stop = watchList(menu, menu.parentElement!);
    // Other pickers deliberately keep focus in the message field too.
    const outside = ({ target }: PointerEvent) => {
      if (target !== input.current && !menu.contains(target as Node))
        setCursor(undefined);
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      stop();
    };
  }, [options.length, text]);

  useLayoutEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, options.length]);

  const suggest = (field: HTMLTextAreaElement, editing = false) => {
    const { selectionStart, selectionEnd } = field;
    setCursor(
      mentionable.length &&
        !composing.current &&
        selectionStart === selectionEnd
        ? { at: selectionStart, editing }
        : undefined,
    );
    setIndex(0);
  };

  const choose = ({ handle }: MentionTarget) => {
    if (caret === undefined || query === undefined) return;
    const field = input.current!;
    // In an existing handle replace the rest as well, but never eat a word
    // just because the human inserted @ before it.
    let end = caret;
    if (cursor?.editing) {
      const rest = text.slice(caret).match(/^[\w-]+/)?.[0];
      if (
        rest &&
        mentionable.some((p) =>
          p.handle.toLowerCase().startsWith(query + rest.toLowerCase()),
        )
      )
        end += rest.length;
    }
    const after = text.slice(end);
    // Step over a space already there, and keep punctuation adjacent.
    const space = !after || /^[ @\p{L}\p{N}_-]/u.test(after) ? " " : "";
    if (after.startsWith(" ")) end++;
    field.setRangeText(
      `@${handle}${space}`,
      caret - query.length - 1,
      end,
      "end",
    );
    setCursor(undefined);
    setText(field.value);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { key, nativeEvent } = event;
    // Safari ends the composition before reporting the confirming key.
    if (
      composing.current ||
      nativeEvent.isComposing ||
      nativeEvent.keyCode === 229
    )
      return;
    if (event.shiftKey) return;
    if (open && (key === "ArrowDown" || key === "ArrowUp")) {
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      const step = key === "ArrowDown" ? 1 : -1;
      setIndex((active + step + options.length) % options.length);
    } else if (open && key === "Escape") {
      event.preventDefault();
      setCursor(undefined);
    } else if ((open && key === "Tab") || (key === "Enter" && !isMobile())) {
      event.preventDefault();
      if (open) choose(options[active]);
      else if (!event.repeat) onSend?.();
    }
  };

  return (
    <>
      <div className="chat-input-top">
        <textarea
          {...props}
          ref={input}
          className="chat-input"
          aria-label="Message"
          aria-autocomplete={mentionable.length ? "list" : undefined}
          aria-controls={open ? id : undefined}
          aria-activedescendant={open ? `${id}-${active}` : undefined}
          rows={1}
          value={text}
          onKeyDown={onKeyDown}
          onChange={({ currentTarget }) => {
            setText(currentTarget.value);
            suggest(currentTarget);
          }}
          onCompositionStart={() => {
            composing.current = true;
            setCursor(undefined);
          }}
          onCompositionEnd={({ currentTarget }) => {
            composing.current = false;
            suggest(currentTarget);
          }}
          onClick={({ currentTarget }) => suggest(currentTarget, true)}
          onSelect={({ currentTarget }) => {
            if (
              currentTarget.selectionStart !== caret ||
              currentTarget.selectionEnd !== caret
            )
              setCursor(undefined);
          }}
          onBlur={() => setCursor(undefined)}
        />
      </div>
      {open && (
        <div
          id={id}
          ref={list}
          role="listbox"
          aria-label="Mention"
          className="model-selector-dropdown mention-list"
          onMouseDown={(event) => event.preventDefault()}
        >
          {options.map((option, i) => (
            <button
              key={option.handle}
              id={`${id}-${i}`}
              role="option"
              type="button"
              tabIndex={-1}
              aria-selected={i === active}
              className={`model-option ${i === active ? "active" : ""}`}
              onClick={() => choose(option)}
            >
              <AgentDot adapterId={option.agent?.adapterId} />
              <span className="model-option-label">@{option.handle}</span>
              <span className="model-option-meta one-line">{option.name}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
