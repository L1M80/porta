import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { findPlace } from "../../utils/findPlace";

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
  /** Says more than the label, for example why nothing can be chosen. */
  title?: string;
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
  title = label,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  /** Where the list stands, as long as it is open. */
  const [place, setPlace] = useState<CSSProperties>();
  const isOpen = !!place;
  const chosen = options.find((option) => option.value === value);
  const groups = [...new Set(options.map(({ group }) => group))];

  useLayoutEffect(() => {
    if (!isOpen) return;
    const [button, list] = root.current!.children as Iterable<HTMLElement>;
    const close = () => setPlace(undefined);
    const enabled = () => [
      ...list.querySelectorAll<HTMLElement>("[role=option]:enabled"),
    ];
    const first =
      list.querySelector<HTMLElement>("[aria-selected=true]") ?? enabled()[0];
    // Only a keyboard brings the focus here.
    const isWithKeyboard = document.activeElement === button;
    if (isWithKeyboard) first?.focus();
    else if (first) list.scrollTop = first.offsetTop - list.clientHeight / 2;

    const onPointerDown = (event: PointerEvent) => {
      if (root.current!.contains(event.target as Node)) return;
      close();
      // Beside a window, the same click would close that as well.
      if (event.target instanceof HTMLDialogElement) event.preventDefault();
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
          className="select-option"
          tabIndex={-1}
          aria-selected={option === chosen}
          disabled={option.disabled}
          title={option.title}
          onClick={() => {
            setPlace(undefined);
            onChange(option.value);
          }}
        >
          <span className="select-name">{option.label}</span>
          {option.note && <span className="select-note">{option.note}</span>}
        </button>
      ));

  return (
    <div
      ref={root}
      className="select"
      // Whoever writes something keeps the focus there, and a phone its keyboard.
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        role="combobox"
        className="select-btn"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        title={title}
        disabled={disabled}
        onClick={({ currentTarget }) =>
          setPlace(isOpen ? undefined : findPlace(currentTarget))
        }
      >
        {icon}
        <span className="select-text one-line">
          {chosen?.label ?? placeholder}
        </span>
        <span className="select-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {isOpen && (
        <div
          role="listbox"
          className="select-list"
          aria-label={label}
          style={place}
        >
          {groups.map((group) =>
            group === undefined ? (
              listed()
            ) : (
              <div key={group} role="group" aria-label={group}>
                <div className="select-group">{group}</div>
                {listed(group)}
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}
