import type { CommandItem, TranscriptItem } from "../contract";
import type { ChatMessage } from "../types";

/**
 * Turns a window of an agent's transcript into chat messages. `offset` is the
 * position of the first item in the whole transcript.
 */
export function itemsToMessages(
  items: TranscriptItem[],
  offset: number,
): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const commands = new Map<string, ChatMessage & { item: CommandItem }>();

  items.forEach((item, index) => {
    const stepIndex = offset + index;

    switch (item.kind) {
      case "user_message":
        if (item.text.trim() || item.attachments?.length) {
          messages.push({
            role: "user",
            content: item.text,
            stepIndex,
            attachments: item.attachments,
            optimisticId: item.clientMessageId,
          });
        }
        break;

      case "agent_message":
        if (item.text.trim() || item.reasoning?.trim()) {
          messages.push({
            role: "assistant",
            content: item.text,
            stepIndex,
            thinking: item.reasoning,
            thinkingDuration: item.reasoningDuration,
          });
        }
        break;

      case "tool": {
        const previous = messages.at(-1);
        if (previous?.role === "system" && !previous.item) {
          previous.content += `\n${item.summary}`;
        } else {
          messages.push({
            role: "system",
            content: item.summary,
            stepIndex,
            icon: item.category,
          });
        }
        break;
      }

      case "command": {
        const message = {
          role: "system" as const,
          content: "",
          stepIndex,
          item,
        };
        messages.push(message);
        if (item.commandId) commands.set(item.commandId, message);
        break;
      }

      case "command_output": {
        const command = commands.get(item.commandId);
        if (command) command.item = { ...command.item, output: item.output };
        break;
      }

      case "approval":
      case "file_change":
      case "subagent":
        messages.push({ role: "system", content: "", stepIndex, item });
        break;
    }
  });

  return messages;
}
