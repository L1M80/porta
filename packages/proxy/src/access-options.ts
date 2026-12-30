/** Shared by the hub and the browser, including while only one has updated. */
import type {
  AccessLevel,
  AccessOption,
  Participant,
  ParticipantAgent,
  Run,
} from "./contract/index.js";

export const driverOf = (participants: Participant[]) =>
  participants.find((p) => !p.leftAt && p.agent?.driver);

export const roleOf = (
  participantId: string,
  driver?: Participant,
): Run["role"] =>
  driver && (driver.id === participantId ? "driver" : "reviewer");

/** Older machines only advertised whether these two choices were available. */
export function accessOptions(
  levels: AccessOption[] | boolean,
): AccessOption[] {
  if (Array.isArray(levels)) return levels;
  if (levels !== true) return [];
  return [
    {
      level: "ask",
      name: "Ask first",
      description: "Before it changes anything",
    },
    {
      level: "edit",
      name: "Edit files",
      description: "In the project, without asking",
    },
  ];
}

/** An agent cannot opt the human in to automatic approvals or Full access. */
export function usualAccess(levels: AccessOption[]): AccessLevel {
  return (
    levels.find(({ level }) => level !== "full" && level !== "auto")?.level ??
    "ask"
  );
}

/**
 * Automatic review carries over for every role, but not for bids. Full access
 * on automatic turns needs a second, explicit choice and is never for Reviewers.
 * A reconnected machine may no longer offer the chosen level.
 */
export function turnAccess(
  { access: chosen, fullAccessInDiscussion }: ParticipantAgent,
  levels: AccessOption[] | undefined,
  {
    role,
    bid,
    direct,
  }: { role?: Run["role"]; bid?: boolean; direct?: boolean },
): AccessLevel {
  if (bid) return "ask";
  if (role !== "reviewer") {
    if (direct) return chosen;
    if (
      chosen === "full" &&
      fullAccessInDiscussion &&
      levels?.some(({ level }) => level === "full")
    )
      return "full";
  }
  return chosen === "auto" && levels?.some(({ level }) => level === "auto")
    ? "auto"
    : "ask";
}
