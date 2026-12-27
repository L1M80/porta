import type { ReactNode } from "react";
import { IconChevron } from "../Icons";

export interface SelectOption {
  value: string;
  label: string;
  /** Shown while the list is closed, where `label` says more than that. */
  short?: string;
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
  /** Smaller, for a row of controls. */
  compact?: boolean;
  disabled?: boolean;
  /** Says more than the label, for example why nothing can be chosen. */
  title?: string;
}

/**
 * A list to choose from. It looks the same everywhere. The browser's own list
 * lies over it without being seen, so it opens as people know it from their
 * device.
 */
export function Select({
  label,
  options,
  value,
  onChange,
  placeholder = "",
  icon,
  compact = false,
  disabled = false,
  title = label,
}: Props) {
  const chosen = options.find((option) => option.value === value);
  const groups = new Set(options.map(({ group }) => group));
  const listed = (group?: string) =>
    options
      .filter((option) => option.group === group)
      .map((option) => (
        <option
          key={option.value}
          value={option.value}
          disabled={option.disabled}
          title={option.title}
        >
          {option.label}
        </option>
      ));

  return (
    <span className={`select ${compact ? "compact" : ""}`}>
      {icon}
      <span className="select-text one-line" aria-hidden="true">
        {chosen ? (chosen.short ?? chosen.label) : placeholder}
      </span>
      <IconChevron size={12} className="select-chevron" />
      <select
        aria-label={label}
        title={title}
        value={chosen ? value : ""}
        disabled={disabled}
        onChange={({ target }) => onChange(target.value)}
      >
        {/* A browser would show the first option in place of none. */}
        {!chosen && <option value="">{placeholder}</option>}
        {[...groups].map((group) =>
          group === undefined ? (
            listed()
          ) : (
            <optgroup key={group} label={group}>
              {listed(group)}
            </optgroup>
          ),
        )}
      </select>
    </span>
  );
}
