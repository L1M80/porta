/** Works out which agents the next message is for. */

import { findMentions } from "../../../proxy/src/hub/addressing.js";
import type { Message, Participant } from "../contract";

/** The agents that a text mentions, in the order they joined. */
export function mentionedIn(text: string, agents: Participant[]): string[] {
  const mentioned = new Set(findMentions(text, agents));
  return agents.filter((agent) => mentioned.has(agent)).map(({ id }) => id);
}

interface Occasion {
  /** The message being answered. */
  repliedTo?: Message;
  /** An agent that was just invited. The human wants something from it. */
  invited?: string;
}

/**
 * The agents to ask unless the human chooses otherwise: whoever is mentioned,
 * else the author of the message being answered, else an agent that is new,
 * else whoever was asked last.
 */
export function suggestRecipients(
  text: string,
  agents: Participant[],
  messages: Message[],
  { repliedTo, invited }: Occasion = {},
): string[] {
  const mentioned = mentionedIn(text, agents);
  if (mentioned.length > 0) return mentioned;
  if (agents.some(({ id }) => id === repliedTo?.authorId)) {
    return [repliedTo!.authorId];
  }
  if (invited) return [invited];

  const active = new Set(agents.map(({ id }) => id));
  for (const { authorId, native, to } of [...messages].reverse()) {
    if (active.has(authorId) || native) continue;
    const asked = to.filter((id) => active.has(id));
    if (asked.length > 0) return asked;
  }
  return agents.slice(0, 1).map(({ id }) => id);
}
