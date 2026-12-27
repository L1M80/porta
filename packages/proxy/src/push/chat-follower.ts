/**
 * Follows the one-to-one chats with Antigravity in which the human waits for
 * something. Nothing else on the server looks at them while no page is open.
 *
 * It begins when a message or an answer goes out through Porta, or when Porta
 * finds the agent at work. It ends when the agent rests, unless it can go on
 * without another message. Shared threads are the hub's business.
 */

import { stepsToItems } from "../adapters/antigravity/items.js";
import { findRunning, findSummary } from "../adapters/antigravity/sessions.js";
import {
  followSteps,
  type StreamTiming,
} from "../adapters/antigravity/step-stream.js";
import {
  DONE,
  RUNNING,
  WAITING,
  isPlannerResponse,
  isUserMessage,
  type NativeStep,
} from "../adapters/antigravity/steps.js";
import { requestOf } from "../adapters/antigravity/turn-report.js";
import {
  answerOf,
  outcomeOf,
  splitTurns,
  type NativeTurn,
} from "../adapters/antigravity/turns.js";
import type { ApprovalRequest } from "../contract/index.js";
import { conversationSignals } from "../signals.js";
import { askedNotice, finishedNotice, type Conversation } from "./notices.js";
import type { Notifier } from "./notifier.js";

const AGENT = "Antigravity";

interface FollowerTiming extends Partial<StreamTiming> {
  /** Antigravity is gone when it has told nothing for this long. */
  silenceMs: number;
  /** An agent that rests this long does not go on by itself any more. */
  restMs: number;
}

const TIMING: FollowerTiming = {
  // A page looks more often, but here, seconds do not matter.
  activeMs: 1_000,
  heartbeatMs: 5_000,
  silenceMs: 5 * 60_000,
  restMs: 60 * 60_000,
};

interface Followed {
  /** IDs of the requests that the human knows. */
  known: Set<string>;
  /** The end that the human was told, until they send something again. */
  told?: string;
  /** The agent has stopped, and the human has sent nothing since. */
  isResting?: boolean;
  /** Missing while nobody looks at the chat. */
  stop?: () => void;
}

export class ChatFollower {
  private readonly notifier: Pick<Notifier, "hasSubscribers" | "notify">;
  private readonly isShared: (id: string) => boolean;
  private readonly timing: FollowerTiming;
  private readonly chats = new Map<string, Followed>();

  /** @param isShared Whether the chat belongs to a thread. */
  constructor(
    notifier: ChatFollower["notifier"],
    isShared: ChatFollower["isShared"],
    timing: Partial<FollowerTiming> = {},
  ) {
    this.notifier = notifier;
    this.isShared = isShared;
    this.timing = { ...TIMING, ...timing };
  }

  /** Only Antigravity knows in which chats an agent is at work already. */
  async resume(): Promise<void> {
    if (!this.notifier.hasSubscribers()) return;
    for (const id of await findRunning())
      if (!this.isShared(id)) this.follow(id);
  }

  /** Something went out to the agent, such as the answer to a request. */
  follow(id: string, answeredId?: string): void {
    const chat = this.chats.get(id) ?? { known: new Set() };
    if (answeredId) chat.known.add(answeredId);
    chat.told = undefined;
    chat.isResting = false;
    // The stream hears by itself that there is more to do.
    if (chat.stop || !this.notifier.hasSubscribers()) return;
    // In a thread, the hub follows what it has begun.
    if (answeredId && this.isShared(id)) return;
    this.chats.set(id, chat);

    const label = `push:${id.slice(0, 8)}`;
    let turn: NativeTurn = { id: "", index: 0, steps: [] };
    let hasSubagents = false;
    const isWaiting = () => openRequests(turn).length > 0;
    const stream = followSteps(
      id,
      {
        // Antigravity can still look idle, so this is told to wait for it.
        onReady: () => conversationSignals.emit("activate", id),
        onSteps: (offset, steps) => {
          if (!this.notifier.hasSubscribers()) return chat.stop?.();
          if (!chat.isResting) giveUpAfter(this.timing.silenceMs);
          turn = newestTurn(offset, steps as NativeStep[]);
          hasSubagents ||= startsSubagents(turn);
          for (const request of openRequests(turn)) {
            if (chat.known.has(request.id)) continue;
            chat.known.add(request.id);
            const isOpen = () =>
              !!chat.stop &&
              openRequests(turn).some((open) => open.id === request.id);
            void this.reportRequest(id, request, isOpen);
          }
        },
        onStatus: (running, runStatus) => {
          // Nothing was sent from here, so it goes on for the thread.
          if (running && chat.isResting && this.isShared(id))
            return chat.stop?.();
          chat.isResting = !running;
          if (running) return;
          void this.reportEnd(id, chat, endingOf(turn, runStatus));
          // The human can also answer in Antigravity, and what works in the
          // background wakes the agent.
          if (isWaiting() || hasSubagents || hasCommands(turn))
            giveUpAfter(this.timing.restMs);
          else chat.stop?.();
        },
      },
      { label, isWaiting, timing: this.timing },
    );
    let limit: NodeJS.Timeout | undefined;
    const giveUpAfter = (ms: number) => {
      clearTimeout(limit);
      limit = setTimeout(() => {
        const minutes = ms / 60_000;
        console.log(`[${label}] not followed after ${minutes} quiet minutes`);
        chat.stop?.();
      }, ms).unref();
    };
    giveUpAfter(this.timing.silenceMs);
    chat.stop = () => {
      chat.stop = undefined;
      clearTimeout(limit);
      stream.stop();
    };
  }

  /** The human has stopped the agent, or taken back what they had said. */
  forget(id: string): void {
    this.chats.get(id)?.stop?.();
    this.chats.delete(id);
  }

  close(): void {
    for (const id of [...this.chats.keys()]) this.forget(id);
  }

  private async reportRequest(
    id: string,
    request: ApprovalRequest,
    isOpen: () => boolean,
  ): Promise<void> {
    const notice = askedNotice(await describe(id), AGENT, request);
    if (isOpen()) await this.notifier.notify(id, notice, isOpen);
  }

  private async reportEnd(
    id: string,
    chat: Followed,
    ending: string | undefined,
  ): Promise<void> {
    // An agent can wake up and rest again without another word.
    if (ending === undefined || ending === chat.told) return;
    chat.told = ending;
    const notice = finishedNotice(await describe(id), AGENT, ending);
    // The human has seen it if there is another message by now.
    const isNews = () => this.chats.get(id)?.told === ending;
    if (isNews()) await this.notifier.notify(id, notice, isNews);
  }
}

/** What came since the human's last message, as far as the steps go back. */
const newestTurn = (offset: number, steps: NativeStep[]): NativeTurn =>
  splitTurns(offset, steps).at(-1) ?? {
    id: "",
    index: offset - 1,
    // Every turn starts with a message, even if it is too far back to be seen.
    steps: [{}, ...steps],
  };

const openRequests = ({ index, steps }: NativeTurn): ApprovalRequest[] =>
  stepsToItems(steps, { offset: index }).flatMap((item, position) =>
    steps[position].status === WAITING
      ? [requestOf(item, steps[position], index + position)]
      : [],
  );

const startsSubagents = ({ steps }: NativeTurn): boolean =>
  stepsToItems(steps).some(
    (item) => item.kind === "subagent" && item.action === "invoke",
  );

/** The agent has answered, and these still go on. */
const hasCommands = ({ steps }: NativeTurn): boolean =>
  steps.some(({ status }) => status === RUNNING);

/** What there is to tell when the agent rests. */
function endingOf(turn: NativeTurn, runStatus?: string): string | undefined {
  const outcome = outcomeOf(turn, runStatus);
  switch (outcome.status) {
    case "running": // It waits for an answer.
    case "canceled": // The human has stopped it.
      return undefined;
    case "failed":
      return outcome.message;
    default:
      return outcome.status === "completed" || endsWithTool(turn)
        ? answerOf(turn)
        : `${AGENT} stopped before it was done.`;
  }
}

/** This is a proper end, too, for example with a tool that shows a plan. */
function endsWithTool({ steps }: NativeTurn): boolean {
  const last = steps.at(-1);
  return (
    last?.status === DONE && !isPlannerResponse(last) && !isUserMessage(last)
  );
}

async function describe(id: string): Promise<Conversation> {
  const summary = await findSummary(id).catch(() => undefined);
  return { id, title: summary?.title, project: summary?.project };
}
