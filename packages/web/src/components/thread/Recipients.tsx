import type { Participant } from "../../contract";
import { driverOf, roleOf } from "../../../../proxy/src/access-options.js";
import { everyoneOptions } from "../../transforms/recipients";
import { joinNames } from "../../utils/agents";
import { IconUsers } from "../Icons";
import { AgentDot } from "../ui/AgentName";
import { Select } from "../ui/Select";

const NOBODY = "nobody";
const EVERYONE = "everyone";
const PARALLEL = "parallel";

interface Props {
  agents: Participant[];
  /** IDs of the agents that will answer. */
  value: string[];
  parallel?: boolean;
  onChange: (ids: string[], parallel?: boolean) => void;
  /** Agents join in by themselves. */
  isOpen?: boolean;
}

/** Shows who answers the next message. A single agent leaves no choice. */
export function Recipients({
  agents,
  value,
  onChange,
  isOpen,
  parallel,
}: Props) {
  if (agents.length < 2) return null;
  const chosen = agents.filter(({ id }) => value.includes(id));
  const only = chosen.length === 1 ? chosen[0] : undefined;
  const driver = driverOf(agents);
  const nobody = isOpen
    ? {
        value: NOBODY,
        label: "Whoever wants to",
        note: driver ? "Let the team choose" : "The highest number speaks",
      }
    : { value: NOBODY, label: "Nobody", note: "Only a note" };
  return (
    <Select
      label="Who answers"
      title="Who answers"
      icon={
        only ? (
          <AgentDot adapterId={only.agent?.adapterId} />
        ) : (
          <IconUsers size={12} />
        )
      }
      options={[
        ...(isOpen ? [nobody] : []),
        ...agents.map(({ id, name }) => ({
          value: id,
          label: name,
          note:
            driver && (roleOf(id, driver) === "driver" ? "Driver" : "Reviewer"),
        })),
        ...everyoneOptions,
        ...(isOpen ? [] : [nobody]),
      ]}
      value={
        chosen.length === 0
          ? NOBODY
          : chosen.length === agents.length
            ? parallel
              ? PARALLEL
              : EVERYONE
            : (only?.id ?? "")
      }
      // Some of them, by "@name" in the text.
      placeholder={joinNames(chosen.map(({ name }) => name))}
      onChange={(choice) => {
        if (choice === NOBODY) onChange([]);
        else if (choice === EVERYONE || choice === PARALLEL)
          onChange(
            agents.map(({ id }) => id),
            choice === PARALLEL,
          );
        else onChange([choice]);
      }}
    />
  );
}
