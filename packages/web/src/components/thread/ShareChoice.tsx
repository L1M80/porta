import type { Message, Participant, ShareSelection } from "../../contract";
import { messagePreview } from "../../utils/messagePreview";

interface Props {
  value: ShareSelection;
  onChange: (value: ShareSelection) => void;
  /** Loaded messages, oldest first. */
  messages: Message[];
  participants: Participant[];
  hasMore: boolean;
  onLoadOlder: () => void;
}

/** Chooses which earlier messages a new participant gets to read. */
export function ShareChoice({
  value,
  onChange,
  messages,
  participants,
  hasMore,
  onLoadOlder,
}: Props) {
  const selected = value.mode === "selected" ? value.messageIds : [];
  const nameOf = (id: string) =>
    participants.find((person) => person.id === id)?.name;
  const toggle = (id: string) =>
    onChange({
      mode: "selected",
      messageIds: selected.includes(id)
        ? selected.filter((other) => other !== id)
        : [...selected, id],
    });
  const option = (choice: ShareSelection, label: string) => (
    <label className="choice">
      <input
        type="radio"
        name="share"
        checked={value.mode === choice.mode}
        onChange={() => onChange(choice)}
      />
      {label}
    </label>
  );

  return (
    <fieldset className="field">
      <legend>Earlier messages to share</legend>
      {option({ mode: "none" }, "None")}
      {option({ mode: "all" }, "All")}
      {option(
        { mode: "selected", messageIds: selected },
        selected.length > 0 ? `Selected (${selected.length})` : "Selected",
      )}
      {value.mode === "selected" && (
        <div className="share-list">
          {hasMore && (
            <button type="button" className="thread-btn" onClick={onLoadOlder}>
              Show older messages
            </button>
          )}
          {messages.map((message) => (
            <label key={message.id} className="share-item">
              <input
                type="checkbox"
                checked={selected.includes(message.id)}
                onChange={() => toggle(message.id)}
              />
              <span className="share-item-text">
                <strong>{nameOf(message.authorId)}</strong>{" "}
                {messagePreview(message)}
              </span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
