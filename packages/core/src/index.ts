import {
  BACKEND_KINDS,
  isTerminalStatus,
  TASK_SCOPES,
  type ApprovalDecision,
  type ApprovalRequest,
  type BackendTaskHandle,
  type BackendRefreshResult,
  type ExecutionBackend,
  type JsonValue,
  type TaskArtifact,
  type TaskActor,
  type TaskEvent,
  type TaskEventPage,
  type PageOptions,
  type TaskEventType,
  type TaskRequest,
  type TaskSnapshot,
  type TaskScope,
  type TaskStatus,
  type TaskStore,
} from "@hermes-octopus/contracts";
import { realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

function now(): string {
  return new Date().toISOString();
}

function id(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${random}`;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

type TaskPatch = Partial<
  Omit<TaskSnapshot, "activeApproval" | "pendingApprovalDecision" | "error" | "lastMessage">
> & {
  activeApproval?: ApprovalRequest | undefined;
  pendingApprovalDecision?: TaskSnapshot["pendingApprovalDecision"] | undefined;
  error?: string | undefined;
  lastMessage?: string | undefined;
};

interface PendingEvent {
  type: TaskEventType;
  message?: string;
  data?: Record<string, JsonValue>;
}

function assertTaskRequest(request: TaskRequest): void {
  if (!BACKEND_KINDS.includes(request.backend)) {
    throw new Error(`Unsupported backend: ${String(request.backend)}`);
  }
  if (!request.objective.trim()) {
    throw new Error("Task objective is required.");
  }
  if (!request.workspace.trim()) {
    throw new Error("Task workspace is required.");
  }
}

function safeErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/(authorization|token|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .slice(0, 2_000);
}

function validateBackendRefreshResult(value: unknown): BackendRefreshResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid backend refresh result: expected an object.");
  }
  const input = value as Record<string, unknown>;
  const allowedStatuses: TaskStatus[] = [
    "running",
    "awaiting_approval",
    "succeeded",
    "failed",
    "cancelled",
    "unknown",
  ];
  if (!allowedStatuses.includes(input.status as TaskStatus)) {
    throw new Error("Invalid backend refresh result: unsupported status.");
  }
  const result: BackendRefreshResult = { status: input.status as TaskStatus };
  for (const field of ["message", "error"] as const) {
    const fieldValue = input[field];
    if (fieldValue !== undefined) {
      if (typeof fieldValue !== "string" || fieldValue.length > 10_000) {
        throw new Error(`Invalid backend refresh result: ${field} is invalid.`);
      }
      result[field] = fieldValue;
    }
  }
  if (input.approval !== undefined) {
    if (typeof input.approval !== "object" || input.approval === null || Array.isArray(input.approval)) {
      throw new Error("Invalid backend refresh result: approval is invalid.");
    }
    const approval = input.approval as Record<string, unknown>;
    for (const field of ["id", "backendRequestId", "title"] as const) {
      if (typeof approval[field] !== "string" || approval[field].length < 1 || approval[field].length > 500) {
        throw new Error("Invalid backend refresh result: approval correlation is invalid.");
      }
    }
    result.approval = {
      id: approval.id as string,
      backendRequestId: approval.backendRequestId as string,
      title: approval.title as string,
    };
    if (approval.description !== undefined) {
      if (typeof approval.description !== "string" || approval.description.length > 10_000) {
        throw new Error("Invalid backend refresh result: approval description is invalid.");
      }
      result.approval.description = approval.description;
    }
    if (approval.category !== undefined) {
      if (typeof approval.category !== "string" || approval.category.length > 200) {
        throw new Error("Invalid backend refresh result: approval category is invalid.");
      }
      result.approval.category = approval.category;
    }
  }
  if (input.artifacts !== undefined) {
    if (!Array.isArray(input.artifacts) || input.artifacts.length > 100) {
      throw new Error("Invalid backend refresh result: artifact count exceeds the limit.");
    }
    let serializedBytes = 0;
    result.artifacts = input.artifacts.map((rawArtifact) => {
      if (typeof rawArtifact !== "object" || rawArtifact === null || Array.isArray(rawArtifact)) {
        throw new Error("Invalid backend refresh result: artifact is invalid.");
      }
      let serialized: string;
      try {
        serialized = JSON.stringify(rawArtifact);
      } catch {
        throw new Error("Invalid backend refresh result: artifact is not serializable.");
      }
      serializedBytes += Buffer.byteLength(serialized);
      if (serializedBytes > 4 * 1_024 * 1_024) {
        throw new Error("Invalid backend refresh result: artifacts exceed the byte limit.");
      }
      const artifact = rawArtifact as Record<string, unknown>;
      if (
        typeof artifact.id !== "string"
        || artifact.id.length < 1
        || artifact.id.length > 500
        || typeof artifact.title !== "string"
        || artifact.title.length < 1
        || artifact.title.length > 1_000
        || !["diff", "file", "test-report", "log", "summary", "review-link"].includes(String(artifact.kind))
      ) {
        throw new Error("Invalid backend refresh result: artifact fields are invalid.");
      }
      if (artifact.uri !== undefined) {
        if (typeof artifact.uri !== "string" || artifact.uri.length > 4_096) {
          throw new Error("Invalid backend refresh result: artifact URI is invalid.");
        }
        let uri: URL;
        try {
          uri = new URL(artifact.uri);
        } catch {
          throw new Error("Invalid backend refresh result: artifact URI is invalid.");
        }
        if (uri.protocol !== "https:" && uri.protocol !== "http:") {
          throw new Error("Invalid backend refresh result: artifact URI scheme is unsafe.");
        }
      } else if (artifact.kind === "review-link") {
        throw new Error("Invalid backend refresh result: review-link artifact URI is required.");
      }
      if (
        artifact.mediaType !== undefined
        && (
          typeof artifact.mediaType !== "string"
          || artifact.mediaType.length > 200
          || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+(?:\s*;\s*[A-Za-z0-9!#$&^_.+-]+=[A-Za-z0-9!#$&^_.+"-]+)*$/.test(artifact.mediaType)
        )
      ) {
        throw new Error("Invalid backend refresh result: artifact media type is unsafe.");
      }
      if (
        artifact.checksum !== undefined
        && (typeof artifact.checksum !== "string" || !/^[A-Za-z0-9:_-]{8,200}$/.test(artifact.checksum))
      ) {
        throw new Error("Invalid backend refresh result: artifact checksum is invalid.");
      }
      return structuredClone(rawArtifact) as TaskArtifact;
    });
  }
  return result;
}

function validateBackendTaskHandle(value: unknown): BackendTaskHandle {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid backend task handle: expected an object.");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error("Invalid backend task handle: expected a plain object.");
  }
  const input = value as Record<string, unknown>;
  const unknown = Object.keys(input).find(
    (key) => !["backendTaskId", "reviewUrl", "metadata"].includes(key),
  );
  if (unknown) throw new Error(`Invalid backend task handle field: ${unknown}.`);
  if (
    typeof input.backendTaskId !== "string"
    || input.backendTaskId.length < 1
    || input.backendTaskId.length > 500
  ) {
    throw new Error("Invalid backend task handle: backend task ID is invalid.");
  }
  const handle: BackendTaskHandle = { backendTaskId: input.backendTaskId };
  if (input.reviewUrl !== undefined) {
    if (typeof input.reviewUrl !== "string" || input.reviewUrl.length > 4_096) {
      throw new Error("Invalid backend task handle: review URL is invalid.");
    }
    let reviewUrl: URL;
    try {
      reviewUrl = new URL(input.reviewUrl);
    } catch {
      throw new Error("Invalid backend task handle: review URL is invalid.");
    }
    if (reviewUrl.protocol !== "https:" && reviewUrl.protocol !== "http:") {
      throw new Error("Invalid backend task handle: review URL scheme is unsafe.");
    }
    handle.reviewUrl = reviewUrl.toString();
  }
  if (input.metadata !== undefined) {
    if (typeof input.metadata !== "object" || input.metadata === null || Array.isArray(input.metadata)) {
      throw new Error("Invalid backend task handle: metadata is invalid.");
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(input.metadata);
    } catch {
      throw new Error("Invalid backend task handle: metadata is not serializable.");
    }
    if (Buffer.byteLength(serialized) > 64 * 1_024) {
      throw new Error("Invalid backend task handle: metadata exceeds the byte limit.");
    }
    handle.metadata = JSON.parse(serialized) as Record<string, JsonValue>;
  }
  return handle;
}

export class TaskNotFoundError extends Error {
  constructor(taskId: string) {
    super(`Task not found: ${taskId}`);
    this.name = "TaskNotFoundError";
  }
}

export class BackendNotRegisteredError extends Error {
  constructor(kind: string) {
    super(`Execution backend is not registered: ${kind}`);
    this.name = "BackendNotRegisteredError";
  }
}

export class WorkspaceAuthorizationError extends Error {
  constructor(workspace: string) {
    super(`Workspace is not authorized for this identity: ${workspace}`);
    this.name = "WorkspaceAuthorizationError";
  }
}

export class TaskAuthorizationError extends Error {
  constructor(scope: TaskScope) {
    super(`Task actor is not authorized for required scope: ${scope}`);
    this.name = "TaskAuthorizationError";
  }
}

export class TaskIdempotencyConflictError extends Error {
  constructor() {
    super("Idempotency key was already used with a different task request.");
    this.name = "TaskIdempotencyConflictError";
  }
}

interface AuthorizedWorkspace {
  path: string;
  identity: TaskSnapshot["workspaceIdentity"];
}

async function authorizeWorkspace(actor: TaskActor, workspace: string): Promise<AuthorizedWorkspace> {
  if (!path.isAbsolute(workspace) || actor.workspaceRoots.length === 0) {
    throw new WorkspaceAuthorizationError(workspace);
  }
  let canonicalWorkspace: string;
  let workspaceStat;
  try {
    canonicalWorkspace = await realpath(workspace);
    workspaceStat = await stat(canonicalWorkspace, { bigint: true });
    if (!workspaceStat.isDirectory()) {
      throw new WorkspaceAuthorizationError(workspace);
    }
  } catch (error) {
    if (error instanceof WorkspaceAuthorizationError) throw error;
    throw new WorkspaceAuthorizationError(workspace);
  }

  for (const configuredRoot of actor.workspaceRoots) {
    if (!path.isAbsolute(configuredRoot)) continue;
    let canonicalRoot: string;
    try {
      canonicalRoot = await realpath(configuredRoot);
      if (!(await stat(canonicalRoot)).isDirectory()) continue;
    } catch {
      continue;
    }
    const relative = path.relative(canonicalRoot, canonicalWorkspace);
    if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
      return {
        path: canonicalWorkspace,
        identity: {
          device: workspaceStat.dev.toString(),
          inode: workspaceStat.ino.toString(),
        },
      };
    }
  }
  throw new WorkspaceAuthorizationError(workspace);
}

export class TaskService {
  readonly #store: TaskStore;
  readonly #backends = new Map<string, ExecutionBackend>();
  readonly #taskLocks = new Map<string, Promise<void>>();
  readonly #instanceId: string;
  readonly #leaseDurationMs: number;

  constructor(
    store: TaskStore,
    backends: ExecutionBackend[] = [],
    options: { instanceId?: string; leaseDurationMs?: number } = {},
  ) {
    this.#store = store;
    this.#instanceId = options.instanceId ?? id("worker");
    this.#leaseDurationMs = options.leaseDurationMs ?? 300_000;
    if (!/^[A-Za-z0-9._:-]{16,200}$/.test(this.#instanceId)) {
      throw new Error("Task service instance ID must contain 16 to 200 safe characters.");
    }
    if (
      !Number.isSafeInteger(this.#leaseDurationMs)
      || this.#leaseDurationMs < 30_000
      || this.#leaseDurationMs > 1_800_000
    ) {
      throw new Error("Task lease duration must be between 30 seconds and 30 minutes.");
    }
    for (const backend of backends) this.registerBackend(backend);
  }

  registerBackend(backend: ExecutionBackend): void {
    this.#backends.set(backend.kind, backend);
  }

  async createTask(
    actor: TaskActor,
    request: TaskRequest,
    options: { idempotencyKey?: string } = {},
  ): Promise<TaskSnapshot> {
    this.#assertScope(actor, "tasks:create");
    const idempotencyKey = options.idempotencyKey;
    if (
      idempotencyKey !== undefined
      && !/^[A-Za-z0-9][A-Za-z0-9._:-]{15,199}$/.test(idempotencyKey)
    ) {
      throw new Error("Idempotency key must contain 16 to 200 safe characters.");
    }
    if (idempotencyKey !== undefined) {
      return this.#withTaskLock(
        `idempotency:${actor.id}:${idempotencyKey}`,
        () => this.#createTaskOnce(actor, request, idempotencyKey),
      );
    }
    return this.#createTaskOnce(actor, request);
  }

  async #createTaskOnce(
    actor: TaskActor,
    request: TaskRequest,
    idempotencyKey?: string,
  ): Promise<TaskSnapshot> {
    assertTaskRequest(request);
    const authorizedWorkspace = await authorizeWorkspace(actor, request.workspace);
    request = { ...structuredClone(request), workspace: authorizedWorkspace.path };
    const requestFingerprint = createHash("sha256").update(canonicalJson(request)).digest("hex");
    if (idempotencyKey !== undefined) {
      const existing = await this.#store.findTaskByIdempotency(actor.id, idempotencyKey);
      if (existing) {
        if (existing.requestFingerprint !== requestFingerprint) {
          throw new TaskIdempotencyConflictError();
        }
        return existing;
      }
    }
    const timestamp = now();
    let task: TaskSnapshot = {
      id: id("task"),
      ownerId: actor.id,
      workspaceIdentity: authorizedWorkspace.identity,
      request: structuredClone(request),
      status: "dispatching",
      createdAt: timestamp,
      updatedAt: timestamp,
      artifacts: [],
      revision: 0,
    };
    if (idempotencyKey !== undefined) {
      task.idempotencyKey = idempotencyKey;
      task.requestFingerprint = requestFingerprint;
    }
    try {
      await this.#store.createTask(task, [
        this.#makeEvent(task.id, {
          type: "task.created",
          message: "Task accepted by Hermes Octopus.",
          data: { backend: request.backend, workspace: request.workspace },
        }, actor.id),
      ]);
    } catch (error) {
      if (idempotencyKey !== undefined) {
        const existing = await this.#store.findTaskByIdempotency(actor.id, idempotencyKey);
        if (existing) {
          if (existing.requestFingerprint !== requestFingerprint) {
            throw new TaskIdempotencyConflictError();
          }
          return existing;
        }
      }
      throw error;
    }

    const backend = this.#backends.get(request.backend);
    if (!backend) {
      const error = `Execution backend is not registered: ${request.backend}`;
      task = await this.#patch(
        task,
        {
          status: "failed",
          error,
          lastMessage: "Task routing failed before backend execution.",
        },
        [{ type: "task.failed", message: error }],
        actor.id,
      );
      return task;
    }

    return this.#withTaskLease(actor, task.id, () => this.#dispatchTask(actor, task, backend));
  }

  async getTask(actor: TaskActor, taskId: string): Promise<TaskSnapshot> {
    this.#assertScope(actor, "tasks:read");
    const task = await this.#store.getTask(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    this.#assertOwner(actor, task);
    return task;
  }

  async listTasks(
    actor: TaskActor,
    options: { limit?: number } = {},
  ): Promise<TaskSnapshot[]> {
    this.#assertScope(actor, "tasks:read");
    const limit = options.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new Error("Task list limit must be between 1 and 200.");
    }
    return this.#store.listTasks(actor.id, limit);
  }

  async listEvents(
    actor: TaskActor,
    taskId: string,
    options: PageOptions = {},
  ): Promise<TaskEventPage> {
    this.#assertScope(actor, "tasks:read");
    await this.getTask(actor, taskId);
    const limit = options.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new Error("Event page limit must be between 1 and 200.");
    }
    const storeOptions: { cursor?: string; limit: number } = { limit };
    if (options.cursor !== undefined) storeOptions.cursor = options.cursor;
    return this.#store.listEvents(taskId, storeOptions);
  }

  async refreshTask(actor: TaskActor, taskId: string): Promise<TaskSnapshot> {
    this.#assertScope(actor, "tasks:refresh");
    return this.#withTaskLock(
      taskId,
      () => this.#withTaskLease(actor, taskId, () => this.#refreshTaskUnlocked(actor, taskId)),
    );
  }

  async #refreshTaskUnlocked(actor: TaskActor, taskId: string): Promise<TaskSnapshot> {
    let task = await this.getTask(actor, taskId);
    if (isTerminalStatus(task.status)) return task;
    if (task.status === "cancelling") return this.#cancelTaskUnlocked(actor, taskId);
    if (task.status === "resolving_approval") return task;
    if (!task.handle) {
      if (task.status !== "dispatching") return task;
      return this.#dispatchTask(actor, task, this.#backendFor(task));
    }

    await this.#authorizeTaskWorkspace(actor, task);
    const backend = this.#backendFor(task);
    let result: BackendRefreshResult;
    let nextArtifacts: TaskArtifact[];
    try {
      result = validateBackendRefreshResult(await backend.refresh(task));
      nextArtifacts = this.#mergeArtifacts(task.artifacts, result.artifacts ?? []);
    } catch (error) {
      const message = safeErrorMessage(error);
      task = await this.#patch(
        task,
        {
          status: "unknown",
          error: message,
          lastMessage: "Backend status could not be refreshed.",
        },
        [{
          type: "task.progress",
          message: "Backend status could not be refreshed.",
          data: { error: message },
        }],
        actor.id,
      );
      return task;
    }

    const previousStatus = task.status;
    const patch: TaskPatch = {
      status: result.status,
      artifacts: nextArtifacts,
      error: result.error,
      lastMessage: result.message,
      activeApproval: result.approval
        ? {
            ...result.approval,
            taskId: task.id,
            createdAt: now(),
          }
        : result.status === "awaiting_approval"
          ? task.activeApproval
          : undefined,
    };
    const pendingEvents: PendingEvent[] = [];
    for (const artifact of result.artifacts ?? []) {
      pendingEvents.push({ type: "artifact.created", message: artifact.title, data: {
        artifactId: artifact.id,
        kind: artifact.kind,
      } });
    }

    if (result.approval) {
      pendingEvents.push({ type: "approval.requested", message: result.approval.title, data: {
        approvalId: result.approval.id,
        backendRequestId: result.approval.backendRequestId,
      } });
    } else if (result.status !== previousStatus) {
      pendingEvents.push(this.#statusEvent(result.status, result.message));
    } else if (result.message) {
      pendingEvents.push({ type: "task.progress", message: result.message });
    }
    task = await this.#patch(task, patch, pendingEvents, actor.id);
    return task;
  }

  async cancelTask(actor: TaskActor, taskId: string): Promise<TaskSnapshot> {
    this.#assertScope(actor, "tasks:cancel");
    return this.#withTaskLock(
      taskId,
      () => this.#withTaskLease(actor, taskId, () => this.#cancelTaskUnlocked(actor, taskId)),
    );
  }

  async #cancelTaskUnlocked(actor: TaskActor, taskId: string): Promise<TaskSnapshot> {
    let task = await this.getTask(actor, taskId);
    if (isTerminalStatus(task.status)) return task;
    if (task.status !== "cancelling") {
      task = await this.#patch(
        task,
        {
          status: "cancelling",
          activeApproval: undefined,
          pendingApprovalDecision: undefined,
          lastMessage: "Cancellation requested; awaiting backend confirmation.",
        },
        [{
          type: "task.progress",
          message: "Cancellation requested; awaiting backend confirmation.",
        }],
        actor.id,
      );
    }
    await this.#authorizeTaskWorkspace(actor, task);
    const backend = this.#backendFor(task);
    if (!task.handle) {
      if (!backend.recover) {
        return this.#patch(
          task,
          {
            lastMessage: "Cancellation cannot be confirmed until backend correlation is recovered.",
          },
          [{
            type: "task.progress",
            message: "Cancellation remains pending because backend correlation is unavailable.",
          }],
          actor.id,
        );
      }
      const recovered = await backend.recover(task.request, { taskId: task.id });
      if (!recovered) {
        return this.#patch(
          task,
          {
            lastMessage: "Cancellation reconciliation found no correlated backend session; confirmation remains pending.",
          },
          [{
            type: "task.progress",
            message: "Cancellation remains pending after backend reconciliation.",
          }],
          actor.id,
        );
      }
      const handle = validateBackendTaskHandle(recovered);
      task = await this.#patch(
        task,
        {
          handle,
          lastMessage: "Recovered backend correlation; requesting confirmed cancellation.",
        },
        [{
          type: "task.progress",
          message: "Recovered backend correlation for cancellation.",
          data: { backendTaskId: handle.backendTaskId },
        }],
        actor.id,
      );
    }
    await backend.cancel(task);
    task = await this.#patch(
      task,
      {
        status: "cancelled",
        activeApproval: undefined,
        lastMessage: "Task cancelled.",
      },
      [{ type: "task.cancelled", message: "Task cancelled." }],
      actor.id,
    );
    return task;
  }

  async respondToApproval(
    actor: TaskActor,
    taskId: string,
    decision: ApprovalDecision,
  ): Promise<TaskSnapshot> {
    this.#assertScope(actor, "tasks:approve");
    return this.#withTaskLock(
      taskId,
      () => this.#withTaskLease(
        actor,
        taskId,
        () => this.#respondToApprovalUnlocked(actor, taskId, decision),
      ),
    );
  }

  async #respondToApprovalUnlocked(
    actor: TaskActor,
    taskId: string,
    decision: ApprovalDecision,
  ): Promise<TaskSnapshot> {
    let task = await this.getTask(actor, taskId);
    if (!task.activeApproval) throw new Error(`Task has no active approval request: ${taskId}`);
    await this.#authorizeTaskWorkspace(actor, task);
    const backend = this.#backendFor(task);
    if (!backend.respondToApproval) {
      throw new Error(`Backend does not support approval responses: ${backend.kind}`);
    }
    const approvalId = task.activeApproval.id;
    if (task.pendingApprovalDecision) {
      if (
        task.pendingApprovalDecision.approvalId !== approvalId
        || task.pendingApprovalDecision.decision !== decision.decision
        || task.pendingApprovalDecision.scope !== decision.scope
      ) {
        throw new Error("Approval decision conflicts with the already persisted response intent.");
      }
      decision = {
        decision: task.pendingApprovalDecision.decision,
        scope: task.pendingApprovalDecision.scope,
      };
    } else {
      task = await this.#patch(
        task,
        {
          status: "resolving_approval",
          pendingApprovalDecision: {
            approvalId,
            decision: decision.decision,
            scope: decision.scope,
            actorId: actor.id,
          },
          lastMessage: "Approval response intent persisted; awaiting backend confirmation.",
        },
        [{
          type: "task.progress",
          message: "Approval response intent persisted; awaiting backend confirmation.",
        }],
        actor.id,
      );
    }
    await backend.respondToApproval(task, decision);
    const rejected = decision.decision === "reject";
    const error = rejected ? "The requested operation was rejected." : undefined;
    const resolutionMessage = rejected ? "Approval rejected." : "Approval granted.";
    const events: PendingEvent[] = [{
      type: "approval.resolved",
      message: resolutionMessage,
      data: { approvalId, decision: decision.decision, scope: decision.scope },
    }];
    if (rejected) {
      events.push({ type: "task.failed", message: "The requested operation was rejected." });
    }
    task = await this.#patch(
      task,
      {
        status: rejected ? "failed" : "running",
        activeApproval: undefined,
        pendingApprovalDecision: undefined,
        lastMessage: resolutionMessage,
        error,
      },
      events,
      actor.id,
    );
    return task;
  }

  #backendFor(task: TaskSnapshot): ExecutionBackend {
    const backend = this.#backends.get(task.request.backend);
    if (!backend) throw new BackendNotRegisteredError(task.request.backend);
    return backend;
  }

  #assertOwner(actor: TaskActor, task: TaskSnapshot): void {
    if (task.ownerId !== actor.id) throw new TaskNotFoundError(task.id);
  }

  #assertScope(actor: TaskActor, scope: TaskScope): void {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(actor.id)) {
      throw new Error("Task actor ID is invalid.");
    }
    if (
      actor.workspaceRoots.length > 100
      || actor.workspaceRoots.some(
        (root) => typeof root !== "string" || root.length > 4_096 || !path.isAbsolute(root),
      )
      || new Set(actor.workspaceRoots).size !== actor.workspaceRoots.length
    ) {
      throw new Error("Task actor workspace roots must be unique absolute paths.");
    }
    if (
      actor.scopes.length < 1
      || actor.scopes.some((candidate) => !TASK_SCOPES.includes(candidate))
      || new Set(actor.scopes).size !== actor.scopes.length
    ) {
      throw new Error("Task actor scopes must be valid and unique.");
    }
    if (!actor.scopes.includes(scope)) throw new TaskAuthorizationError(scope);
  }

  async #authorizeTaskWorkspace(actor: TaskActor, task: TaskSnapshot): Promise<void> {
    const current = await authorizeWorkspace(actor, task.request.workspace);
    if (
      current.path !== task.request.workspace
      || current.identity.device !== task.workspaceIdentity.device
      || current.identity.inode !== task.workspaceIdentity.inode
    ) {
      throw new WorkspaceAuthorizationError(
        `${task.request.workspace} (workspace identity changed after authorization)`,
      );
    }
  }

  async #withTaskLock<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#taskLocks.get(taskId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.#taskLocks.set(taskId, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#taskLocks.get(taskId) === tail) this.#taskLocks.delete(taskId);
    }
  }

  async #withTaskLease(
    actor: TaskActor,
    taskId: string,
    operation: () => Promise<TaskSnapshot>,
  ): Promise<TaskSnapshot> {
    const acquiredAtMs = Date.now();
    const acquired = await this.#store.tryAcquireTaskLease(
      taskId,
      this.#instanceId,
      acquiredAtMs,
      acquiredAtMs + this.#leaseDurationMs,
    );
    if (!acquired) return this.getTask(actor, taskId);
    try {
      return await operation();
    } finally {
      await this.#store.releaseTaskLease(taskId, this.#instanceId);
    }
  }

  async #patch(
    task: TaskSnapshot,
    patch: TaskPatch,
    pendingEvents: PendingEvent[],
    actorId: string,
  ): Promise<TaskSnapshot> {
    const { activeApproval, pendingApprovalDecision, error, lastMessage, ...rest } = patch;
    const next: TaskSnapshot = {
      ...task,
      ...rest,
      updatedAt: now(),
      revision: task.revision + 1,
    };

    if ("activeApproval" in patch) {
      if (activeApproval === undefined) delete next.activeApproval;
      else next.activeApproval = activeApproval;
    }
    if ("pendingApprovalDecision" in patch) {
      if (pendingApprovalDecision === undefined) delete next.pendingApprovalDecision;
      else next.pendingApprovalDecision = pendingApprovalDecision;
    }
    if ("error" in patch) {
      if (error === undefined) delete next.error;
      else next.error = error;
    }
    if ("lastMessage" in patch) {
      if (lastMessage === undefined) delete next.lastMessage;
      else next.lastMessage = lastMessage;
    }

    const events = pendingEvents.map((event) => this.#makeEvent(task.id, event, actorId));
    if (!(await this.#store.updateTask(next, task.revision, events))) {
      throw new Error(`Task revision conflict: ${task.id}`);
    }
    return next;
  }

  #mergeArtifacts(existing: TaskArtifact[], incoming: TaskArtifact[]): TaskArtifact[] {
    const merged = new Map(existing.map((artifact) => [artifact.id, artifact]));
    for (const artifact of incoming) merged.set(artifact.id, structuredClone(artifact));
    if (merged.size > 200) {
      throw new Error("Invalid backend refresh result: cumulative artifact retention limit exceeded.");
    }
    return [...merged.values()];
  }

  #statusEvent(status: TaskStatus, message?: string): PendingEvent {
    const mapping: Partial<Record<TaskStatus, TaskEventType>> = {
      running: "task.progress",
      awaiting_approval: "approval.requested",
      succeeded: "task.succeeded",
      failed: "task.failed",
      cancelled: "task.cancelled",
      unknown: "task.progress",
      cancelling: "task.progress",
      dispatching: "task.progress",
      resolving_approval: "task.progress",
    };
    const type = mapping[status] ?? "task.progress";
    return { type, message: message ?? `Task status changed to ${status}.` };
  }

  #makeEvent(
    taskId: string,
    pending: PendingEvent,
    actorId: string,
  ): TaskEvent {
    const event: TaskEvent = {
      id: id("evt"),
      taskId,
      actorId,
      type: pending.type,
      timestamp: now(),
    };
    if (pending.message !== undefined) event.message = pending.message;
    if (pending.data !== undefined) event.data = pending.data;
    return event;
  }

  async #dispatchTask(
    actor: TaskActor,
    task: TaskSnapshot,
    backend: ExecutionBackend,
  ): Promise<TaskSnapshot> {
    await this.#authorizeTaskWorkspace(actor, task);
    let handle;
    try {
      handle = validateBackendTaskHandle(await backend.start(task.request, { taskId: task.id }));
    } catch (error) {
      const message = safeErrorMessage(error);
      return this.#patch(
        task,
        {
          status: "dispatching",
          error: message,
          lastMessage: "Backend dispatch outcome is uncertain; reconciliation is required.",
        },
        [{
          type: "task.progress",
          message: "Backend dispatch outcome is uncertain; reconciliation is required.",
        }],
        actor.id,
      );
    }
    return this.#patch(
      task,
      {
        status: "running",
        handle,
        error: undefined,
        lastMessage: "Backend session created and task submitted.",
      },
      [{
        type: "task.started",
        message: "Backend session created and task submitted.",
        data: { backendTaskId: handle.backendTaskId },
      }],
      actor.id,
    );
  }
}
