import {
  BACKEND_KINDS,
  isTerminalStatus,
  type ApprovalDecision,
  type ApprovalRequest,
  type BackendRefreshResult,
  type ExecutionBackend,
  type JsonValue,
  type TaskArtifact,
  type TaskEvent,
  type TaskEventType,
  type TaskRequest,
  type TaskSnapshot,
  type TaskStatus,
  type TaskStore,
} from "@hermes-octopus/contracts";

function now(): string {
  return new Date().toISOString();
}

function id(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${random}`;
}

type TaskPatch = Partial<
  Omit<TaskSnapshot, "activeApproval" | "error" | "lastMessage">
> & {
  activeApproval?: ApprovalRequest | undefined;
  error?: string | undefined;
  lastMessage?: string | undefined;
};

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

export class TaskService {
  readonly #store: TaskStore;
  readonly #backends = new Map<string, ExecutionBackend>();

  constructor(store: TaskStore, backends: ExecutionBackend[] = []) {
    this.#store = store;
    for (const backend of backends) this.registerBackend(backend);
  }

  registerBackend(backend: ExecutionBackend): void {
    this.#backends.set(backend.kind, backend);
  }

  async createTask(request: TaskRequest): Promise<TaskSnapshot> {
    assertTaskRequest(request);
    const timestamp = now();
    let task: TaskSnapshot = {
      id: id("task"),
      request: structuredClone(request),
      status: "queued",
      createdAt: timestamp,
      updatedAt: timestamp,
      artifacts: [],
      revision: 0,
    };
    await this.#store.saveTask(task);
    await this.#event(task.id, "task.created", "Task accepted by Hermes Octopus.", {
      backend: request.backend,
      workspace: request.workspace,
    });

    const backend = this.#backends.get(request.backend);
    if (!backend) {
      task = await this.#patch(task, {
        status: "failed",
        error: `Execution backend is not registered: ${request.backend}`,
        lastMessage: "Task routing failed before backend execution.",
      });
      await this.#event(task.id, "task.failed", task.error);
      return task;
    }

    try {
      const handle = await backend.start(request);
      task = await this.#patch(task, {
        status: "running",
        handle,
        lastMessage: "Backend session created and task submitted.",
      });
      await this.#event(task.id, "task.started", task.lastMessage, {
        backendTaskId: handle.backendTaskId,
      });
      return task;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      task = await this.#patch(task, {
        status: "failed",
        error: message,
        lastMessage: "Backend rejected or failed to start the task.",
      });
      await this.#event(task.id, "task.failed", message);
      return task;
    }
  }

  async getTask(taskId: string): Promise<TaskSnapshot> {
    const task = await this.#store.getTask(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    return task;
  }

  async listTasks(): Promise<TaskSnapshot[]> {
    return this.#store.listTasks();
  }

  async listEvents(taskId: string): Promise<TaskEvent[]> {
    await this.getTask(taskId);
    return this.#store.listEvents(taskId);
  }

  async refreshTask(taskId: string): Promise<TaskSnapshot> {
    let task = await this.getTask(taskId);
    if (isTerminalStatus(task.status)) return task;
    if (!task.handle) return task;

    const backend = this.#backendFor(task);
    let result: BackendRefreshResult;
    try {
      result = await backend.refresh(task);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      task = await this.#patch(task, {
        status: "unknown",
        error: message,
        lastMessage: "Backend status could not be refreshed.",
      });
      await this.#event(task.id, "task.progress", task.lastMessage, { error: message });
      return task;
    }

    const nextArtifacts = this.#mergeArtifacts(task.artifacts, result.artifacts ?? []);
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
    task = await this.#patch(task, patch);

    for (const artifact of result.artifacts ?? []) {
      await this.#event(task.id, "artifact.created", artifact.title, {
        artifactId: artifact.id,
        kind: artifact.kind,
      });
    }

    if (result.approval) {
      await this.#event(task.id, "approval.requested", result.approval.title, {
        approvalId: result.approval.id,
        backendRequestId: result.approval.backendRequestId,
      });
    } else if (task.status !== previousStatus) {
      await this.#statusEvent(task, result.message);
    } else if (result.message) {
      await this.#event(task.id, "task.progress", result.message);
    }
    return task;
  }

  async cancelTask(taskId: string): Promise<TaskSnapshot> {
    let task = await this.getTask(taskId);
    if (isTerminalStatus(task.status)) return task;
    if (task.handle) {
      await this.#backendFor(task).cancel(task);
    }
    task = await this.#patch(task, {
      status: "cancelled",
      activeApproval: undefined,
      lastMessage: "Task cancelled.",
    });
    await this.#event(task.id, "task.cancelled", task.lastMessage);
    return task;
  }

  async respondToApproval(taskId: string, decision: ApprovalDecision): Promise<TaskSnapshot> {
    let task = await this.getTask(taskId);
    if (!task.activeApproval) throw new Error(`Task has no active approval request: ${taskId}`);
    const backend = this.#backendFor(task);
    if (!backend.respondToApproval) {
      throw new Error(`Backend does not support approval responses: ${backend.kind}`);
    }
    await backend.respondToApproval(task, decision);
    const approvalId = task.activeApproval.id;
    task = await this.#patch(task, {
      status: decision.decision === "reject" ? "failed" : "running",
      activeApproval: undefined,
      lastMessage: decision.decision === "reject" ? "Approval rejected." : "Approval granted.",
      error: decision.decision === "reject" ? "The requested operation was rejected." : undefined,
    });
    await this.#event(task.id, "approval.resolved", task.lastMessage, {
      approvalId,
      decision: decision.decision,
      scope: decision.scope,
    });
    if (decision.decision === "reject") {
      await this.#event(task.id, "task.failed", task.error);
    }
    return task;
  }

  #backendFor(task: TaskSnapshot): ExecutionBackend {
    const backend = this.#backends.get(task.request.backend);
    if (!backend) throw new BackendNotRegisteredError(task.request.backend);
    return backend;
  }

  async #patch(task: TaskSnapshot, patch: TaskPatch): Promise<TaskSnapshot> {
    const { activeApproval, error, lastMessage, ...rest } = patch;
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
    if ("error" in patch) {
      if (error === undefined) delete next.error;
      else next.error = error;
    }
    if ("lastMessage" in patch) {
      if (lastMessage === undefined) delete next.lastMessage;
      else next.lastMessage = lastMessage;
    }

    await this.#store.saveTask(next);
    return next;
  }

  #mergeArtifacts(existing: TaskArtifact[], incoming: TaskArtifact[]): TaskArtifact[] {
    const merged = new Map(existing.map((artifact) => [artifact.id, artifact]));
    for (const artifact of incoming) merged.set(artifact.id, structuredClone(artifact));
    return [...merged.values()];
  }

  async #statusEvent(task: TaskSnapshot, message?: string): Promise<void> {
    const mapping: Partial<Record<TaskStatus, TaskEventType>> = {
      running: "task.progress",
      awaiting_approval: "approval.requested",
      succeeded: "task.succeeded",
      failed: "task.failed",
      cancelled: "task.cancelled",
      unknown: "task.progress",
    };
    const type = mapping[task.status] ?? "task.progress";
    await this.#event(task.id, type, message ?? `Task status changed to ${task.status}.`);
  }

  async #event(
    taskId: string,
    type: TaskEventType,
    message?: string,
    data?: Record<string, JsonValue>,
  ): Promise<void> {
    const event: TaskEvent = {
      id: id("evt"),
      taskId,
      type,
      timestamp: now(),
    };
    if (message !== undefined) event.message = message;
    if (data !== undefined) event.data = data;
    await this.#store.appendEvent(event);
  }
}
