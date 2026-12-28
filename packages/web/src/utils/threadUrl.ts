import type { ParticipantAgent, Thread } from "../contract";
import { isSameAgent, LOCAL_ANTIGRAVITY } from "./agents";

export const threadUrl = ({
  id,
  project,
}: Pick<Thread, "id" | "project">): string =>
  `/${encodeURIComponent(project?.name ?? "unknown")}/${id}`;

/** The page where the human is alone with an agent, if it has one. */
export function ownChatUrl(
  { project }: Pick<Thread, "project">,
  agent: ParticipantAgent,
): string | undefined {
  const id = agent.nativeSessionId;
  return id && isSameAgent(agent, LOCAL_ANTIGRAVITY)
    ? threadUrl({ id, project })
    : undefined;
}
