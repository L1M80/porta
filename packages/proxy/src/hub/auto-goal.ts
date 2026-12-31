/** An automatic goal belongs to a real, shared human request. It never
 * posts a message, starts a discussion or changes its time or turn budget. */
import type { Discussion, Message, Run } from "../contract/index.js";
import { expiredDiscussion, openQuestion } from "./discussion.js";
import { newGoal } from "./goal.js";
import { HUMAN_ID, type ThreadState } from "./thread-state.js";

function requestFor(state: ThreadState, run: Run) {
  const request = state.messages.filter((m) => m.authorId === HUMAN_ID).at(-1);
  // A one-off ballot must not recruit those who passed into an automatic goal.
  if (!request?.clientMessageId || request.native || request.volunteers) return;
  if (request.seq <= (state.discussion?.restart?.through ?? 0)) return;
  const steered = run.steers?.some(
    (s) => s.status === "accepted" && s.messageId === request.id,
  );
  if (steered) return request;
  if (run.taskId && !run.goalMessageId) return;
  if (
    !run.automatic &&
    run.triggerId === request.id &&
    request.to.includes(run.participantId)
  )
    return request;
  // A winning speaker can be answering Whoever. Later volunteers answering
  // the agent instead of the human must not set a goal.
  if (!request.toAnybody || !openQuestion(state, run.participantId)) return;
  if (run.optional && run.triggerId === request.id) return request;
  const auto = state.discussion?.goalState?.auto;
  if (
    run.goalMessageId &&
    run.messageIds.includes(request.id) &&
    (request.id !== auto?.requestId || auto.runId === run.id)
  )
    return request;
}

function enabled(d: Discussion | undefined) {
  return (
    d?.status === "active" &&
    !d.restart?.goal &&
    d.autoGoals !== false &&
    (!d.goal || !!d.goalState?.auto) &&
    !expiredDiscussion(d)
  );
}

export type AutoGoal = (run: Run, summary?: string) => Discussion | undefined;

/** Tools are bound at startup, but an automatic speaker can receive a new
 * request via steer. Require a real human request at the point of use. */
export function autoGoalFor(
  state: ThreadState,
  started: Run,
): AutoGoal | undefined {
  const before = state.discussion;
  if (!before || !enabled(before) || state.agents().length < 2) return;
  const initial = requestFor(state, started);
  if (!started.automatic && !initial) return;
  if (
    before.goalState &&
    !before.goalState.team.includes(started.participantId)
  )
    return;

  return (run, summary) => {
    const d = state.discussion;
    const request = requestFor(state, run);
    const goal = d?.goalState;
    const team = goal?.team ?? state.agents().map((agent) => agent.id);
    const shared = (m: Message) => team.every((id) => m.audience.includes(id));
    if (
      d?.id !== before.id ||
      !enabled(d) ||
      !request ||
      team.length < 2 ||
      !team.includes(run.participantId) ||
      !shared(request) ||
      (before.goalState && before.goalState.messageId !== goal?.messageId) ||
      (goal?.auto?.requestId === request.id &&
        goal.auto.agentId !== run.participantId)
    )
      return;
    // A plan or an edit can establish the goal even without a summary. Use
    // only the user's words, never the contents of an activity or tool call.
    if (summary === undefined && goal?.auto?.requestId === request.id) return d;
    // If the first plan follows several accepted corrections, include the
    // original request and all the additions, not just the last fragment.
    const since = goal?.auto && state.message(goal.auto.requestId)?.seq;
    const earlier = run.steers?.length
      ? state.messages.filter(
          (m) =>
            m.seq > (since ?? 0) &&
            m.seq < request.seq &&
            shared(m) &&
            (m.id === initial?.id ||
              run.steers?.some(
                (s) => s.status === "accepted" && s.messageId === m.id,
              )),
        )
      : [];
    const text = (
      summary ??
      [d.goal, ...earlier.map((m) => m.text), request.text]
        .filter(Boolean)
        .join("\n")
    ).trim();
    if (!text || text.length > 4096) return;
    if (goal?.auto?.requestId === request.id && d.goal === text) return d;
    return {
      ...d,
      goal: text,
      goalState: {
        ...newGoal(team, goal?.messageId ?? earlier[0]?.id ?? request.id),
        checkpoint: { participantId: run.participantId, messageId: request.id },
        auto: {
          runId: run.id,
          agentId: run.participantId,
          requestId: request.id,
        },
      },
    };
  };
}
