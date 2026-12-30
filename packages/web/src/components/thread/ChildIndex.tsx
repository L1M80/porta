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
      if (
        !previous &&
        item.action !== "invoke" &&
        !agent.status &&
        !childAnswer(agent)
      )
        continue;
      children.set(agent.id, {
        name: previous?.name ?? agent.role,
        status: agent.status ?? previous?.status,
        step,
        report: childAnswer(agent) ? step : previous?.report,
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
              onClick={() => {
                const target = document.getElementById(
                  prefix + (report ?? step),
                );
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: "center" });
              }}
            >
              <span>{name}</span>
              <span>{label}</span>
              <IconChevron size={12} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
