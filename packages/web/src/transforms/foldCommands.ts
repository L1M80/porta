/** Makes a long list of steps short, without leaving anything out. */

import type { CommandItem } from "../contract";
import type { ChatEntry, ChatStep } from "../types";
import { endOfCommand } from "./stepEnd";

export type CommandStep = ChatStep & { item: CommandItem };

/** With fewer, one line for all of them would hardly be shorter. */
const MIN_COMMANDS = 3;

/** The reader has to see at once what failed, what goes on and what waits. */
function hasWorked(entry: ChatEntry): entry is CommandStep {
  if (entry.role !== "system" || entry.item.kind !== "command") return false;
  const { status = "done" } = entry.item;
  return status === "done" && endOfCommand(entry.item).color !== "cmd-fail";
}

/** Puts commands in a row that have simply worked into a list of their own. */
export function foldCommands(
  entries: ChatEntry[],
): (ChatEntry | CommandStep[])[] {
  const rows: (ChatEntry | CommandStep[])[] = [];
  let inARow: CommandStep[] = [];
  const endRow = () => {
    if (inARow.length < MIN_COMMANDS) rows.push(...inARow);
    else rows.push(inARow);
    inARow = [];
  };
  for (const entry of entries) {
    if (hasWorked(entry)) {
      inARow.push(entry);
    } else {
      endRow();
      rows.push(entry);
    }
  }
  endRow();
  return rows;
}
