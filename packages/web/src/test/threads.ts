/** Building blocks for tests of shared threads. */

import type {
  AccessOption,
  AgentModels,
  EnvironmentInfo,
  Message,
  Participant,
  Run,
  ThreadApproval,
  ThreadSnapshot,
} from "../contract";

export const at = (minute: number) =>
  `2026-01-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

export const human: Participant = {
  id: "human",
  kind: "human",
  name: "You",
  handle: "you",
  joinedAt: at(0),
};

export const agent = (
  id: string,
  more: Partial<Participant> = {},
): Participant => ({
  id,
  kind: "agent",
  name: id,
  handle: id,
  joinedAt: at(0),
  agent: { environmentId: "local", adapterId: id, access: "ask" },
  ...more,
});

export const message = (
  id: string,
  seq: number,
  more: Partial<Message> = {},
): Message => ({
  id,
  seq,
  authorId: "human",
  text: id,
  createdAt: at(seq),
  to: [],
  audience: ["codex", "claude"],
  status: "complete",
  ...more,
});

export const run = (id: string, more: Partial<Run> = {}): Run => ({
  id,
  participantId: "codex",
  status: "running",
  triggerId: "m1",
  automatic: false,
  access: "ask",
  messageIds: [],
  createdAt: at(1),
  ...more,
});

/** An agent asks whether it may run a command. */
export const approval = (
  more: Partial<ThreadApproval> = {},
): ThreadApproval => ({
  id: "a1",
  runId: "r1",
  participantId: "codex",
  status: "pending",
  requestedAt: at(1),
  request: {
    id: "native-1",
    kind: "command",
    title: "Run this command?",
    subject: "make deploy",
    options: [
      { id: "deny", intent: "deny", label: "Reject" },
      { id: "allow", intent: "allow", label: "Approve" },
    ],
  },
  ...more,
});

export const snapshot = (
  more: Partial<ThreadSnapshot> = {},
): ThreadSnapshot => ({
  thread: {
    id: "th_1",
    title: "Cache",
    project: { name: "porta", path: "/work/porta" },
    createdAt: at(0),
    updatedAt: at(0),
    participants: [human, agent("codex"), agent("claude")],
  },
  seq: 10,
  messages: [message("m1", 5)],
  hasMoreMessages: false,
  runs: [],
  approvals: [],
  activity: [],
  drafts: [],
  ...more,
});

/** What each agent of `environment` offers. */
export const ACCESS_LEVELS: AccessOption[] = [
  { level: "ask", name: "Ask first", description: "Before any change" },
  { level: "edit", name: "Edit files", description: "Without asking" },
  { level: "full", name: "Full access", description: "Everything" },
];
export const MODELS: AgentModels = {
  models: [
    { id: "large", name: "Large 2", description: "For complex work" },
    { id: "small", name: "Small 2" },
  ],
  usual: "small",
};

/** A machine with the agents of `snapshot`, both ready. */
export const environment = (
  more: Partial<EnvironmentInfo> = {},
): EnvironmentInfo => ({
  id: "local",
  name: "desktop",
  kind: "local",
  connected: true,
  agents: ["codex", "claude"].map((id) => ({
    adapterId: id,
    name: id,
    handle: id,
    state: "ready",
    capabilities: {
      newSessions: true,
      searchContent: true,
      accessLevels: ACCESS_LEVELS,
    },
  })),
  ...more,
});
