import type { CommandItem, TranscriptItem } from "../contract";
import type { CardItem, ChatEntry, ChatStep } from "../types";

/**
 * Turns a window of an agent's transcript into the entries of a chat. `offset`
 * is the position of the first item in the whole transcript.
 */
export function itemsToMessages(
  items: TranscriptItem[],
  offset: number,
): ChatEntry[] {
  const entries: ChatEntry[] = [];
  const commands = new Map<string, ChatStep & { item: CommandItem }>();

  /** The agent goes on, so the error before has not ended its turn. */
  const forgetError = () => {
    const last = entries.at(-1);
    if (last?.role === "system" && last.item.kind === "error") entries.pop();
  };

  items.forEach((item, index) => {
    const place = { stepIndex: offset + index, createdAt: item.createdAt };
    const show = <T extends CardItem>(card: T) => {
      forgetError();
      const step = { ...place, role: "system" as const, item: card };
      entries.push(step);
      return step;
    };

    switch (item.kind) {
      case "user_message": {
        const { text: content, attachments } = item;
        if (content.trim() || attachments?.length) {
          entries.push({ ...place, role: "user", content, attachments });
        }
        break;
      }

      case "agent_message":
        if (item.reasoning?.trim()) show(item);
        if (item.text.trim()) {
          forgetError();
          entries.push({ ...place, role: "assistant", content: item.text });
        }
        if (item.error) show({ kind: "error", message: item.error });
        break;

      case "tool": {
        forgetError();
        const last = entries.at(-1);
        if (last?.role === "system" && last.item.kind === "tools") {
          last.item.calls.push(item);
        } else {
          show({ kind: "tools", calls: [item] });
        }
        break;
      }

      case "command": {
        const step = show(item);
        if (item.commandId) commands.set(item.commandId, step);
        break;
      }

      case "command_output": {
        const step = commands.get(item.commandId);
        if (step) step.item = { ...step.item, output: item.output };
        break;
      }

      case "approval":
      case "error":
      case "file_change":
      case "subagent":
        show(item);
        break;
    }
  });

  return entries;
}
