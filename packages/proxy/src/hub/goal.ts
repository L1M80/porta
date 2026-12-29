/** A goal handoff is decided only from the scheduled agent's final answer. */
import { randomUUID } from "node:crypto";
import type {
  Discussion,
  Message,
  Participant,
  Run,
} from "../contract/index.js";
import { HUMAN_ID, type ThreadState } from "./thread-state.js";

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
): string[] {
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
function report(text: string) {
  const lines = text.trim().split(/\r?\n/);
  const match = /^Goal: (ready|verified|continue|blocked)$/i.exec(
    lines.pop() ?? "",
  );
  const evidence = lines.join("\n").trim();
  return { evidence, status: evidence ? match?.[1].toLowerCase() : undefined };
}

export function afterGoalTurn(
  state: ThreadState,
  discussion: Discussion,
  agent: Participant,
  run: Run,
  reply?: Message,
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
  const { status, evidence } = report(reply?.text ?? "");
  if (status === "blocked")
    return pause(
      `${agent.name} needs your help. See its last reply, then resume.`,
    );

  // A new request may change what "done" means. A check already in flight
  // cannot cover it, even if the checking agent reports success.
  const changed = state.messages.some(
    (m) => m.authorId === HUMAN_ID && m.seq > (run.startedSeq ?? 0),
  );
  if (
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
        r.replyId &&
        r.id !== run.id,
    )
    .at(-1);
  const previous = earlier && state.message(earlier.replyId!);
  if (
    previous &&
    evidence &&
    report(previous.text).evidence === evidence &&
    !changed
  )
    return pause(
      `${agent.name} repeated the same report. Check progress before resuming.`,
    );

  const ready = status === "ready" && !goal.checking && run.role !== "reviewer";
  // Conversation itself needs no status marker. Only a designated goal
  // checkpoint must give an actionable report.
  const unclear = !!run.goalStep && !changed && !ready && status !== "continue";
  if (unclear && goal.unclear)
    return pause(
      "Two turns produced no clear handoff. Check progress before resuming.",
    );
  const { team } = goal;
  const driver = team.find((id) => state.participants.get(id)?.agent?.driver);
  const next =
    driver && !(ready && !changed)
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
