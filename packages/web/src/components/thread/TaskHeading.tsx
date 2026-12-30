import type { ReactNode } from "react";

/** The button that led here is gone, and has taken the focus along. */
const takeFocus = (heading: HTMLElement | null) => {
  if (document.activeElement === document.body) heading?.focus();
};

/** Names what stands in the panel in place of the board. */
export const TaskHeading = ({ children }: { children: ReactNode }) => (
  <h3 ref={takeFocus} className="task-heading" tabIndex={-1}>
    {children}
  </h3>
);
