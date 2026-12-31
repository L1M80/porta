/** Agent operations on this board, independent of how its agent runs. */
import { isDeepStrictEqual } from "node:util";
import { driverOf } from "../access-options.js";
import { MCP_SERVER } from "../adapters/mcp.js";
import type { RunTools } from "../adapters/types.js";
import type {
  Run,
  ThreadEventBody,
  TaskRef,
  WorkTask,
} from "../contract/index.js";
import {
  count,
  limitedText,
  list,
  matching,
  object,
  oneOf,
  optional,
  parseJson,
  ParseError,
} from "../parse.js";
import type { AutoGoal } from "./auto-goal.js";
import { invalid, HubError } from "./errors.js";
import {
  newInput,
  outdatedAssignment,
  type TaskVerdict,
} from "./goal-board.js";
import { claimTask, cleanFields, newTasks, nextTaskId } from "./tasks.js";
import type { ThreadState } from "./thread-state.js";
import { sharedWork, type Workspace } from "./work-context.js";

const string = { type: "string" };
const strings = { type: "array", items: string };
const schema = (properties: object, ...required: string[]) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const read = {
  name: "tasks_read",
  description:
    "Read the current shared task graph, assignments, revisions and progress.",
  inputSchema: schema({}),
  readOnly: true,
};
const setGoal = {
  name: "goal_set",
  description:
    "Set or refine the team's goal for a multi-step request directly from the user in this turn. The team works on and verifies the outcome within the current discussion limits. Not for questions, status checks or suggestions.",
  inputSchema: schema({ goal: string }, "goal"),
};
const parseGoal = object<{ goal: string }>({ goal: limitedText(4096) });
const plan = {
  name: "tasks_plan",
  description:
    "Add tasks together. Use a unique key per task. For dependsOn and parent use keys from this call or existing task IDs. A goal parent runs after its subtasks. Driver and reviewer are participant handles. Paths reserve project-relative files or folders.",
  inputSchema: schema(
    {
      tasks: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        items: schema(
          {
            key: string,
            title: string,
            parent: string,
            dependsOn: strings,
            driver: string,
            reviewer: string,
            paths: strings,
          },
          "key",
          "title",
        ),
      },
    },
    "tasks",
  ),
};
const claim = {
  name: "tasks_claim",
  description:
    "Take one ready task assigned to you for this turn. Uses its current id and revision. No new turn starts.",
  inputSchema: schema(
    { id: string, revision: { type: "integer" } },
    "id",
    "revision",
  ),
};
const notes = {
  type: "array",
  maxItems: 8,
  items: { type: "string", maxLength: 500 },
};
const report = {
  name: "tasks_report",
  description:
    "Stage the task outcome and optional handoff: decisions, artifacts (deliverables or references) and open questions. A Driver submits work; the Reviewer accepts it or requests changes. Only committed with the successful final answer.",
  inputSchema: schema(
    {
      outcome: {
        type: "string",
        enum: ["submitted", "accepted", "changes", "blocked"],
      },
      decisions: notes,
      artifacts: notes,
      openQuestions: notes,
    },
    "outcome",
  ),
};
const details = optional(list(limitedText(500), 8));
const parseReport = object<
  { outcome: TaskVerdict } & NonNullable<Run["handoff"]>
>({
  decisions: details,
  artifacts: details,
  openQuestions: details,
  outcome: oneOf({
    submitted: true,
    accepted: true,
    changes: true,
    blocked: true,
  }),
});

interface Entry {
  key: string;
  title: string;
  parent?: string;
  dependsOn?: string[];
  driver?: string;
  reviewer?: string;
  paths?: string[];
}
const ref = matching(/^[\p{L}\p{M}\p{N}_.-]{1,64}$/u, "a short task key or ID");
const parsePlan = object<{ tasks: Entry[] }>({
  tasks: list(
    object<Entry>({
      key: ref,
      title: limitedText(200),
      parent: optional(ref),
      dependsOn: optional(list(ref, 100)),
      driver: optional(limitedText(200)),
      reviewer: optional(limitedText(200)),
      paths: optional(list(limitedText(1024), 100)),
    }),
    50,
  ),
});
const parseClaim = object<TaskRef>({ id: ref, revision: count });

/** A final-line report is not another way to perform a declined tool call.
 * An agent can display the MCP server in either part of the approval. */
export function boardRefused(state: ThreadState, run: Run, ending = false) {
  for (const { runId, status, request } of state.approvals.values()) {
    if (
      request.kind !== "tool" ||
      runId !== run.id ||
      status === "allowed" ||
      status === "answered"
    )
      continue;
    if (!ending && status !== "denied") continue;
    if (
      request.title.includes(MCP_SERVER) ||
      request.subject?.includes(MCP_SERVER) ||
      [read, setGoal, plan, claim, report].some(
        (tool) => tool.name === request.subject,
      )
    )
      return true;
  }
  return false;
}

/** Neither client-supplied thread IDs nor model-selected credentials cross this boundary. */
function teamOf(state: ThreadState, run: Run) {
  const team = run.goalMessageId && state.discussion?.goalState?.team;
  return state.agents().filter((p) => !team || team.includes(p.id));
}

export function mayPlan(state: ThreadState, run: Run) {
  const driver = driverOf(state.agents());
  return (
    !run.bid &&
    run.goalStep !== "verify" &&
    run.role !== "reviewer" &&
    (!driver || driver.id === run.participantId)
  );
}

/** Local keys make a retried call idempotent, even if its response was lost. */
export function planTasks(state: ThreadState, run: Run, input: unknown) {
  if (!mayPlan(state, run)) throw invalid("Only a Driver can add work.");
  const { tasks } = parsePlan(input, "plan");
  if (!tasks.length) throw invalid("Include at least one task.");
  const team = teamOf(state, run);
  const find = (name: string) => {
    const handle = name.replace(/^@/, "").toLowerCase();
    const agent = team.find((p) => p.handle.toLowerCase() === handle);
    if (!agent) throw invalid("Choose a participant handle from this team.");
    return agent.id;
  };
  const owner = driverOf(team);
  const scope = run.goalMessageId ?? run.triggerId;
  const keyOf = (key: string) => "plan#" + scope + "#" + key;
  const known = (key: string) => state.createdTasks.get(keyOf(key));
  const ids = new Map<string, string>();
  let count = 0;
  for (const entry of tasks) {
    const { key } = entry;
    if (ids.has(key)) throw invalid("Use distinct keys.");
    ids.set(key, known(key) ?? nextTaskId(state, count++));
  }
  const resolve = (id: string) => {
    const planned = ids.get(id);
    if (planned) return planned;
    const task = state.tasks.get(id);
    const joined = state.participants.get(run.participantId)?.joinedSeq ?? 0;
    if (
      !task ||
      task.goalMessageId !== run.goalMessageId ||
      (state.taskSharedAt.get(id) ?? 0) < joined
    )
      throw invalid("Choose an existing task of this plan.");
    return id;
  };
  const batch = tasks.flatMap(
    ({ key, title, parent, dependsOn = [], driver, reviewer, paths = [] }) => {
      const driverId = driver ? find(driver) : run.participantId;
      if (owner && driverId !== owner.id)
        throw invalid("Keep the thread's chosen Driver.");
      const reviewerId = reviewer
        ? find(reviewer)
        : team.find((p) => p.id !== driverId)?.id;
      const fields = {
        title,
        driverId,
        reviewerId,
        dependsOn: dependsOn.map(resolve),
        parentId: parent && resolve(parent),
        paths,
      };
      const previous = known(key);
      if (!previous) return [{ clientTaskId: keyOf(key), fields }];
      const saved = state.tasks.get(previous);
      if (
        !saved ||
        saved.goalMessageId !== run.goalMessageId ||
        !isDeepStrictEqual(
          cleanFields(state, saved),
          cleanFields(state, fields),
        )
      )
        throw invalid("This key was already used with different details.");
      return [];
    },
  );
  const events = newTasks(state, batch, run.goalMessageId);
  const created = new Map(events.map((e) => [e.task.id, e.task]));
  const result = Array.from(ids, ([key, id]) => ({
    key,
    id,
    revision: (created.get(id) ?? state.tasks.get(id))!.revision,
  }));
  return { events, result };
}

/** A client already open in another window may not accept per-run tools. Only
 * an unquoted final goal report can carry a plan, never chat or tool output. */
export function reportedPlan(
  state: ThreadState,
  run: Run,
  text: string,
  current: boolean,
) {
  if (!run.automatic || !run.goalMessageId || run.bid) return;
  const match = /^Goal: plan\b/m.exec(text);
  if (!match) return;
  const evidence = text.slice(0, match.index).trim();
  // Never forward control data as chat, even if the turn was superseded
  // or interrupted halfway through writing its plan.
  if (
    !evidence ||
    !current ||
    !mayPlan(state, run) ||
    outdatedAssignment(state, run) ||
    state.discussion?.status !== "active" ||
    newInput(state, run.startedSeq ?? 0, run.messageIds, run.taskId)
  )
    return { events: [], text: evidence };
  try {
    const payload = text.slice(match.index + match[0].length).trimEnd();
    if (!/^ \{[^\r\n]*\}$/.test(payload))
      throw invalid("The task plan must be one JSON object on the final line.");
    const { events } = planTasks(state, run, parseJson(payload, "plan"));
    return {
      events,
      text: evidence + "\nGoal: continue",
      status: "continue" as const,
    };
  } catch (err) {
    if (!(err instanceof HubError || err instanceof ParseError)) throw err;
    return {
      events: [],
      text: evidence + "\nGoal: blocked",
      status: "blocked" as const,
      error: err.message,
    };
  }
}

/** The current run already owns its session and its permissions. It can
 * reserve a task, never acquire another run or upgrade itself. */
function take(state: ThreadState, run: Run, ref: TaskRef): WorkTask {
  const task = state.tasks.get(ref.id);
  if (
    !run.goalMessageId ||
    task?.goalMessageId !== run.goalMessageId ||
    !mayPlan(state, run) ||
    task.reviewOf
  )
    throw invalid("Choose a ready task of this goal.");
  if (run.taskId === ref.id) return task;
  if (run.taskId) throw invalid("This turn already has a task.");
  return claimTask(state, {
    ...ref,
    participantId: run.participantId,
    role: "driver",
  });
}

export function boardTools(
  workspace: Workspace,
  started: Run,
  setAuto: AutoGoal | undefined,
  active: () => boolean,
  save: (...events: ThreadEventBody[]) => void,
  stage: (outcome: TaskVerdict, handoff?: Run["handoff"]) => void,
): RunTools | undefined {
  const { state } = workspace;
  if (started.bid || state.agents().length < 2) return;
  const planning = mayPlan(state, started);
  const discussionId = state.discussion?.id;
  if (!started.goalMessageId && started.automatic && !setAuto) return;
  const planTool =
    setAuto && !started.goalMessageId
      ? {
          ...plan,
          description:
            "Plan the user's multi-step work. This starts or extends an auto goal and the team executes the graph after this turn. " +
            plan.description,
        }
      : plan;
  const definitions = [
    read,
    ...(setAuto ? [setGoal] : []),
    ...(planning
      ? [planTool, ...(started.goalMessageId && !started.taskId ? [claim] : [])]
      : []),
    ...(started.goalMessageId && (started.taskId || planning) ? [report] : []),
  ];
  return {
    definitions,
    async call(name, input) {
      const run = state.runs.get(started.id);
      if (
        !run ||
        !active() ||
        !run.nativeTurnId ||
        (run.status !== "running" && run.status !== "waiting") ||
        !definitions.some((t) => t.name === name)
      )
        throw invalid("This tool is not available for this turn.");
      if (boardRefused(state, run)) throw invalid("Task operation declined.");
      if (name === read.name) {
        const team = teamOf(state, run);
        const goal =
          setAuto &&
          state.discussion?.goalState?.auto &&
          state.discussion.id === discussionId &&
          state.discussion.goalState.team.includes(run.participantId)
            ? state.discussion
            : undefined;
        return JSON.stringify({
          you: team.find((p) => p.id === run.participantId)?.handle,
          team: team.map((p) => p.handle),
          driver: driverOf(team)?.handle,
          ...(goal && { goal: goal.goal }),
          ...sharedWork(
            workspace,
            goal ? { ...run, goalMessageId: goal.goalState?.messageId } : run,
            Infinity,
          ),
        });
      }
      if (outdatedAssignment(state, run))
        throw invalid("This task assignment has changed.");
      if (
        run.goalMessageId &&
        (name === plan.name || name === claim.name) &&
        newInput(state, run.startedSeq ?? 0, run.messageIds, run.taskId)
      )
        throw invalid(
          "The user has added to the goal since this turn started.",
        );
      if (name === setGoal.name && setAuto) {
        const next = setAuto(run, parseGoal(input, "goal").goal);
        if (!next)
          throw invalid(
            "This turn needs a current user request and a goal of up to 4096 characters.",
          );
        if (next !== state.discussion)
          save({ type: "discussion.saved", discussion: next });
        return JSON.stringify({ goal: next.goal });
      }
      if (name === plan.name) {
        // Validate the entire graph before saving either the tasks or the goal.
        const next = setAuto?.(run);
        if (setAuto && !run.goalMessageId && !next)
          throw invalid(
            "Check the current request and discussion. For a long request, set a shorter goal first.",
          );
        const scoped = next
          ? { ...run, goalMessageId: next.goalState!.messageId }
          : run;
        const { events, result } = planTasks(state, scoped, input);
        if (next && next !== state.discussion)
          save({ type: "discussion.saved", discussion: next }, ...events);
        else save(...events);
        return JSON.stringify(result);
      }
      if (name === report.name) {
        const { outcome, ...handoff } = parseReport(input, "report");
        if (!run.taskId || !run.role) throw invalid("Claim a task first.");
        if (
          outcome !== "blocked" &&
          (run.role === "driver") !== (outcome === "submitted")
        )
          throw invalid("This outcome belongs to the other role.");
        stage(
          outcome,
          Object.values(handoff).some((v) => v?.length) ? handoff : undefined,
        );
        return JSON.stringify({ id: run.taskId, outcome });
      }
      const task = take(state, run, parseClaim(input, "task"));
      if (!run.taskId)
        save(
          { type: "task.saved", task },
          {
            type: "run.saved",
            run: {
              ...run,
              taskId: task.id,
              taskRevision: task.revision,
              role: "driver",
              goalStep: "progress",
            },
          },
        );
      return JSON.stringify({ id: task.id, revision: task.revision });
    },
  };
}
