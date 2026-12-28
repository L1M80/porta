/**
 * Requests that only the human can answer.
 *
 * An approval is never a chat message. It has its own endpoint, so nothing an
 * agent writes in a thread can answer one.
 */

export type ApprovalKind =
  "command" | "file_access" | "file_change" | "tool" | "question";

export interface ApprovalOption {
  /** Chosen by the adapter. Clients send it back unchanged. */
  id: string;
  intent: "allow" | "deny";
  label: string;
}

export interface ApprovalQuestionOption {
  id: string;
  label: string;
  description?: string;
  /** Choosing this option also asks for text, such as "Other". */
  allowsText?: boolean;
}

export interface ApprovalQuestion {
  id: string;
  text: string;
  /** Empty when the question only takes text. */
  options: ApprovalQuestionOption[];
  multiSelect: boolean;
  /** Text can be given without choosing an option. */
  allowsText: boolean;
  /** What the human has answered. Missing until then. */
  answer?: Omit<ApprovalAnswer, "questionId">;
}

export interface ApprovalRequest {
  /** Opaque to clients. */
  id: string;
  kind: ApprovalKind;
  /** What is being asked, such as "Allow write access to this path:". */
  title: string;
  /** The command, path, URL or tool the request is about. */
  subject?: string;
  /** The path leads to a folder. */
  isDirectory?: boolean;
  /** Why the agent asks, or what the provider added. */
  detail?: string;
  cwd?: string;
  /**
   * The buttons to offer, in this order. The last one that allows is the one to
   * suggest. A question has a single option, which skips it. Empty when the
   * request cannot be answered from Porta.
   */
  options: ApprovalOption[];
  /** Only for kind "question". */
  questions?: ApprovalQuestion[];
}

export interface ApprovalAnswer {
  questionId: string;
  optionIds: string[];
  text?: string;
}

/** One of the options, or an answer to every question. */
export type ApprovalResponse =
  { optionId: string } | { answers: ApprovalAnswer[] };
