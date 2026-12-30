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
  const said =
    status === "completed" ? answerOf(items, true) : error?.message;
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
  // Codex only names them once the call is over.
  const agents = Object.entries(item.agentsStates).map(
    ([id, { status, message }]) => {
      const news = newsOf(id, STATES[status], message);
      // Right after a message, an end is still the one of its work before.
      const isOld = action === "message" && !isUnderWay(news.status);
      return isOld ? { id, ...agent } : withNews({ id, ...agent }, news);
    },
  );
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
        // Codex calls it by this path wherever it tells about such an event.
        id: agentPath || undefined,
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
}

/**
 * Keeps what Codex tells about each subagent with the call that gave it the
 * work. The same can come from its own session and from a call that waits.
 */
export class Subagents {
  /** Turns of subagents that still go on, by their session. */
  readonly turns = new Map<string, string>();
  /** What was shown, by the ID of the activity. */
  private readonly items = new Map<string, SubagentItem>();
  /** By the ID of the subagent. */
  private readonly work = new Map<string, Work>();

  constructor(
    private readonly show: (id: string, item: SubagentItem) => void,
  ) {}

  /** Returns the item to show. An answer to earlier work goes there instead. */
  add(callId: string, item: SubagentItem): SubagentItem {
    const agents = item.agents.map((agent) => {
      const { id, status, details } = agent;
      if (!id) return agent;
      // Work from an earlier turn is not shown in this one.
      if (item.action !== "manage" || !this.work.has(id)) {
        const begun = this.begin(id, callId);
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
    if (turn.status === "inProgress") {
      this.turns.set(id, turn.id);
      const work = this.work.get(id);
      // Then it is for a call that Codex tells about in a moment.
      if (work?.turnId) return;
      if (work) work.turnId = turn.id;
    } else {
      this.turns.delete(id);
    }
    this.tell(newsOfTurn(id, turn));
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
  private begin(id: string, callId: string): ItemStatus | undefined {
    const turnId = this.turns.get(id);
    // It can also be at work on what it was told before.
    const hasBegun = !!turnId && turnId !== this.work.get(id)?.turnId;
    this.work.set(id, { callId, turnId: hasBegun ? turnId : undefined });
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
