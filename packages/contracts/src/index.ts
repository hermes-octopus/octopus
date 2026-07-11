export const BACKEND_KINDS = ["opencode", "openwork"] as const;
export type BackendKind = (typeof BACKEND_KINDS)[number];

export const TASK_STATUSES = [
  "queued",
  "running",
  "awaiting_approval",
  "succeeded",
  "failed",
  "cancelled",
  "unknown",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_EVENT_TYPES = [
  "task.created",
  "task.started",
  "task.progress",
  "approval.requested",
  "approval.resolved",
  "artifact.created",
  "task.succeeded",
  "task.failed",
  "task.cancelled",
] as const;
export type TaskEventType = (typeof TASK_EVENT_TYPES)[number];

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface TaskRequest {
  backend: BackendKind;
  objective: string;
  workspace: string;
  title?: string;
  acceptanceCriteria?: string[];
  context?: Record<string, JsonValue>;
  requestedBy?: string;
}

export interface BackendTaskHandle {
  backendTaskId: string;
  reviewUrl?: string;
  metadata?: Record<string, JsonValue>;
}

export interface TaskArtifact {
  id: string;
  kind: "diff" | "file" | "test-report" | "log" | "summary" | "review-link";
  title: string;
  uri?: string;
  mediaType?: string;
  checksum?: string;
  data?: JsonValue;
}

export interface ApprovalRequest {
  id: string;
  taskId: string;
  backendRequestId: string;
  title: string;
  description?: string;
  category?: string;
  metadata?: Record<string, JsonValue>;
  createdAt: string;
}

export interface ApprovalDecision {
  decision: "approve" | "reject";
  scope: "once" | "session";
  decidedBy?: string;
  backendResponse?: string;
}

export interface TaskSnapshot {
  id: string;
  request: TaskRequest;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  handle?: BackendTaskHandle;
  activeApproval?: ApprovalRequest;
  artifacts: TaskArtifact[];
  lastMessage?: string;
  error?: string;
  revision: number;
}

export interface TaskEvent {
  id: string;
  taskId: string;
  type: TaskEventType;
  timestamp: string;
  message?: string;
  data?: Record<string, JsonValue>;
}

export interface BackendRefreshResult {
  status: TaskStatus;
  message?: string;
  approval?: Omit<ApprovalRequest, "taskId" | "createdAt">;
  artifacts?: TaskArtifact[];
  error?: string;
}

export interface ExecutionBackend {
  readonly kind: BackendKind;
  start(request: TaskRequest): Promise<BackendTaskHandle>;
  refresh(task: TaskSnapshot): Promise<BackendRefreshResult>;
  cancel(task: TaskSnapshot): Promise<void>;
  respondToApproval?(task: TaskSnapshot, decision: ApprovalDecision): Promise<void>;
}

export interface TaskStore {
  saveTask(task: TaskSnapshot): Promise<void>;
  getTask(taskId: string): Promise<TaskSnapshot | undefined>;
  listTasks(): Promise<TaskSnapshot[]>;
  appendEvent(event: TaskEvent): Promise<void>;
  listEvents(taskId: string): Promise<TaskEvent[]>;
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}
