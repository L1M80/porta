/** Shows what Codex does with subagents, and what becomes of them. */

import { isDeepStrictEqual } from "node:util";
import type {
  ItemStatus,
  SubagentAction,
  SubagentEntry,
  SubagentItem,
} from "../../contract/index.js";
import { SUBAGENT, subagentTitle } from "../step-words.js";
import { endSubagents, isUnderWay } from "../subagents.js";
import { limitText } from "../text.js";
import { answerOf } from "./messages.js";
import type { ThreadItem, Turn } from "./protocol.js";

type ItemOf<T extends ThreadItem["type"]> = Extract<ThreadItem, { type: T }>;

const TOOLS: Record<string, { action: SubagentAction; title: string }> = {
  spawnAgent: { action: "invoke", title: subagentTitle.invoke() },
  sendInput: { action: "message", title: subagentTitle.message() },
  sendMessage: { action: "message", title: subagentTitle.message() },
  followupTask: { action: "message", title: subagentTitle.message() },
  resumeAgent: { action: "manage", title: "Resume Subagent" },
  wait: { action: "manage", title: "Wait for Subagents" },
  closeAgent: { action: "manage", title: "Close Subagent" },
  interruptAgent: { action: "manage", title: subagentTitle.stop },
  listAgents: { action: "manage", title: subagentTitle.list },
};

const EVENTS: Record<
  string,
  { action: SubagentAction; title: string; status?: ItemStatus }
> = {
  started: {
    action: "invoke",
    title: subagentTitle.invoke(),
    status: "running",
  },
  interacted: { action: "message", title: subagentTitle.message() },
  interrupted: {
    action: "manage",
    title: subagentTitle.stop,
    status: "interrupted",
  },
  completed: { action: "manage", title: "Subagent Finished", status: "done" },
};

/** Any other state does not tell how the work went, such as "shutdown". */
const STATES: Record<string, ItemStatus> = {
  pendingInit: "pending",
  running: "running",
  completed: "done",
  errored: "failed",
  interrupted: "interrupted",
};

const TURN_ENDS: Record<Turn["status"], ItemStatus> = {
  inProgress: "running",
  completed: "done",
  failed: "failed",
  interrupted: "interrupted",
};

/** How far a subagent is, and what it said in the end. */
type News = Pick<SubagentEntry, "status" | "details"> & { id: string };

const ANSWER = "Answer";
const ERROR = "Error";

function newsOf(
  id: string,
  status: ItemStatus | undefined,
  said: string | null | undefined,
): News {
  const label = status === "failed" ? ERROR : ANSWER;
  const mark = status === "done" ? { isResult: true } : {};
  return {
    id,
    status,
    details: said ? [{ label, text: limitText(said), ...mark }] : [],
  };
}

/** A subagent has a session of its own, and works there in turns as well. */
function newsOfTurn(threadId: string, turn: Turn): News {
  const { status, items, error } = turn;
  const said = status === "completed" ? answerOf(items, true) : error?.message;
  return newsOf(threadId, TURN_ENDS[status], said);
}

function withNews(agent: SubagentEntry, news: News): SubagentEntry {
  const isOld = (label: string) => label === ANSWER || label === ERROR;
  return {
    ...agent,
    status: news.status ?? agent.status,
    details:
      news.details.length > 0
        ? [
            ...agent.details.filter(({ label }) => !isOld(label)),
            ...news.details,
          ]
        : agent.details,
  };
}

// ── Items ──

export function subagentCall(
  item: ItemOf<"collabAgentToolCall">,
): SubagentItem {
  const { action, title } = TOOLS[item.tool] ?? {
    action: "manage",
    title: subagentTitle.manage,
  };
  const label = action === "invoke" ? "Instructions" : "Message";
  const agent: SubagentEntry = {
    role: SUBAGENT,
    typeName: "subagent",
    model: item.model || undefined,
    details: item.prompt ? [{ label, text: limitText(item.prompt) }] : [],
  };
  // A receiver may be known before its status, even within a single call.
  const ids = new Set([
    ...(item.receiverThreadIds ?? []),
    ...Object.keys(item.agentsStates),
  ]);
  const agents = [...ids].map((id) => {
    const state = item.agentsStates[id];
    if (!state) return { id, ...agent };
    const { status, message } = state;
    const news = newsOf(id, STATES[status], message);
    // Right after a message, an end is still the one of its work before.
    const isOld = action === "message" && !isUnderWay(news.status);
    return isOld ? { id, ...agent } : withNews({ id, ...agent }, news);
  });
  return {
    kind: "subagent",
    action,
    title,
    agents: agents.length > 0 ? agents : [agent],
  };
}

export function subagentEvent({
  kind,
  agentPath,
  agentThreadId,
  model,
}: ItemOf<"subAgentActivity">): SubagentItem {
  const { action, title, status } = EVENTS[kind] ?? {
    action: "manage",
    title: subagentTitle.manage,
  };
  return {
    kind: "subagent",
    action,
    title,
    agents: [
      {
        id: agentThreadId || agentPath || undefined,
        role: agentPath.split("/").at(-1) || SUBAGENT,
        typeName: "subagent",
        model: model ?? undefined,
        status,
        details: [],
      },
    ],
  };
}

// ── What becomes of them ──

const isOver = (status: ItemStatus | undefined): boolean =>
  status !== undefined && !isUnderWay(status);

/** The newest work that a subagent got. */
interface Work {
  /** The ID of the activity for the call that gave it. */
  callId: string;
  /** The turn in which the subagent began with it. */
  turnId?: string;
  /** The earlier answer, or null if a wait finished without a turn ID. */
  afterTurn?: string | null;
  /** Zero for the spawn. Steering a live turn does not start a new one. */
  index?: number;
}

/**
 * Keeps what Codex tells about each subagent with the call that gave it the
 * work. The same can come from its own session and from a call that waits.
 */
export class Subagents {
  /** Turns of subagents that still go on, by their session. */
  private readonly turns = new Map<string, string>();
  // A short turn can end before the parent call names its receiver.
  private readonly early = new Map<string, { turnId: string; news: News }>();
  /** What was shown, by the ID of the activity. */
  private readonly items = new Map<string, SubagentItem>();
  /** By the ID of the subagent. */
  private readonly work = new Map<string, Work>();

  constructor(
    private readonly show: (id: string, item: SubagentItem) => void,
  ) {}

  /** A shared Codex server can also report older children of this session.
   * Only stop work this turn actually requested, not everything it observed. */
  get ownedTurns(): [string, string | undefined][] {
    const owned = new Map<string, string | undefined>();
    // The spawn can finish before turn/started. The parent may already
    // have sent it a message; that does not release the original spawn.
    for (const item of this.items.values()) {
      if (item.action !== "invoke") continue;
      for (const { id, status } of item.agents) {
        // Older activity events only have a display path, not a session.
        if (id && !id.includes("/") && isUnderWay(status))
          owned.set(id, this.turns.get(id));
      }
    }
    for (const [id, job] of this.work) {
      const call = this.items.get(job.callId);
      if (call?.action !== "invoke" && call?.action !== "message") continue;
      const turn = this.turns.get(id);
      if (turn && (job.turnId === turn || (!job.turnId && this.isOpen(id))))
        owned.set(id, turn);
      // sendInput can be accepted while the server still reports the
      // preceding turn. Follow only successful requests, not refusals.
      else if (
        !turn &&
        call.action === "message" &&
        job.afterTurn !== undefined &&
        !id.includes("/") &&
        !job.turnId &&
        !isOver(this.statusOf(id)) &&
        (!call.status || call.status === "done")
      )
        owned.set(id, undefined);
    }
    return [...owned];
  }

  /** Returns the item to show. An answer to earlier work goes there instead. */
  add(callId: string, item: SubagentItem): SubagentItem {
    const agents = item.agents.map((agent) => {
      const { id, status, details } = agent;
      if (!id) return agent;
      const previous = this.items.get(callId)?.agents.find((a) => a.id === id);
      if (
        previous &&
        isOver(previous.status) &&
        (!isOver(status) || !details.some((d) => d.isResult))
      )
        return previous;
      // Work from an earlier turn is not shown in this one.
      if (item.action !== "manage" || !this.work.has(id)) {
        const current = this.work.get(id);
        if (current?.callId === callId)
          return { ...agent, status: status ?? previous?.status };
        const end = this.early.get(id);
        this.early.delete(id);
        if (
          end &&
          (item.action === "invoke" || (current && item.action === "message"))
        ) {
          this.work.set(id, { callId, turnId: end.turnId });
          return withNews(agent, end.news);
        }
        const begun = this.begin(id, callId, item.action);
        return { ...agent, status: status ?? begun };
      }
      this.tell({ id, status, details });
      return { ...agent, status: this.statusOf(id), details: [] };
    });
    const shown = { ...item, agents };
    this.items.set(callId, shown);
    return shown;
  }

  /** A turn of a subagent has begun, or is over. */
  follow(id: string, turn: Turn): void {
    if (this.isPreviousTurn(id, turn.id)) return;
    if (turn.status === "inProgress") {
      this.early.delete(id);
      this.turns.set(id, turn.id);
      const work = this.work.get(id);
      // Then it is for a call that Codex tells about in a moment.
      if (work?.turnId) return;
      if (work) work.turnId = turn.id;
    } else {
      const active = this.turns.get(id);
      if (active && active !== turn.id) return;
      this.turns.delete(id);
      // A follow-up can finish before its call arrives. The previous work
      // still owns its own report, including any bookmark to it.
      const work = this.work.get(id);
      if (!work || (work.turnId && work.turnId !== turn.id)) {
        if (active)
          this.early.set(id, { turnId: turn.id, news: newsOfTurn(id, turn) });
        return;
      }
      if (!active) work.turnId ??= turn.id;
    }
    this.tell(newsOfTurn(id, turn));
  }

  isPreviousTurn(id: string, turnId: string, ended = false): boolean {
    const previous = this.work.get(id)?.afterTurn;
    return previous === turnId || (previous === null && ended);
  }

  /** Only known for children actually spawned in this parent turn. */
  recoveryIndex(id: string): number | undefined {
    return this.work.get(id)?.index;
  }

  /** Whether Codex has not told yet how its newest work ended. */
  isOpen(id: string): boolean {
    return isUnderWay(this.statusOf(id));
  }

  /** The call itself goes no further. Its subagents still can. */
  breakOff(callId: string, status: ItemStatus): void {
    const item = this.items.get(callId);
    if (item) this.update(callId, { ...item, status });
  }

  /**
   * Nobody follows them any more. The status is for those that were at work.
   * Without it, nobody knows how they ended.
   */
  leave(status?: ItemStatus): void {
    for (const id of this.turns.keys()) this.tell({ id, status, details: [] });
    for (const [callId, item] of this.items)
      this.update(callId, endSubagents(item));
  }

  /** Returns how far the subagent is with it, as far as its session tells. */
  private begin(
    id: string,
    callId: string,
    action: SubagentAction,
  ): ItemStatus | undefined {
    const turnId = this.turns.get(id);
    const previous = this.work.get(id);
    const wasDone = isOver(this.statusOf(id));
    const index =
      action === "invoke"
        ? 0
        : previous?.index === undefined
          ? undefined
          : previous.index + Number(wasDone);
    // It can also be at work on what it was told before.
    const hasBegun = !!turnId && turnId !== previous?.turnId;
    this.work.set(id, {
      callId,
      index,
      turnId: hasBegun ? turnId : undefined,
      afterTurn: !turnId
        ? (previous?.turnId ??
          previous?.afterTurn ??
          (wasDone ? null : undefined))
        : undefined,
    });
    return hasBegun ? "running" : undefined;
  }

  private statusOf(id: string): ItemStatus | undefined {
    const item = this.items.get(this.work.get(id)?.callId ?? "");
    return item?.agents.find((agent) => agent.id === id)?.status;
  }

  private tell(news: News): void {
    const { id, status } = news;
    const work = this.work.get(id);
    if (!work) return;
    const isAtWork = !!work.turnId && work.turnId === this.turns.get(id);
    // wait can announce the end before turn/completed. Any subsequent
    // sendInput then belongs to new work, not to the turn still in flight.
    if (isOver(status) && isAtWork) this.turns.delete(id);
    // A call can end a moment after the subagent, and still not know it.
    if (isUnderWay(status) && isOver(this.statusOf(id)) && !isAtWork) return;
    for (const [callId, item] of this.items) {
      const agents = item.agents.map((agent) => {
        if (agent.id !== id) return agent;
        if (callId === work.callId) return withNews(agent, news);
        // One answer is for all that it was told while it was working.
        const endsToo = isOver(status) && isUnderWay(agent.status);
        return endsToo ? { ...agent, status } : agent;
      });
      this.update(callId, { ...item, agents });
    }
  }

  private update(callId: string, item: SubagentItem): void {
    if (isDeepStrictEqual(this.items.get(callId), item)) return;
    this.items.set(callId, item);
    this.show(callId, item);
  }
}
