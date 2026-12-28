import type { SessionsResponse } from "../contract";

/** What a list of sessions leaves out, one sentence for each reason. */
export function notSearched(
  { problems, truncated }: Pick<SessionsResponse, "problems" | "truncated">,
  /** What to say when there are older sessions that it does not have. */
  aboutOlder: string,
): string[] {
  // A machine that is not connected is a problem for each of its agents.
  const reasons = new Set(problems.map(({ message }) => message));
  return truncated ? [...reasons, aboutOlder] : [...reasons];
}
