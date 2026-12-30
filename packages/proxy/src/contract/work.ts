/** What the human shares on a thread's task board. */
export interface TaskFields {
  title: string;
  description?: string;
  /** Breakdown only. Only dependsOn edges determine start order. */
  parentId?: string;
  dependsOn: string[];
  driverId?: string;
  reviewerId?: string;
  /** Project-relative files or directories reserved during a Driver run. */
  paths: string[];
}

export interface WorkTask extends TaskFields {
  id: string;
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
