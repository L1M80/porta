import type { ReactNode } from "react";
import { threadsApi } from "../../api/threads";
import type { Message, Participant } from "../../contract";
import { messagePreview } from "../../utils/messagePreview";
import { IconEyeOff, IconReply } from "../Icons";
import { Bubble, Turn, TurnHeader } from "../Message";
import { Quote } from "../Quote";
import { CopyButton } from "../ui/CopyButton";
import { IconButton } from "../ui/IconButton";
import { AnswerActions } from "./Results";

interface Props {
  threadId: string;
  message: Message;
  author: Participant;
  /** Name of the machine it comes from, unless it is the one of the server. */
  machine?: string;
  /** The message this one answers, unless it stands right above. */
  answers?: { message: Message; author: Participant };
  /** Names of the agents that were asked. */
  askedAgents?: string;
  /** More than one agent has taken part, so it matters who speaks to whom. */
  isShared: boolean;
  /** Agents that have not been shown this message. */
  hiddenFrom: Participant[];
  /** Porta started the turn in a discussion, not a question of the human. */
  automatic: boolean;
  delivery?: string[];
  role?: "driver" | "reviewer";
  acknowledgement?: string;
  /** `quote` is the text the reader has selected in the message. */
  onReply: (message: Message, quote?: string) => void;
  onShare: (participant: Participant, message: Message) => void;
  /** Steps and outcome of the run that wrote the message. */
  children?: ReactNode;
}

function selectedText(messageId: string): string | undefined {
  const selection = window.getSelection();
  const isInside = document
    .getElementById(messageId)
    ?.contains(selection?.anchorNode ?? null);
  return (isInside && selection?.toString().trim()) || undefined;
}

function showMessage(messageId: string): void {
  const element = document.getElementById(messageId);
  element?.scrollIntoView({ block: "center" });
  // Marks the message for a moment. Works again for the same message.
  element?.classList.remove("found");
  requestAnimationFrame(() => element?.classList.add("found"));
}

/** Pictures that the agent's session had, but that Porta could not get. */
const missingPictures = (count: number): string =>
  `Porta could not copy ${count === 1 ? "a picture" : `${count} pictures`} of this message.`;

export function ThreadMessage({
  threadId,
  message,
  author,
  machine,
  answers,
  askedAgents,
  isShared,
  hiddenFrom,
  automatic,
  delivery,
  role,
  acknowledgement,
  onReply,
  onShare,
  children,
}: Props) {
  const { id, text, images, missingImages, createdAt, status } = message;
  const isHuman = author.kind === "human";
  const quote = message.replyTo?.quote;
  const isUnfinished = status === "interrupted";

  return (
    <Turn id={id}>
      {(isShared || isUnfinished) && (
        <TurnHeader
          isOwn={isHuman}
          name={isHuman ? undefined : author.name}
          adapterId={author.agent?.adapterId}
          to={askedAgents}
          time={createdAt}
          notes={[
            role === "driver" && "Driver",
            role === "reviewer" && "Reviewer",
            automatic && "automatic turn",
            !!message.progress && "progress",
            isUnfinished && "not finished",
          ]}
        />
      )}
      {acknowledgement && acknowledgement !== text && (
        <p className="work-note">{acknowledgement}</p>
      )}
      <Bubble
        isOwn={isHuman}
        quote={
          answers ? (
            <Quote
              author={answers.author.name}
              // An agent writes what it quotes in the message itself.
              text={
                isHuman || !quote
                  ? (quote ?? messagePreview(answers.message))
                  : undefined
              }
              onClick={() => showMessage(answers.message.id)}
            />
          ) : (
            isHuman && quote && <Quote text={quote} />
          )
        }
        pictures={images?.map((image) =>
          threadsApi.imageUrl(threadId, image.id),
        )}
        notice={missingImages ? missingPictures(missingImages) : undefined}
        text={text}
        machine={machine}
        actions={
          <>
            {hiddenFrom.length > 0 && (
              <div className="share-actions">
                {hiddenFrom.map((participant) => (
                  <button
                    key={participant.id}
                    type="button"
                    className="text-btn"
                    title={`${participant.name} has not seen this message.`}
                    onClick={() => onShare(participant, message)}
                  >
                    <IconEyeOff size={12} /> Share with {participant.name}
                  </button>
                ))}
              </div>
            )}
            <IconButton
              icon={<IconReply size={13} />}
              label="Reply"
              title="Reply. Select text first to quote it."
              // Keeps the selection that is about to be quoted.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onReply(message, selectedText(id))}
            />
            {message.runId && text && !message.progress && !isUnfinished && (
              <AnswerActions runId={message.runId} text={text} />
            )}
            {text && <CopyButton text={text} />}
          </>
        }
      />
      {delivery && (
        <p className="delivery-note" role="status">
          {delivery.join(" · ")}
        </p>
      )}
      {children}
    </Turn>
  );
}
