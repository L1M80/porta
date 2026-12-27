import type { ComponentProps, ReactNode } from "react";

interface Props extends Omit<ComponentProps<"button">, "children"> {
  icon: ReactNode;
  /** The name of the button. The pointer shows it, unless `title` says more. */
  label: string;
}

/** A button without words. */
export function IconButton({
  icon,
  label,
  title = label,
  className = "",
  ...rest
}: Props) {
  return (
    <button
      type="button"
      className={`icon-btn ${className}`}
      aria-label={label}
      title={title}
      {...rest}
    >
      {icon}
    </button>
  );
}
