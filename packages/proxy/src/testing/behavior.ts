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
