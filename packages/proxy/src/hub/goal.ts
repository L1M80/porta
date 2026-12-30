/** A goal handoff is decided only from the scheduled agent's final answer. */
import { randomUUID } from "node:crypto";
import type {
  Discussion,
  Message,
  Participant,
  Run,
} from "../contract/index.js";
import type { ThreadState } from "./thread-state.js";
import {
  goalWorker,
  goalTasks,
  newInput,
  workStarted,
  type Status,
} from "./goal-board.js";

export function newGoal(team: string[]): NonNullable<Discussion["goalState"]> {
  const messageId = `m_${randomUUID()}`;
  return {
    team,
    messageId,
    checking: false,
    checkpoint: { participantId: team[0], messageId },
  };
}

export function goalInstructions(
  step: Run["goalStep"],
  discussion: Discussion,
  role?: Run["role"],
  taskId?: string,
  hasPlan = false,
): string[] {
  if (taskId)
    return [
      role === "reviewer"
        ? "Independently check " +
          taskId +
          " against its scope and dependencies. Report evidence and finish with Goal: verified to accept this task or Goal: continue to request changes."
        : "Work on " +
          taskId +
          " in the shared graph. Report evidence and finish with Goal: ready for review of this task or Goal: continue if more work remains.",
      "Goal: blocked pauses for human input.",
    ];
  return [
    step === "verify"
      ? "Independently check the previous agent's result against the user's goal. Inspect the actual work and run appropriate checks. Do not rely on their claim. Report the evidence and finish with Goal: verified only if every requirement is met. Otherwise describe concrete gaps and finish with Goal: continue."
      : role === "reviewer"
        ? "Review the work against the goal without changing anything. Report specific gaps or evidence to the Driver and finish with Goal: continue."
        : "Work toward the user's goal now, not just a plan. Inspect existing work first; do not repeat completed actions. Report concrete progress and what remains. Finish with Goal: ready when the entire result is ready for independent verification, otherwise Goal: continue.",
    ...(step === "progress" && !discussion.roundRobin
      ? [
          "No discussion turn is pending. Check progress against the goal. If work remains, take the next concrete step and bring unresolved questions back to the team.",
        ]
      : []),
    ...(!hasPlan && step !== "verify" && role !== "reviewer"
      ? [
          'For multi-step work, record the graph with tasks_plan; tasks_claim takes one ready task for this turn. If the tools are unavailable, a final line Goal: plan {"tasks":[{"key":"a","title":"…"},{"key":"b","title":"…","dependsOn":["a"]}]} hands the plan to the team. Optional fields: parent, driver and reviewer handles, paths.',
        ]
      : []),
    ...(discussion.roundRobin
      ? ["Porta hands off automatically in turn."]
      : [
          "Discuss trade-offs and challenge assumptions with the team as you work. Mention a teammate to request their input.",
        ]),
    "Stay within the user's scope and permissions. If you need a human decision, access, or information to proceed, explain what is needed and finish with Goal: blocked. Do not bypass approvals.",
    "Put the final Goal: status alone on the last line in English, after your evidence. Do not wait for permission from another agent.",
  ];
}

/** A single, unquoted status line at the end, with a report before it. */
export function report(text: string) {
  const lines = text.trim().split(/\r?\n/);
  const match = /^Goal: (ready|verified|continue|blocked)$/i.exec(
    lines.pop() ?? "",
  );
  const evidence = match ? lines.join("\n").trim() : text.trim();
  return {
    evidence,
    status: evidence
      ? (match?.[1].toLowerCase() as Status | undefined)
      : undefined,
  };
}

export function afterGoalTurn(
  state: ThreadState,
  discussion: Discussion,
  agent: Participant,
  run: Run,
  reply?: Message,
  taskStatus?: Status,
): Discussion {
  const goal = discussion.goalState!;
  const pause = (note: string): Discussion => ({
    ...discussion,
    status: "paused",
    note,
  });
  if (run.status !== "completed")
    return pause(
      `${agent.name} did not finish. Check its work before resuming.`,
    );
  const result = report(reply?.text ?? "");
  const { evidence } = result;
  const assigned = goalWorker(run, discussion);
  const status = assigned ? taskStatus : result.status;
  if (status === "blocked")
    return pause(
      `${agent.name} needs your help. See its last reply, then resume.`,
    );

  // A new request may change what "done" means. A check already in flight
  // cannot cover it, even if the checking agent reports success.
  const changedSince = (turn: Run) => {
    const since = workStarted(state, turn);
    return (
      newInput(state, since) || (!turn.taskId && state.goalWorkSeq > since)
    );
  };
  const changed = changedSince(run);
  const pending = goalTasks(state, discussion).some((t) => !t.done);
  if (
    !assigned &&
    !pending &&
    run.goalStep === "verify" &&
    goal.checking &&
    goal.checkpoint?.participantId === agent.id &&
    state.message(run.triggerId)?.authorId !== agent.id &&
    status === "verified" &&
    !changed
  ) {
    return {
      ...discussion,
      status: "ended",
      endReason: "goal_verified",
      endedAt: new Date().toISOString(),
      waiting: [],
    };
  }

  // An optional speaker may pass. Silence is neither a failed checkpoint
  // nor a successful verification; the scheduler can offer another turn.
  if (!reply && !run.goalStep) return discussion;

  const earlier = state
    .runsOf(agent.id)
    .filter(
      (r) =>
        r.discussionId === discussion.id &&
        r.goalMessageId === run.goalMessageId &&
        r.taskId === run.taskId &&
        r.role === run.role &&
        r.replyId &&
        r.id !== run.id,
    )
    .at(-1);
  const previous = earlier && state.message(earlier.replyId!);
  if (
    previous &&
    evidence &&
    report(previous.text).evidence === evidence &&
    !changed &&
    !changedSince(earlier)
  )
    return pause(
      `${agent.name} repeated the same report. Check progress before resuming.`,
    );

  const ready =
    !assigned &&
    !pending &&
    status === "ready" &&
    !goal.checking &&
    run.role !== "reviewer";
  // Conversation itself needs no status marker. Only a designated goal
  // checkpoint must give an actionable report.
  const decided =
    assigned &&
    (run.role === "driver" ? status === "ready" : status === "verified");
  const unclear =
    !!run.goalStep && !changed && !ready && !decided && status !== "continue";
  if (unclear && goal.unclear)
    return pause(
      "Two turns produced no clear handoff. Check progress before resuming.",
    );
  const { team } = goal;
  const driver = team.find((id) => state.participants.get(id)?.agent?.driver);
  const next = assigned
    ? (driver ?? team[0])
    : driver && !(ready && !changed)
      ? driver
      : team[(team.indexOf(agent.id) + 1) % team.length];
  return {
    ...discussion,
    goalState: {
      team,
      messageId: goal.messageId,
      checking: ready && !changed,
      checkpoint: {
        participantId: next,
        messageId: reply?.id ?? run.triggerId,
      },
      ...(unclear ? { unclear } : {}),
    },
  };
}
