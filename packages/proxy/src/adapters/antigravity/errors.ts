/** Puts failures of the Language Server into words for the reader of a thread. */

import { RPCError } from "../../rpc.js";
import { AdapterError } from "../types.js";
import { InvalidApprovalError } from "./approvals.js";

export const NOT_RUNNING =
  "Antigravity is not running on this machine. Start it, then try again.";
const NO_ANSWER =
  "Antigravity does not answer. Check that it is still running, then try again.";
const RESTARTED = "Antigravity was just restarted. Try again.";
const CLOSED =
  "The Antigravity app that has this conversation is not running on this machine. Start it, then try again.";
const GONE =
  "Antigravity does not have this conversation any more. Start a new one.";
const LOST =
  "Porta lost the connection to Antigravity while it was working. Check what it did before you try again.";

/** The request can have arrived all the same. */
export const isUnreachable = (err: unknown): boolean =>
  err instanceof RPCError && err.code === "unavailable";

export const noAnswer = () => new AdapterError("agent_unavailable", NO_ANSWER);
export const stillWorking = () =>
  new AdapterError(
    "session_busy",
    "Antigravity is still working in this conversation, or waits for you there. Try again when it is done.",
  );
export const appClosed = () => new AdapterError("agent_unavailable", CLOSED);
export const sessionGone = () => new AdapterError("session_not_found", GONE);
/** For a turn that had begun, because nobody can tell how it went on. */
export const connectionLost = () => new AdapterError("connection_lost", LOST);

export function explain(err: unknown): unknown {
  if (err instanceof InvalidApprovalError) {
    return new AdapterError("agent_error", err.message);
  }
  if (!(err instanceof RPCError)) return err;
  switch (err.code) {
    case "unavailable":
      return noAnswer();
    case "unauthenticated":
      return new AdapterError("agent_unavailable", RESTARTED);
    case "not_found":
      return sessionGone();
    default:
      return new AdapterError(
        "agent_error",
        `Antigravity reported an error: ${err.message}`,
      );
  }
}
