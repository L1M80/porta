import type { ReactNode } from "react";

/** Says what went wrong, and lets a screen reader say it at once. */
export const Problem = ({ children }: { children: ReactNode }) => (
  <div className="problem" role="alert">
    {children}
  </div>
);
