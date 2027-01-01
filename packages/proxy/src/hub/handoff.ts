/** A handoff is a bounded view of work already shared with this participant.
 * It is not another message and does not consume the omitted transcript. */
import type { Message, Run, RunActivity, WorkTask } from "../contract/index.js";
import { posix } from "node:path";
import { volunteerRound } from "./floor.js";
import { taskFor } from "./follow-up.js";
import { report } from "./goal.js";
import { HUMAN_ID, mayRead, type ThreadState } from "./thread-state.js";

export function visibleTask(
  state: ThreadState,
  task: WorkTask,
  reader: string,
) {
  return (
    (state.taskSharedAt.get(task.id) ?? 0) >=
      (state.participants.get(reader)?.joinedSeq ?? 0) &&
    (!task.goalMessageId ||
      state.message(task.goalMessageId)?.audience.includes(reader))
  );
}

const clip = (text: string, n = 600) =>
  text.length <= n ? text : text.slice(0, n - 1) + "…";

export function handoffScope(state: ThreadState, run: Run) {
  const reader = run.participantId;
  const trigger = state.message(run.triggerId)!;
  const taskId = taskFor(run, trigger);
  const askedByAgent =
    run.automatic && !run.optional && trigger.authorId !== HUMAN_ID;
  if (!taskId && !run.goalStep && !askedByAgent && !run.takeoverOf) return;
  const task = taskId && state.tasks.get(taskId);
  if (task && !visibleTask(state, task, reader)) return new Set<string>();
  const goal = run.goalMessageId && state.message(run.goalMessageId);
  const ids = new Set<string>();
  for (const t of state.tasks.values()) {
    if (!visibleTask(state, t, reader)) continue;
    if (
      task
        ? t.id === task.id ||
          task.dependsOn.includes(t.id) ||
          t.parentId === task.id
        : !taskId && goal && t.goalMessageId === goal.id
    )
      ids.add(t.id);
  }
  return ids;
}

// Only filenames inside the shared workspace. Never carry command lines,
// patches, output or private reasoning from an interrupted turn.
function changedFiles(activity: RunActivity[], cwd?: string) {
  const root = cwd?.replaceAll("\\", "/").replace(/\/$/, "");
  const files = new Set<string>();
  for (const { item } of activity) {
    if (item.kind !== "file_change" || !item.path || item.status !== "done")
      continue;
    const path = posix.normalize(item.path.replaceAll("\\", "/"));
    const local =
      root && path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
    if (local.length <= 240 && !/^(?:\/|\.\.(?:\/|$))|[:\p{C}]/u.test(local))
      files.add(local);
    if (files.size === 8) break;
  }
  return [...files];
}

export function handoffFor(
  state: ThreadState,
  run: Run,
  wanted: ReadonlySet<string>,
  pinned: (id: string) => string,
  activity: (runId: string) => RunActivity[],
) {
  const ids = handoffScope(state, run);
  if (!ids) return;
  const reader = run.participantId;
  const trigger = state.message(run.triggerId)!;
  const taskId = taskFor(run, trigger);
  const task = taskId && ids.has(taskId) ? state.tasks.get(taskId) : undefined;
  const goal = run.goalMessageId ? state.message(run.goalMessageId) : undefined;
  const visible = (m?: Message): m is Message =>
    !!m &&
    !m.native &&
    !m.progress &&
    m.status === "complete" &&
    mayRead(m, reader);
  const source = (m: Message) => ({
    message: state.messageNumber(m.id),
    by:
      m.authorId === HUMAN_ID
        ? "user"
        : (state.participants.get(m.authorId)?.handle ?? m.authorId),
  });
  // Follow explicit reply links to the question, never neighbouring messages.
  let root: Message | undefined = trigger;
  while (root && root.authorId !== HUMAN_ID && root.replyTo) {
    const previous: Message | undefined = state.message(root.replyTo.messageId);
    if (!previous || previous.seq >= root.seq || !visible(previous)) break;
    root = previous;
  }
  const objective = task
    ? { task: task.id, revision: task.revision, title: task.title }
    : goal && visible(goal)
      ? { goalMessage: state.messageNumber(goal.id) }
      : visible(root) && root.authorId === HUMAN_ID
        ? {
            ...source(root),
            ...(!wanted.has(root.id) && { text: clip(root.text) }),
          }
        : {};

  const decisions: object[] = [];
  const artifacts: object[] = [];
  const openQuestions: object[] = [];
  let space = 6500;
  const append = (list: object[], entry: object) => {
    const length = JSON.stringify(entry).length;
    if (space < length) return;
    space -= length;
    list.push(entry);
  };
  const failed = run.takeoverOf ? state.runs.get(run.takeoverOf) : undefined;
  if (
    failed &&
    failed.taskId === run.taskId &&
    (failed.goalMessageId === run.goalMessageId ||
      failed.id === state.discussion?.goalState?.auto?.runId) &&
    (!taskId || ids.has(taskId)) &&
    (failed.startedSeq ?? 0) >= (state.participants.get(reader)?.joinedSeq ?? 0)
  ) {
    append(openQuestions, {
      from: state.participants.get(failed.participantId)?.handle,
      attempt: failed.id,
      reason: "quota_exhausted",
      recordedChanges: failed.counts?.changes ?? 0,
      recordedCommands: failed.counts?.commands ?? 0,
    });
    const files = changedFiles(
      activity(failed.id),
      state.participants.get(reader)?.agent?.cwd,
    );
    if (files.length)
      append(artifacts, { attempt: failed.id, changedFiles: files });
  }

  const relevant = (m: Message) => {
    if (!visible(m) || m.authorId !== HUMAN_ID) return false;
    if (m.taskId)
      return (
        (!taskId || m.taskId === taskId) &&
        ids.has(m.taskId) &&
        m.seq >= (state.taskScopeAt.get(m.taskId) ?? 0)
      );
    const since = goal ?? (!taskId ? root : undefined);
    if (!since || m.seq <= since.seq) return false;
    return (
      !m.to.length ||
      m.to.includes(reader) ||
      m.id === state.discussion?.goalState?.auto?.requestId ||
      m.to.some(
        (id) =>
          id === task?.driverId ||
          id === task?.reviewerId ||
          id === failed?.participantId,
      )
    );
  };
  const corrections = state.messages.filter(relevant).slice(-4);
  for (const m of corrections)
    if (m.id !== trigger.id)
      append(decisions, {
        ...source(m),
        ...(!wanted.has(m.id) && { request: clip(m.text, 300) }),
      });
  for (const pin of [...state.artifacts.values()].reverse()) {
    if (!pin.taskId || !ids.has(pin.taskId)) continue;
    const origin = state.runs.get(pin.runId);
    const m = origin?.replyId && state.message(origin.replyId);
    if (
      !m ||
      !visible(m) ||
      origin?.status !== "completed" ||
      (state.pinnedAt.get(pin.id) ?? 0) <
        (state.taskScopeAt.get(pin.taskId) ?? 0) ||
      (origin.taskId && m.seq < (state.taskScopeAt.get(origin.taskId) ?? 0)) ||
      (origin.startedSeq ?? 0) <
        (state.participants.get(reader)?.joinedSeq ?? 0)
    )
      continue;
    let result = pin.title;
    try {
      result = clip(pinned(pin.id));
    } catch {
      /* The source may no longer be available. */
    }
    append(artifacts, {
      ...source(m),
      task: pin.taskId,
      revision: origin.taskRevision,
      pin: pin.id,
      kind: pin.kind,
      result,
    });
    if (artifacts.length >= 4) break;
  }
  // Prefer the latest report for each role. A superseded or partial
  // report never becomes proof that a task is finished.
  const seen = new Set<string>();
  const results = [...state.runs.values()].reverse();
  for (const previous of results) {
    if (!previous.replyId || previous.status !== "completed" || previous.bid)
      continue;
    const m = state.message(previous.replyId);
    if (!visible(m)) continue;
    const id = previous.taskId ?? m.taskId;
    if (
      id
        ? !ids.has(id) || m.seq < (state.taskScopeAt.get(id) ?? 0)
        : m.id !== trigger.id
    )
      continue;
    const key = (id ?? "") + ":" + previous.role;
    if (seen.has(key)) continue;
    seen.add(key);
    const who = { ...source(m), task: id, revision: previous.taskRevision };
    const { evidence, status } = report(m.text);
    const info = previous.handoff;
    if (info?.decisions?.length)
      append(decisions, {
        ...who,
        decisions: info.decisions.map((s) => clip(s, 240)).slice(0, 4),
      });
    if (info?.openQuestions?.length)
      append(openQuestions, {
        ...who,
        questions: info.openQuestions.map((s) => clip(s, 240)).slice(0, 4),
      });
    if (info?.artifacts?.length)
      append(artifacts, {
        ...who,
        results: info.artifacts.map((s) => clip(s, 240)).slice(0, 4),
      });
    const confirmed = id && state.tasks.get(id)?.done;
    if (
      evidence &&
      (id || run.goalStep) &&
      !(m.id === trigger.id && !run.goalStep) &&
      (!info?.artifacts?.length || previous.role === "reviewer")
    ) {
      const bucket =
        status === "blocked" ||
        (!confirmed &&
          (previous.role === "reviewer" || previous.goalStep === "verify"))
          ? openQuestions
          : previous.role === "reviewer"
            ? decisions
            : artifacts;
      append(bucket, { ...who, report: clip(evidence, 900) });
    }
    if (space < 80) break;
  }
  // Keep the actual human requests in the normal channel, with their images.
  // Already delivered requests need only a short reference.
  const recent = new Set(corrections.map((m) => m.id));
  if (!taskId && !run.goalStep && visible(root) && root.authorId === HUMAN_ID)
    recent.add(root.id);
  // An agent's summary cannot replace the original requirements or images.
  const auto = state.discussion?.goalState?.auto;
  if (goal && auto) {
    for (const m of [goal, state.message(auto.requestId)])
      if (visible(m) && m.authorId === HUMAN_ID) recent.add(m.id);
  }
  // Volunteers read the earlier replies. Once the round closes, several
  // speakers can share one handoff: include only their unread mentions.
  const round = trigger.volunteers
    ? trigger.id
    : !run.goalStep &&
      trigger.runId &&
      volunteerRound(state.runs.get(trigger.runId));
  return {
    ids,
    text(board?: Pick<WorkTask, "id" | "title" | "revision">[]) {
      // Only reference a task when its exact revision made the prompt cut.
      const listed =
        task &&
        board?.some(
          (t) =>
            t.id === task.id &&
            t.revision === task.revision &&
            t.title === task.title,
        );
      const details = {
        ...(Object.keys(objective).length && {
          objective: task && listed ? { task: task.id } : objective,
        }),
        ...(decisions.length && { decisions }),
        ...(artifacts.length && { artifacts }),
        ...(openQuestions.length && { openQuestions }),
      };
      return Object.keys(details).length ? JSON.stringify(details) : undefined;
    },
    include: (m: Message) =>
      recent.has(m.id) ||
      (m.id === trigger.id && !run.goalStep && visible(m)) ||
      (!!round &&
        (trigger.volunteers || m.to.includes(reader)) &&
        !!m.runId &&
        state.runs.get(m.runId)?.roundId === round &&
        visible(m)),
  };
}
