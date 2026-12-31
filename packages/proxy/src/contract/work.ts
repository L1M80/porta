/** What the human shares on a thread's task board. */
export interface TaskFields {
  title: string;
  description?: string;
  /** Groups subtasks. Automatic goal work also waits for them before integration. */
  parentId?: string;
  dependsOn: string[];
  driverId?: string;
  reviewerId?: string;
  /** Project-relative files or directories reserved during a Driver run. */
  paths: string[];
}

export interface WorkTask extends TaskFields {
  id: string;
  /** The human explicitly reassigned this goal task. */
  fixedAssignment?: boolean;
  /** Set only by the team planning this particular human goal. */
  goalMessageId?: string;
  /** Driver's report awaiting an independent review of this revision. */
  reviewOf?: string;
  /** Changes on edit and when a run claims this task. */
  revision: number;
  done: boolean;
}

export interface TaskRef {
  id: string;
  revision: number;
}

/** POST /api/threads/:id/tasks */
export type TaskRequest =
  | { action: "create"; fields: TaskFields; clientTaskId?: string }
  | ({ action: "edit"; fields: TaskFields } & TaskRef)
  | ({ action: "finish" } & TaskRef)
  | ({ action: "reopen" } & TaskRef)
  | ({ action: "remove" } & TaskRef);

/** POST /api/threads/:id/tasks/start. The text is a regular human message. */
export interface StartTaskRequest extends TaskRef {
  role: "driver" | "reviewer";
  participantId: string;
  text: string;
  clientMessageId: string;
}

/** A run's final answer, a file change, or a child result in an activity item. */
export interface ArtifactSource {
  runId: string;
  itemId?: string;
  childId?: string;
  agentIndex?: number;
}

export interface PinArtifactRequest extends ArtifactSource {
  taskId?: string;
  /** Alternatively create and pin to a new task in a single transaction. */
  newTask?: string;
}

/** A bookmark. Large answers and patches stay at their source. */
export interface Artifact extends ArtifactSource {
  taskId?: string;
  participantId: string;
  id: string;
  kind: "answer" | "file" | "child";
  title: string;
}
