import type { Message, Participant, ShareSelection } from "../../contract";
import { messagePreview } from "../../utils/messagePreview";
import { Choice, Field } from "../ui/Field";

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
    <Choice
      type="radio"
      name="share"
      checked={value.mode === choice.mode}
      onChange={() => onChange(choice)}
    >
      {label}
    </Choice>
  );

  return (
    <Field label="Earlier messages to share">
      {option({ mode: "thread" }, "This thread only")}
      {option({ mode: "none" }, "None")}
      {option({ mode: "all" }, "All, including private messages")}
      {option(
        { mode: "selected", messageIds: selected },
        selected.length > 0 ? `Selected (${selected.length})` : "Selected",
      )}
      {value.mode === "selected" && (
        <div className="share-list">
          {hasMore && (
            <button
              type="button"
              className="main-header-btn"
              onClick={onLoadOlder}
            >
              Show older messages
            </button>
          )}
          {messages.map((message) => (
            <Choice
              key={message.id}
              type="checkbox"
              checked={selected.includes(message.id)}
              onChange={() => toggle(message.id)}
            >
              <div className="one-line">
                <strong>{nameOf(message.authorId)}</strong>{" "}
                {messagePreview(message)}
              </div>
            </Choice>
          ))}
        </div>
      )}
    </Field>
  );
}
