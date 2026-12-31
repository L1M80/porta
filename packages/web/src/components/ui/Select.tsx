import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { placeList } from "../../utils/placeList";

export interface SelectOption {
  value: string;
  label: string;
  /** Says more, at the end of the line. */
  note?: ReactNode;
  disabled?: boolean;
  title?: string;
  /** Options of the same group stand together under this name. */
  group?: string;
}

interface Props {
  /** What is chosen here. */
  label: string;
  options: SelectOption[];
  /** Nothing is chosen while no option has this value. */
  value: string;
  onChange: (value: string) => void;
  /** Shown while nothing is chosen. */
  placeholder?: string;
  icon?: ReactNode;
  disabled?: boolean;
  /** What the pointer shows, for example why nothing can be chosen. */
  title?: string;
  /** Present when the options could not be loaded. Loads them again. */
  onRetry?: () => void;
}

/**
 * A small button with a list to choose from, the same everywhere. The list
 * opens at once, right at the button. A phone takes its time for the browser's
 * own list, and takes the keyboard away before that.
 */
export function Select({
  label,
  options,
  value,
  onChange,
  placeholder = "",
  icon,
  disabled = false,
  title = `Select ${label.toLowerCase()}`,
  onRetry,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);
  const chosen = options.find((option) => option.value === value);
  const groups = [...new Set(options.map(({ group }) => group))];

  // Options and the keyboard's final position can arrive after opening.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const [button, list] = root.current!.children as Iterable<HTMLElement>;
    const place = () => placeList(list, button);
    const viewport = window.visualViewport;
    place();
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [isOpen, options.length]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const [button, list] = root.current!.children as Iterable<HTMLElement>;
    const close = () => setOpen(false);
    const enabled = () => [
      ...list.querySelectorAll<HTMLElement>("[role=option]:enabled"),
    ];
    const first =
      list.querySelector<HTMLElement>("[aria-selected=true]") ?? enabled()[0];
    // Only a keyboard brings the focus here.
    const isWithKeyboard = document.activeElement === button;
    if (isWithKeyboard) first?.focus();
    else if (first) list.scrollTop = first.offsetTop - list.clientHeight / 2;

    const onPointerDown = ({ target }: PointerEvent) => {
      if (!root.current!.contains(target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const all = enabled();
      const at = all.indexOf(document.activeElement as HTMLElement);
      if (event.key === "Tab") return close();
      if (event.key === "Escape") close();
      else if (event.key === "ArrowDown")
        all.at((at + 1) % all.length)?.focus();
      else if (event.key === "ArrowUp") all.at(Math.max(at, 0) - 1)?.focus();
      else return;
      event.preventDefault();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      if (isWithKeyboard) button.focus();
    };
  }, [isOpen]);

  const listed = (group?: string) =>
    options
      .filter((option) => option.group === group)
      .map((option) => (
        <button
          key={option.value}
          type="button"
          role="option"
          className={`model-option ${option === chosen ? "active" : ""}`}
          tabIndex={-1}
          aria-selected={option === chosen}
          disabled={option.disabled}
          title={option.title}
          onClick={() => {
            setOpen(false);
            onChange(option.value);
          }}
        >
          <span className="model-option-label">{option.label}</span>
          {option.note && (
            <span className="model-option-meta">{option.note}</span>
          )}
        </button>
      ));

  return (
    <div
      ref={root}
      className="model-selector"
      // Whoever writes something keeps the focus there, and a phone its keyboard.
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        role="combobox"
        className="model-selector-btn"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        title={title}
        disabled={disabled}
        onClick={() => {
          if (!isOpen) onRetry?.();
          setOpen(!isOpen);
        }}
      >
        <span className="model-selector-label">
          {icon} {chosen?.label ?? placeholder}
        </span>
        <span className="model-selector-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {isOpen && (
        <div
          role="listbox"
          className="model-selector-dropdown"
          aria-label={label}
        >
          {onRetry && (
            <button
              type="button"
              className="model-option retry"
              onClick={onRetry}
            >
              ⟳ Retry loading models
            </button>
          )}
          {groups.map((group) =>
            group === undefined ? (
              listed()
            ) : (
              <div key={group} role="group" aria-label={group}>
                <div className="model-group">{group}</div>
                {listed(group)}
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
