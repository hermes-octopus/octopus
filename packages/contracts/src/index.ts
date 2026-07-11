export const BACKEND_KINDS = ["opencode", "openwork"] as const;
export type BackendKind = (typeof BACKEND_KINDS)[number];

export const TASK_SCOPES = [
  "tasks:create",
  "tasks:read",
  "tasks:refresh",
  "tasks:cancel",
  "tasks:approve",
] as const;
export type TaskScope = (typeof TASK_SCOPES)[number];

export const TASK_STATUSES = [
  "queued",
  "dispatching",
  "running",
  "awaiting_approval",
  "resolving_approval",
  "cancelling",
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

export class ContractValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContractValidationError";
  }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ContractValidationError(`${label} must be an object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new ContractValidationError(`${label} must be a plain object.`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownFields(
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(value).find((key) => !allowedSet.has(key));
  if (unknown) throw new ContractValidationError(`${label} contains unknown field: ${unknown}`);
}

function boundedString(value: unknown, label: string, maximum: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ContractValidationError(`${label} must be a non-empty string.`);
  }
  if (value.length > maximum) {
    throw new ContractValidationError(`${label} must not exceed ${maximum} characters.`);
  }
  return value;
}

function validateJsonValue(value: unknown, label: string): asserts value is JsonValue {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    nodes += 1;
    if (nodes > 2_000) throw new ContractValidationError(`${label} is too complex.`);
    if (current.depth > 16) throw new ContractValidationError(`${label} is too deeply nested.`);
    if (
      current.value === null
      || typeof current.value === "string"
      || typeof current.value === "boolean"
    ) {
      if (typeof current.value === "string" && current.value.length > 16_384) {
        throw new ContractValidationError(`${label} contains an oversized string.`);
      }
      continue;
    }
    if (typeof current.value === "number") {
      if (!Number.isFinite(current.value)) {
        throw new ContractValidationError(`${label} contains a non-finite number.`);
      }
      continue;
    }
    if (Array.isArray(current.value)) {
      if (current.value.length > 256) {
        throw new ContractValidationError(`${label} contains an oversized array.`);
      }
      for (const item of current.value) pending.push({ value: item, depth: current.depth + 1 });
      continue;
    }
    const object = record(current.value, label);
    const entries = Object.entries(object);
    if (entries.length > 128) {
      throw new ContractValidationError(`${label} contains too many object fields.`);
    }
    for (const [key, item] of entries) {
      if (key.length > 256) throw new ContractValidationError(`${label} contains an oversized key.`);
      pending.push({ value: item, depth: current.depth + 1 });
    }
  }
}

export interface TaskRequest {
  backend: BackendKind;
  objective: string;
  workspace: string;
  title?: string;
  acceptanceCriteria?: string[];
  context?: Record<string, JsonValue>;
}

export interface TaskActor {
  id: string;
  workspaceRoots: string[];
  scopes: TaskScope[];
}

export function parseTaskRequest(value: unknown): TaskRequest {
  const input = record(value, "Task request");
  rejectUnknownFields(
    input,
    ["backend", "objective", "workspace", "title", "acceptanceCriteria", "context"],
    "Task request",
  );
  if (typeof input.backend !== "string" || !BACKEND_KINDS.includes(input.backend as BackendKind)) {
    throw new ContractValidationError("Task backend is unsupported.");
  }
  const request: TaskRequest = {
    backend: input.backend as BackendKind,
    objective: boundedString(input.objective, "Task objective", 20_000),
    workspace: boundedString(input.workspace, "Task workspace", 4_096),
  };
  if (input.title !== undefined) request.title = boundedString(input.title, "Task title", 200);
  if (input.acceptanceCriteria !== undefined) {
    if (!Array.isArray(input.acceptanceCriteria) || input.acceptanceCriteria.length > 50) {
      throw new ContractValidationError("Task acceptance criteria must be an array of at most 50 items.");
    }
    request.acceptanceCriteria = input.acceptanceCriteria.map((item, index) =>
      boundedString(item, `Acceptance criterion ${index}`, 1_000));
  }
  if (input.context !== undefined) {
    const context = record(input.context, "Task context");
    validateJsonValue(context, "Task context");
    request.context = context as Record<string, JsonValue>;
  }
  return request;
}

export interface BackendTaskHandle {
  backendTaskId: string;
  reviewUrl?: string;
  metadata?: Record<string, JsonValue>;
}

export interface BackendStartContext {
  taskId: string;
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
}

export function parseApprovalDecision(value: unknown): ApprovalDecision {
  const input = record(value, "Approval decision");
  rejectUnknownFields(input, ["decision", "scope"], "Approval decision");
  if (input.decision !== "approve" && input.decision !== "reject") {
    throw new ContractValidationError("Approval decision must be approve or reject.");
  }
  if (input.scope !== "once" && input.scope !== "session") {
    throw new ContractValidationError("Approval scope must be once or session.");
  }
  const decision: ApprovalDecision = { decision: input.decision, scope: input.scope };
  return decision;
}

export interface TaskSnapshot {
  id: string;
  ownerId: string;
  workspaceIdentity: {
    device: string;
    inode: string;
  };
  request: TaskRequest;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  handle?: BackendTaskHandle;
  activeApproval?: ApprovalRequest;
  pendingApprovalDecision?: {
    approvalId: string;
    decision: ApprovalDecision["decision"];
    scope: ApprovalDecision["scope"];
    actorId: string;
  };
  artifacts: TaskArtifact[];
  lastMessage?: string;
  error?: string;
  revision: number;
  idempotencyKey?: string;
  requestFingerprint?: string;
}

export interface TaskEvent {
  id: string;
  taskId: string;
  actorId: string;
  type: TaskEventType;
  timestamp: string;
  message?: string;
  data?: Record<string, JsonValue>;
}

export interface PageOptions {
  cursor?: string;
  limit?: number;
}

export interface TaskEventPage {
  items: TaskEvent[];
  nextCursor?: string;
}

function validTimestamp(value: unknown, label: string): string {
  const timestamp = boundedString(value, label, 100);
  if (!Number.isFinite(Date.parse(timestamp))) {
    throw new ContractValidationError(`${label} must be a valid timestamp.`);
  }
  return timestamp;
}

function validateArtifact(value: unknown): void {
  const artifact = record(value, "Task artifact");
  rejectUnknownFields(
    artifact,
    ["id", "kind", "title", "uri", "mediaType", "checksum", "data"],
    "Task artifact",
  );
  boundedString(artifact.id, "Task artifact ID", 500);
  boundedString(artifact.title, "Task artifact title", 1_000);
  if (
    typeof artifact.kind !== "string"
    || !["diff", "file", "test-report", "log", "summary", "review-link"].includes(artifact.kind)
  ) {
    throw new ContractValidationError("Task artifact kind is invalid.");
  }
  if (artifact.uri !== undefined) {
    const rawUri = boundedString(artifact.uri, "Task artifact URI", 4_096);
    let uri: URL;
    try {
      uri = new URL(rawUri);
    } catch {
      throw new ContractValidationError("Task artifact URI is invalid.");
    }
    if (uri.protocol !== "https:" && uri.protocol !== "http:") {
      throw new ContractValidationError("Task artifact URI scheme is unsafe.");
    }
  } else if (artifact.kind === "review-link") {
    throw new ContractValidationError("Review-link task artifact requires a URI.");
  }
  if (
    artifact.mediaType !== undefined
    && (
      typeof artifact.mediaType !== "string"
      || artifact.mediaType.length > 200
      || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+(?:\s*;\s*[A-Za-z0-9!#$&^_.+-]+=[A-Za-z0-9!#$&^_.+"-]+)*$/.test(artifact.mediaType)
    )
  ) {
    throw new ContractValidationError("Task artifact media type is unsafe.");
  }
  if (
    artifact.checksum !== undefined
    && (typeof artifact.checksum !== "string" || !/^[A-Za-z0-9:_-]{8,200}$/.test(artifact.checksum))
  ) {
    throw new ContractValidationError("Task artifact checksum is invalid.");
  }
  if (artifact.data !== undefined) validateJsonValue(artifact.data, "Task artifact data");
}

export function parseTaskSnapshot(value: unknown): TaskSnapshot {
  const input = record(value, "Task snapshot");
  rejectUnknownFields(input, [
    "id", "ownerId", "workspaceIdentity", "request", "status", "createdAt", "updatedAt",
    "handle", "activeApproval", "pendingApprovalDecision", "artifacts", "lastMessage", "error", "revision",
    "idempotencyKey", "requestFingerprint",
  ], "Task snapshot");
  if (typeof input.id !== "string" || !/^task_[A-Za-z0-9_-]{1,200}$/.test(input.id)) {
    throw new ContractValidationError("Invalid task snapshot ID.");
  }
  const ownerId = boundedString(input.ownerId, "Task owner", 200);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(ownerId)) {
    throw new ContractValidationError("Task owner ID is invalid.");
  }
  const workspaceIdentity = record(input.workspaceIdentity, "Workspace identity");
  rejectUnknownFields(workspaceIdentity, ["device", "inode"], "Workspace identity");
  if (
    typeof workspaceIdentity.device !== "string"
    || !/^\d{1,40}$/.test(workspaceIdentity.device)
    || typeof workspaceIdentity.inode !== "string"
    || !/^\d{1,40}$/.test(workspaceIdentity.inode)
  ) {
    throw new ContractValidationError("Invalid task snapshot workspace identity.");
  }
  if (typeof input.status !== "string" || !TASK_STATUSES.includes(input.status as TaskStatus)) {
    throw new ContractValidationError("Invalid task snapshot status.");
  }
  if (!Number.isSafeInteger(input.revision) || Number(input.revision) < 0) {
    throw new ContractValidationError("Invalid task snapshot revision.");
  }
  if (!Array.isArray(input.artifacts) || input.artifacts.length > 200) {
    throw new ContractValidationError("Invalid task snapshot artifacts.");
  }
  for (const artifact of input.artifacts) validateArtifact(artifact);
  if (input.lastMessage !== undefined) boundedString(input.lastMessage, "Task message", 10_000);
  if (input.error !== undefined) boundedString(input.error, "Task error", 10_000);
  if (input.handle !== undefined) {
    const handle = record(input.handle, "Backend task handle");
    rejectUnknownFields(handle, ["backendTaskId", "reviewUrl", "metadata"], "Backend task handle");
    if (
      typeof handle.backendTaskId !== "string"
      || handle.backendTaskId.length < 1
      || handle.backendTaskId.length > 500
    ) {
      throw new ContractValidationError("Invalid backend task handle.");
    }
    if (handle.reviewUrl !== undefined) {
      const rawReviewUrl = boundedString(handle.reviewUrl, "Backend review URL", 4_096);
      let reviewUrl: URL;
      try {
        reviewUrl = new URL(rawReviewUrl);
      } catch {
        throw new ContractValidationError("Backend review URL is invalid.");
      }
      if (reviewUrl.protocol !== "https:" && reviewUrl.protocol !== "http:") {
        throw new ContractValidationError("Backend review URL scheme is unsafe.");
      }
    }
    if (handle.metadata !== undefined) {
      validateJsonValue(record(handle.metadata, "Backend task metadata"), "Backend task metadata");
    }
  }
  if (input.activeApproval !== undefined) {
    const approval = record(input.activeApproval, "Active approval");
    rejectUnknownFields(
      approval,
      ["id", "taskId", "backendRequestId", "title", "description", "category", "metadata", "createdAt"],
      "Active approval",
    );
    for (const field of ["id", "taskId", "backendRequestId", "title", "createdAt"] as const) {
      if (typeof approval[field] !== "string" || approval[field].length < 1 || approval[field].length > 1_000) {
        throw new ContractValidationError("Invalid active approval.");
      }
    }
    if (approval.taskId !== input.id) throw new ContractValidationError("Approval task identity mismatch.");
    validTimestamp(approval.createdAt, "Approval creation time");
    if (
      approval.description !== undefined
      && (typeof approval.description !== "string" || approval.description.length > 10_000)
    ) {
      throw new ContractValidationError("Approval description is invalid.");
    }
    if (
      approval.category !== undefined
      && (typeof approval.category !== "string" || approval.category.length > 200)
    ) {
      throw new ContractValidationError("Approval category is invalid.");
    }
    if (approval.metadata !== undefined) {
      validateJsonValue(record(approval.metadata, "Approval metadata"), "Approval metadata");
    }
  }
  if (input.pendingApprovalDecision !== undefined) {
    const pending = record(input.pendingApprovalDecision, "Pending approval decision");
    rejectUnknownFields(
      pending,
      ["approvalId", "decision", "scope", "actorId"],
      "Pending approval decision",
    );
    if (
      typeof pending.approvalId !== "string"
      || pending.approvalId.length < 1
      || pending.approvalId.length > 500
      || (pending.decision !== "approve" && pending.decision !== "reject")
      || (pending.scope !== "once" && pending.scope !== "session")
      || typeof pending.actorId !== "string"
      || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(pending.actorId)
    ) {
      throw new ContractValidationError("Invalid pending approval decision.");
    }
  }
  if (input.idempotencyKey !== undefined) {
    if (typeof input.idempotencyKey !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{15,199}$/.test(input.idempotencyKey)) {
      throw new ContractValidationError("Invalid task idempotency key.");
    }
    if (typeof input.requestFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(input.requestFingerprint)) {
      throw new ContractValidationError("Invalid task request fingerprint.");
    }
  } else if (input.requestFingerprint !== undefined) {
    throw new ContractValidationError("Task request fingerprint has no idempotency key.");
  }
  if (
    input.status === "resolving_approval"
    && (input.activeApproval === undefined || input.pendingApprovalDecision === undefined)
  ) {
    throw new ContractValidationError(
      "Approval state is invalid: resolving approval requires an active approval and persisted decision.",
    );
  }
  if (input.pendingApprovalDecision !== undefined && input.status !== "resolving_approval") {
    throw new ContractValidationError(
      "Approval state is invalid: a pending decision requires resolving_approval status.",
    );
  }
  if (
    (input.status === "succeeded" || input.status === "failed" || input.status === "cancelled")
    && (input.activeApproval !== undefined || input.pendingApprovalDecision !== undefined)
  ) {
    throw new ContractValidationError("Approval state is invalid for a terminal task.");
  }
  const parsed = structuredClone(input) as unknown as TaskSnapshot;
  parsed.ownerId = ownerId;
  parsed.request = parseTaskRequest(input.request);
  parsed.createdAt = validTimestamp(input.createdAt, "Task creation time");
  parsed.updatedAt = validTimestamp(input.updatedAt, "Task update time");
  return parsed;
}

export function parseTaskEvent(value: unknown): TaskEvent {
  const input = record(value, "Task event");
  rejectUnknownFields(input, ["id", "taskId", "actorId", "type", "timestamp", "message", "data"], "Task event");
  if (typeof input.id !== "string" || !/^evt_[A-Za-z0-9_-]{1,200}$/.test(input.id)) {
    throw new ContractValidationError("Invalid task event ID.");
  }
  if (typeof input.taskId !== "string" || !/^task_[A-Za-z0-9_-]{1,200}$/.test(input.taskId)) {
    throw new ContractValidationError("Invalid task event task ID.");
  }
  if (typeof input.type !== "string" || !TASK_EVENT_TYPES.includes(input.type as TaskEventType)) {
    throw new ContractValidationError("Invalid task event type.");
  }
  const actorId = boundedString(input.actorId, "Task event actor", 200);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(actorId)) {
    throw new ContractValidationError("Task event actor ID is invalid.");
  }
  validTimestamp(input.timestamp, "Task event timestamp");
  if (input.message !== undefined) boundedString(input.message, "Task event message", 10_000);
  if (input.data !== undefined) validateJsonValue(record(input.data, "Task event data"), "Task event data");
  return structuredClone(input) as unknown as TaskEvent;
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
  start(request: TaskRequest, context: BackendStartContext): Promise<BackendTaskHandle>;
  recover?(
    request: TaskRequest,
    context: BackendStartContext,
  ): Promise<BackendTaskHandle | undefined>;
  refresh(task: TaskSnapshot): Promise<BackendRefreshResult>;
  cancel(task: TaskSnapshot): Promise<void>;
  respondToApproval?(task: TaskSnapshot, decision: ApprovalDecision): Promise<void>;
}

export interface TaskStore {
  createTask(task: TaskSnapshot, events: TaskEvent[]): Promise<void>;
  updateTask(task: TaskSnapshot, expectedRevision: number, events: TaskEvent[]): Promise<boolean>;
  tryAcquireTaskLease(
    taskId: string,
    holderId: string,
    acquiredAtMs: number,
    expiresAtMs: number,
  ): Promise<boolean>;
  releaseTaskLease(taskId: string, holderId: string): Promise<void>;
  findTaskByIdempotency(ownerId: string, idempotencyKey: string): Promise<TaskSnapshot | undefined>;
  getTask(taskId: string): Promise<TaskSnapshot | undefined>;
  listTasks(ownerId: string, limit: number): Promise<TaskSnapshot[]>;
  listEvents(taskId: string, options: { cursor?: string; limit: number }): Promise<TaskEventPage>;
}

export function isTerminalStatus(status: TaskStatus): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}
