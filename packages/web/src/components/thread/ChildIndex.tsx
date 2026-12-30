import type { RunActivity, SubagentEntry } from "../../contract";
import { endOfSubagent } from "../../transforms/stepEnd";
import { childAnswer } from "../../../../proxy/src/artifacts.js";
import { IconChevron } from "../Icons";

interface Child {
  name: string;
  status: SubagentEntry["status"];
  step: number;
  report?: number;
}

/** Calls stay in chronological order. Only provider identities join two rows. */
function childrenOf(activity: RunActivity[]) {
  const children = new Map<string, Child>();
  activity.forEach(({ item }, step) => {
    if (item.kind !== "subagent" || item.action === "define") return;
    for (const agent of item.agents) {
      if (!agent.id) continue;
      const previous = children.get(agent.id);
      const hasAnswer = !!childAnswer(agent);
      if (!previous && item.action !== "invoke" && !agent.status && !hasAnswer)
        continue;
      // A continuation has its own outcome. A wait or close can still link
      // back to the last report, but new work must not inherit that success.
      const last = item.action === "manage" ? previous : undefined;
      children.set(agent.id, {
        name: previous?.name ?? agent.role,
        status: agent.status ?? last?.status,
        step,
        report: hasAnswer ? step : last?.report,
      });
    }
  });
  return children;
}

interface Props {
  activity: RunActivity[];
  isLive: boolean;
  prefix: string;
}

/** A route to a child's report even after many steps from the parent. */
export function ChildIndex({ activity, isLive, prefix }: Props) {
  const children = childrenOf(activity);
  if (!children.size) return null;
  const counts = new Map<string, number>();
  for (const { name } of children.values())
    counts.set(name, (counts.get(name) ?? 0) + 1);
  return (
    <ul className="child-index" aria-label="Subagents">
      {[...children].map(([id, { name, status, step, report }]) => {
        const end = endOfSubagent(status);
        const label =
          !isLive && end.color === "cmd-wait"
            ? "Unconfirmed"
            : (end.word ?? (report === undefined ? "Unknown" : "Result"));
        return (
          <li key={id}>
            <button
              type="button"
              title={id}
              onClick={() => {
                const target = document.getElementById(
                  prefix + (report ?? step),
                );
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: "center" });
              }}
            >
              <span>
                {name}
                {counts.get(name)! > 1 && " · " + id.slice(-6)}
              </span>
              <span>{label}</span>
              <IconChevron size={12} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
