/** Bodies of the REST endpoints for transcripts. */

import type { ApprovalResponse } from "./approvals.js";
import type { TranscriptItem } from "./items.js";

/** GET /api/conversations/:id/items */
export interface TranscriptPage {
  contractVersion: number;
  offset: number;
  items: TranscriptItem[];
  /** Length of the whole transcript, when the request asked for its tail. */
  total?: number;
}

/**
 * What the server sends over `/api/conversations/:id/ws?contract=1`.
 *
 * The client says with `{ type: "sync", fromOffset }` where its items end. From
 * then on, it gets the items that change. They replace everything from their
 * offset on.
 */
export type TranscriptFrame =
  | { type: "ready"; contractVersion: number; stepCount: number }
  | { type: "status"; running: boolean }
  | { type: "items"; offset: number; items: TranscriptItem[] };

/** POST /api/conversations/:id/approvals */
export interface RespondToConversationApproval {
  approvalId: string;
  response: ApprovalResponse;
}
