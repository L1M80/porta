import type { AgentScript } from "./scripted-adapter.js";

/** What a fake agent does with the next prompt. */
export type AgentBehavior =
  | { kind: "reply"; text: string }
  /** Runs a command without asking, then replies. */
  | { kind: "command"; command: string; output: string; text: string }
  /** Asks before running a command. Replies `allowed` or `denied`. */
  | { kind: "ask_command"; command: string; allowed: string; denied: string }
  /** Asks one question with two options. Replies with the chosen label, or "Skipped". */
  | { kind: "ask_question"; question: string; options: [string, string] }
  /** Writes `partial`, then works until it is stopped. */
  | { kind: "hang"; partial: string }
  /** The provider reports an error. */
  | { kind: "fail"; message: string }
  /** The agent's process disappears after writing `partial`. */
  | { kind: "crash"; partial: string };

/** Plays queued behaviors, one for each prompt. */
export const playBehaviors =
  (queue: AgentBehavior[]): AgentScript =>
  async ({ write, activity, ask, signal }) => {
    const behavior = queue.shift();
    if (!behavior) throw new Error("No behavior was queued.");
    switch (behavior.kind) {
      case "reply":
        write(behavior.text.slice(0, 5));
        write(behavior.text);
        return behavior.text;
      case "command": {
        const item = { kind: "command", command: behavior.command } as const;
        activity("c1", { ...item, status: "running" });
        activity("c1", {
          ...item,
          status: "done",
          output: behavior.output,
          exitCode: 0,
        });
        return behavior.text;
      }
      case "ask_command": {
        const response = await ask({
          id: "a1",
          kind: "command",
          title: "Run this command?",
          subject: behavior.command,
          options: [
            { id: "no", intent: "deny", label: "Deny" },
            { id: "yes", intent: "allow", label: "Allow" },
          ],
        });
        return "optionId" in response && response.optionId === "yes"
          ? behavior.allowed
          : behavior.denied;
      }
      case "ask_question": {
        const response = await ask({
          id: "q1",
          kind: "question",
          title: "Input requested",
          options: [{ id: "skip", intent: "deny", label: "Skip" }],
          questions: [
            {
              id: "q",
              text: behavior.question,
              options: behavior.options.map((label) => ({ id: label, label })),
              multiSelect: false,
              allowsText: false,
            },
          ],
        });
        return "answers" in response
          ? response.answers[0].optionIds[0]
          : "Skipped";
      }
      case "hang":
        write(behavior.partial);
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(new Error("canceled"))),
        );
      case "fail":
        throw new Error(behavior.message);
      case "crash":
        write(behavior.partial);
        throw new Error("The agent stopped unexpectedly.");
    }
  };
