/** A lost connection: the same words and the same patience everywhere. */

import { describeError } from "./describeError";

const PAUSES_MS = [1_000, 2_000, 5_000, 10_000];

/** How long to wait when so many tries have failed before this one. */
export const retryPause = (failed: number): number =>
  PAUSES_MS[Math.min(failed, PAUSES_MS.length - 1)];

/** What a chat says until a try works. */
export const describeRetry = (err: unknown): string =>
  // Not every reason that comes from the server is a whole sentence.
  `${describeError(err).replace(/[^.!?…]$/, "$&.")} Trying again…`;
