/** What becomes of subagents, apart from the calls about them. */

import type { ItemStatus, SubagentItem } from "../contract/index.js";

const UNDER_WAY = new Set<ItemStatus | undefined>(["pending", "running"]);

/** Whether more is to come from a subagent with this status. */
export const isUnderWay = (status: ItemStatus | undefined): boolean =>
  UNDER_WAY.has(status);

/**
 * The item once nothing more comes from its subagents. Leave out the status
 * when nobody knows how they ended. Then it is missing there as well.
 */
export function endSubagents(
  item: SubagentItem,
  status?: ItemStatus,
): SubagentItem {
  if (!item.agents.some((agent) => isUnderWay(agent.status))) return item;
  return {
    ...item,
    agents: item.agents.map((agent) =>
      isUnderWay(agent.status) ? { ...agent, status } : agent,
    ),
  };
}
