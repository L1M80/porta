import { HttpError } from "../api/client";

/** What went wrong, for the person using the app. */
export function describeError(err: unknown): string {
  if (err instanceof HttpError) return err.detail;
  // The browser reports a server it cannot reach as a TypeError.
  if (err instanceof TypeError) return "Porta cannot be reached.";
  return err instanceof Error ? err.message : String(err);
}
