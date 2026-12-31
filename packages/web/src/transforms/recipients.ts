/** Works out which agents the next message is for. */

import {
  findMentions,
  participantName,
} from "../../../proxy/src/hub/addressing.js";
import { driverOf } from "../../../proxy/src/access-options.js";
import { HUMAN_ID } from "../../../proxy/src/hub/thread-state.js";
import type {
  AgentInfo,
  Message,
  Participant,
  PostMessageRequest,
} from "../contract";

export type GroupMode = "everyone" | "parallel" | "volunteers";
export type GroupDelivery = Pick<PostMessageRequest, "parallel" | "volunteers">;

export const groupOptions: { value: GroupMode; label: string; note: string }[] =
  [
    {
      value: "volunteers",
      label: "Volunteers",
      note: "All willing, one at a time",
    },
    { value: "everyone", label: "Everyone", note: "Highest confidence first" },
    {
      value: "parallel",
      label: "Everyone (parallel)",
      note: "Independent answers",
    },
  ];

export const groupModeOf = ({
  parallel,
  volunteers,
}: GroupDelivery): GroupMode =>
  volunteers ? "volunteers" : parallel ? "parallel" : "everyone";

export const deliveryFor = (mode: string): GroupDelivery => ({
  parallel: mode === "parallel" || undefined,
  volunteers: mode === "volunteers" || undefined,
});

export interface MentionTarget {
  name: string;
  handle: string;
  agent?: Pick<AgentInfo, "adapterId">;
}

/** Before a thread exists, handles depend on the order of the invitations. */
export function invitedAgents(
  agents: (AgentInfo | undefined)[],
): MentionTarget[] {
  const targets: MentionTarget[] = [];
  for (const agent of agents) {
    // Do not guess which of two sessions gets a suffix while loading.
    if (!agent) return [];
    targets.push({ ...participantName(agent, targets), agent });
  }
  return targets;
}

/** The agents that a text mentions, in the order they joined. */
export function mentionedIn(text: string, agents: Participant[]): string[] {
  const mentioned = new Set(findMentions(text, agents));
  return agents.filter((agent) => mentioned.has(agent)).map(({ id }) => id);
}

interface Occasion {
  /** The message being answered. */
  repliedTo?: Pick<Message, "authorId">;
  /**
   * When the human let agents join in by themselves, if they still do. Whoever
   * has something to say answers then.
   */
  openSince?: string;
}

/**
 * The agents to ask unless the human chooses otherwise: whoever is mentioned,
 * else the author of the message being answered, else an agent that has joined
 * since the human last did something here, else whoever was asked last. Where
 * any agent can answer, it is nobody in particular instead.
 */
export function suggestRecipients(
  text: string,
  agents: Participant[],
  messages: Message[],
  { repliedTo, openSince = "" }: Occasion = {},
): string[] {
  const mentioned = mentionedIn(text, agents);
  if (mentioned.length > 0) return mentioned;
  if (agents.some(({ id }) => id === repliedTo?.authorId)) {
    return [repliedTo!.authorId];
  }
  const driver = driverOf(agents);
  if (driver) return [driver.id];

  const own = messages
    .filter(({ authorId, native }) => authorId === HUMAN_ID && !native)
    .reverse();
  // Without one, the last that the human wrote is older than what is loaded.
  const last = own[0] ?? messages[0];
  // The server clock can move backwards between a post and an invitation.
  // Use the event order when available, including when somebody rejoins.
  const [newest] = agents
    .filter(
      ({ joinedAt, joinedSeq }) =>
        joinedAt > openSince &&
        (!last ||
          (joinedSeq !== undefined
            ? joinedSeq > last.seq
            : joinedAt > last.createdAt)),
    )
    .sort(
      (a, b) =>
        (b.joinedSeq ?? 0) - (a.joinedSeq ?? 0) ||
        b.joinedAt.localeCompare(a.joinedAt),
    );
  if (newest) return [newest.id];
  if (openSince) return [];

  const active = new Set(agents.map(({ id }) => id));
  for (const { to } of own) {
    const asked = to.filter((id) => active.has(id));
    if (asked.length > 0) return asked;
  }
  return agents.slice(0, 1).map(({ id }) => id);
}
