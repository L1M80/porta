import type { Participant } from "../../contract";

/** The name of a participant, with the color of its agent. */
export function AuthorLabel({ participant }: { participant: Participant }) {
  return (
    <span className="thread-author" data-agent={participant.agent?.adapterId}>
      <span className="thread-author-dot" aria-hidden="true" />
      {participant.name}
    </span>
  );
}
