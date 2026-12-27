import { chatOutbox, threadOutbox } from "../api/outboxes";
import { useOutbox } from "../hooks/useOutbox";
import { describeEntry, type SidebarEntry } from "../transforms/sidebarEntries";

interface Props {
  entry: SidebarEntry;
  /** Only where nothing else says it. */
  project?: string;
}

/** The title of an entry, and below it when who did something. */
export function EntryText({ entry, project }: Props) {
  const inThread = useOutbox(threadOutbox, entry.id);
  const inChat = useOutbox(chatOutbox, entry.id);
  // Otherwise only the page of the chat itself says so.
  const isUnsent = [...inThread, ...inChat].some(({ problem }) => problem);
  const isUrgent = isUnsent || entry.status === "waiting";
  return (
    <>
      <span className="entry-title one-line">{entry.title}</span>
      <span className={`entry-line one-line ${isUrgent ? "waiting" : ""}`}>
        {isUnsent && "Not sent · "}
        {describeEntry(entry, project)}
      </span>
    </>
  );
}
