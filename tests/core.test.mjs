import assert from "node:assert/strict";
import { mkdtemp, mkdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { TaskService } from "../packages/core/dist/index.js";
import { MemoryTaskStore } from "../packages/task-store/dist/index.js";

const actor = {
  id: "test-owner",
  workspaceRoots: [process.cwd()],
  scopes: ["tasks:create", "tasks:read", "tasks:refresh", "tasks:cancel", "tasks:approve"],
};

class FakeBackend {
  kind = "opencode";
  refreshCount = 0;

  async start() {
    return { backendTaskId: "fake-session", reviewUrl: "https://example.test/session" };
  }

  async refresh() {
    this.refreshCount += 1;
    if (this.refreshCount === 1) {
      return { status: "running", message: "Still working." };
    }
    return {
      status: "succeeded",
      message: "Finished.",
      artifacts: [{ id: "diff-1", kind: "diff", title: "Test diff", data: [] }],
    };
  }

  async cancel() {}
}

test("TaskService creates, refreshes, and completes one routed task", async () => {
  const service = new TaskService(new MemoryTaskStore(), [new FakeBackend()]);
  const created = await service.createTask(actor, {
    backend: "opencode",
    objective: "Update the test fixture",
    workspace: process.cwd(),
  });
  assert.equal(created.status, "running");
  assert.equal(created.handle.backendTaskId, "fake-session");

  const running = await service.refreshTask(actor, created.id);
  assert.equal(running.status, "running");

  const completed = await service.refreshTask(actor, created.id);
  assert.equal(completed.status, "succeeded");
  assert.equal(completed.artifacts.length, 1);

  const { items: events } = await service.listEvents(actor, created.id);
  assert.deepEqual(
    events.map((event) => event.type),
    ["task.created", "task.started", "task.progress", "artifact.created", "task.succeeded"],
  );
});

test("TaskService fails safely when a backend is not registered", async () => {
  const service = new TaskService(new MemoryTaskStore());
  const task = await service.createTask(actor, {
    backend: "openwork",
    objective: "Run in a managed workspace",
    workspace: process.cwd(),
  });
  assert.equal(task.status, "failed");
  assert.match(task.error, /not registered/i);
});

test("TaskService rejects an unauthorized workspace before backend execution", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "octopus-policy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const allowed = path.join(root, "allowed");
  const forbidden = path.join(root, "forbidden");
  await mkdir(allowed);
  await mkdir(forbidden);
  let starts = 0;
  const backend = {
    kind: "opencode",
    async start() {
      starts += 1;
      return { backendTaskId: "must-not-start" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);

  await assert.rejects(
    service.createTask(
      { ...actor, id: "owner", workspaceRoots: [allowed] },
      { backend: "opencode", objective: "Escape", workspace: forbidden },
    ),
    /not authorized/i,
  );
  assert.equal(starts, 0);
  assert.deepEqual(await service.listTasks({ ...actor, id: "owner", workspaceRoots: [allowed] }), []);
});

test("TaskService rejects a workspace that was replaced after task creation", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "octopus-replaced-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const allowed = path.join(root, "allowed");
  const workspace = path.join(allowed, "project");
  const moved = path.join(root, "moved");
  await mkdir(workspace, { recursive: true });
  let refreshes = 0;
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "started" };
    },
    async refresh() {
      refreshes += 1;
      return { status: "running" };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const task = await service.createTask(
    { ...actor, id: "owner", workspaceRoots: [allowed] },
    { backend: "opencode", objective: "Work safely", workspace },
  );
  await rename(allowed, moved);
  await mkdir(workspace, { recursive: true });

  await assert.rejects(
    service.refreshTask({ ...actor, id: "owner", workspaceRoots: [allowed] }, task.id),
    /workspace.*changed|identity/i,
  );
  assert.equal(refreshes, 0);
});

test("TaskService never persists a task snapshot without its audit event", async () => {
  class FailingEventStore extends MemoryTaskStore {
    async createTask() {
      throw new Error("event write failed");
    }
  }
  const store = new FailingEventStore();
  const service = new TaskService(store, []);

  await assert.rejects(
    service.createTask(actor, {
      backend: "openwork",
      objective: "Must be atomic",
      workspace: process.cwd(),
    }),
    /event write failed/i,
  );
  assert.deepEqual(await store.listTasks(actor.id, 100), []);
});

test("TaskService serializes concurrent refreshes before backend side effects", async () => {
  let refreshes = 0;
  let releaseRefresh;
  const blocked = new Promise((resolve) => {
    releaseRefresh = resolve;
  });
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_serialized" };
    },
    async refresh() {
      refreshes += 1;
      await blocked;
      return { status: "succeeded", message: "Done" };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Serialize refreshes",
    workspace: process.cwd(),
  });

  const first = service.refreshTask(actor, task.id);
  const second = service.refreshTask(actor, task.id);
  await new Promise((resolve) => setImmediate(resolve));
  releaseRefresh();
  const results = await Promise.all([first, second]);

  assert.equal(refreshes, 1);
  assert.deepEqual(results.map((result) => result.status), ["succeeded", "succeeded"]);
});

test("TaskService serializes backend side effects across service instances", async () => {
  const store = new MemoryTaskStore();
  let refreshes = 0;
  let releaseRefresh;
  let refreshStarted;
  const started = new Promise((resolve) => {
    refreshStarted = resolve;
  });
  const blocked = new Promise((resolve) => {
    releaseRefresh = resolve;
  });
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_distributed_lease" };
    },
    async refresh() {
      refreshes += 1;
      refreshStarted();
      await blocked;
      return { status: "succeeded", message: "Done once" };
    },
    async cancel() {},
  };
  const firstService = new TaskService(store, [backend]);
  const secondService = new TaskService(store, [backend]);
  const task = await firstService.createTask(actor, {
    backend: "opencode",
    objective: "Serialize across processes",
    workspace: process.cwd(),
  });

  const first = firstService.refreshTask(actor, task.id);
  await started;
  const secondPromise = secondService.refreshTask(actor, task.id);
  await new Promise((resolve) => setImmediate(resolve));
  const callsBeforeRelease = refreshes;
  releaseRefresh();
  const [firstResult, second] = await Promise.all([first, secondPromise]);

  assert.equal(callsBeforeRelease, 1);
  assert.equal(refreshes, 1);
  assert.equal(firstResult.status, "succeeded");
  assert.equal(second.status, "running");
  assert.equal((await firstService.getTask(actor, task.id)).status, "succeeded");
});

test("TaskService persists cancellation intent before contacting the backend", async () => {
  const store = new MemoryTaskStore();
  let taskId;
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_cancel_intent" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {
      const persisted = await store.getTask(taskId);
      assert.equal(persisted.status, "cancelling");
    },
  };
  const service = new TaskService(store, [backend]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Cancel safely",
    workspace: process.cwd(),
  });
  taskId = task.id;

  const cancelled = await service.cancelTask(actor, task.id);

  assert.equal(cancelled.status, "cancelled");
});

test("TaskService never claims cancellation when uncertain dispatch cannot be correlated", async () => {
  const service = new TaskService(new MemoryTaskStore(), [{
    kind: "opencode",
    async start() {
      throw new Error("dispatch outcome unknown");
    },
    async refresh() {
      return { status: "unknown" };
    },
    async cancel() {
      throw new Error("must not cancel without a handle");
    },
  }]);
  const uncertain = await service.createTask(actor, {
    backend: "opencode",
    objective: "Do not invent cancellation evidence",
    workspace: process.cwd(),
  });

  const result = await service.cancelTask(actor, uncertain.id);

  assert.equal(result.status, "cancelling");
  assert.equal(result.handle, undefined);
  assert.match(result.lastMessage, /correlation|cannot.*confirm|reconciliation/i);
});

test("TaskService recovers an uncertain backend handle before confirmed cancellation", async () => {
  let cancellations = 0;
  const backend = {
    kind: "opencode",
    async start() {
      throw new Error("dispatch outcome unknown");
    },
    async recover(_request, context) {
      assert.match(context.taskId, /^task_/);
      return { backendTaskId: "session_recovered_for_cancel" };
    },
    async refresh() {
      return { status: "unknown" };
    },
    async cancel(task) {
      cancellations += 1;
      assert.equal(task.handle.backendTaskId, "session_recovered_for_cancel");
    },
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const uncertain = await service.createTask(actor, {
    backend: "opencode",
    objective: "Recover before cancel",
    workspace: process.cwd(),
  });

  const result = await service.cancelTask(actor, uncertain.id);

  assert.equal(result.status, "cancelled");
  assert.equal(cancellations, 1);
});

test("TaskService records the authenticated actor instead of a spoofed approval actor", async () => {
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_approval_audit" };
    },
    async refresh() {
      return {
        status: "awaiting_approval",
        approval: {
          id: "approval_audit",
          backendRequestId: "permission_audit",
          title: "Run command",
        },
      };
    },
    async cancel() {},
    async respondToApproval() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Audit approval",
    workspace: process.cwd(),
  });
  await service.refreshTask(actor, task.id);
  await service.respondToApproval(actor, task.id, {
    decision: "approve",
    scope: "once",
    decidedBy: "spoofed-admin",
  });

  const { items: events } = await service.listEvents(actor, task.id);
  assert.ok(events.length > 0);
  assert.ok(events.every((event) => event.actorId === actor.id));
  assert.equal(JSON.stringify(events).includes("spoofed-admin"), false);
});

test("TaskService enforces least-privilege scopes before task creation", async () => {
  let starts = 0;
  const backend = {
    kind: "opencode",
    async start() {
      starts += 1;
      return { backendTaskId: "must_not_start" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);

  await assert.rejects(
    service.createTask(
      { id: "reader", workspaceRoots: [process.cwd()], scopes: ["tasks:read"] },
      { backend: "opencode", objective: "Escalate", workspace: process.cwd() },
    ),
    /scope.*tasks:create|not authorized/i,
  );
  assert.equal(starts, 0);
});

test("TaskService rejects malformed actor identities before store or backend access", async () => {
  let starts = 0;
  const service = new TaskService(new MemoryTaskStore(), [{
    kind: "opencode",
    async start() {
      starts += 1;
      return { backendTaskId: "must_not_start" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  }]);

  await assert.rejects(service.createTask(
    {
      id: "owner\nspoofed",
      workspaceRoots: [process.cwd()],
      scopes: ["tasks:create", "tasks:create"],
    },
    { backend: "opencode", objective: "Reject actor", workspace: process.cwd() },
  ), /actor.*id|identity.*invalid|scope.*unique/i);
  assert.equal(starts, 0);
});

test("TaskService paginates events with a bounded stable cursor", async () => {
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_paged" };
    },
    async refresh() {
      return { status: "running", message: "Progress" };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Generate events",
    workspace: process.cwd(),
  });
  for (let index = 0; index < 60; index += 1) {
    await service.refreshTask(actor, task.id);
  }

  const first = await service.listEvents(actor, task.id, { limit: 50 });
  const second = await service.listEvents(actor, task.id, {
    limit: 50,
    cursor: first.nextCursor,
  });

  assert.equal(first.items.length, 50);
  assert.equal(typeof first.nextCursor, "string");
  assert.equal(second.items.length, 12);
  assert.equal(second.nextCursor, undefined);
  assert.equal(new Set([...first.items, ...second.items].map((event) => event.id)).size, 62);
});

test("MemoryTaskStore bounds retained progress events without deleting audit events", async () => {
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_retained_events" };
    },
    async refresh() {
      return { status: "running", message: "Bounded progress" };
    },
    async cancel() {},
  };
  const service = new TaskService(
    new MemoryTaskStore({ maxProgressEventsPerTask: 2 }),
    [backend],
  );
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Bound stored progress",
    workspace: process.cwd(),
  });
  for (let index = 0; index < 5; index += 1) {
    await service.refreshTask(actor, task.id);
  }

  const { items } = await service.listEvents(actor, task.id, { limit: 100 });

  assert.deepEqual(items.map((event) => event.type), [
    "task.created",
    "task.started",
    "task.progress",
    "task.progress",
  ]);
});

test("TaskService keeps uncertain dispatch retryable under the same task identity", async () => {
  let starts = 0;
  const backend = {
    kind: "opencode",
    async start(_request, context) {
      starts += 1;
      assert.match(context.taskId, /^task_/);
      if (starts === 1) throw new Error("network outcome unknown");
      return { backendTaskId: "session_reconciled" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);

  const uncertain = await service.createTask(actor, {
    backend: "opencode",
    objective: "Dispatch once",
    workspace: process.cwd(),
  });
  const reconciled = await service.refreshTask(actor, uncertain.id);

  assert.equal(uncertain.status, "dispatching");
  assert.equal(reconciled.status, "running");
  assert.equal(reconciled.handle.backendTaskId, "session_reconciled");
  assert.equal(starts, 2);
});

test("TaskService deduplicates retried task creation by identity and idempotency key", async () => {
  let starts = 0;
  const backend = {
    kind: "opencode",
    async start() {
      starts += 1;
      return { backendTaskId: "session_idempotent_create" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const request = {
    backend: "opencode",
    objective: "Create only once",
    workspace: process.cwd(),
  };

  const first = await service.createTask(actor, request, {
    idempotencyKey: "create-0123456789abcdef",
  });
  const second = await service.createTask(actor, request, {
    idempotencyKey: "create-0123456789abcdef",
  });

  assert.equal(second.id, first.id);
  assert.equal(starts, 1);
  assert.equal((await service.listTasks(actor)).length, 1);
});

test("TaskService pushes owner filtering and task limits into the store", async () => {
  const calls = [];
  const store = {
    async listTasks(ownerId, limit) {
      calls.push({ ownerId, limit });
      return [];
    },
  };
  const service = new TaskService(store, []);

  const tasks = await service.listTasks(actor, { limit: 25 });

  assert.deepEqual(tasks, []);
  assert.deepEqual(calls, [{ ownerId: actor.id, limit: 25 }]);
});

test("TaskService quarantines malformed backend refresh results", async () => {
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_malformed" };
    },
    async refresh() {
      return { status: "invented-terminal-state", message: "trust me" };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Reject malformed state",
    workspace: process.cwd(),
  });

  const refreshed = await service.refreshTask(actor, task.id);

  assert.equal(refreshed.status, "unknown");
  assert.match(refreshed.error, /invalid backend refresh/i);
});

test("TaskService quarantines malformed backend handles after uncertain dispatch", async () => {
  const service = new TaskService(new MemoryTaskStore(), [{
    kind: "opencode",
    async start() {
      return { backendTaskId: "" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  }]);

  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Reject malformed correlation",
    workspace: process.cwd(),
  });

  assert.equal(task.status, "dispatching");
  assert.equal(task.handle, undefined);
  assert.match(task.error, /backend.*handle|backend.*task.*id/i);
});

test("TaskService rejects unsafe backend review links", async () => {
  const service = new TaskService(new MemoryTaskStore(), [{
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_unsafe_review", reviewUrl: "javascript:alert(1)" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  }]);

  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Reject unsafe review URL",
    workspace: process.cwd(),
  });

  assert.equal(task.status, "dispatching");
  assert.equal(task.handle, undefined);
  assert.match(task.error, /review.*url|unsafe/i);
});

test("TaskService persists approval intent before sending the backend response", async () => {
  const store = new MemoryTaskStore();
  let taskId;
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_approval_intent" };
    },
    async refresh() {
      return {
        status: "awaiting_approval",
        approval: {
          id: "approval_intent",
          backendRequestId: "permission_intent",
          title: "Run command",
        },
      };
    },
    async cancel() {},
    async respondToApproval() {
      const persisted = await store.getTask(taskId);
      assert.equal(persisted.status, "resolving_approval");
      assert.equal(persisted.pendingApprovalDecision.approvalId, "approval_intent");
    },
  };
  const service = new TaskService(store, [backend]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Persist approval intent",
    workspace: process.cwd(),
  });
  taskId = task.id;
  await service.refreshTask(actor, task.id);

  const resolved = await service.respondToApproval(actor, task.id, {
    decision: "approve",
    scope: "once",
  });

  assert.equal(resolved.status, "running");
  assert.equal(resolved.pendingApprovalDecision, undefined);
});

test("TaskService never misclassifies storage failure as backend dispatch uncertainty", async () => {
  class TransientStore extends MemoryTaskStore {
    failures = 1;

    async updateTask(...args) {
      if (this.failures > 0) {
        this.failures -= 1;
        throw new Error("storage unavailable");
      }
      return super.updateTask(...args);
    }
  }
  const store = new TransientStore();
  const service = new TaskService(store, [{
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_storage_failure" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  }]);

  await assert.rejects(
    service.createTask(actor, {
      backend: "opencode",
      objective: "Preserve infrastructure errors",
      workspace: process.cwd(),
    }),
    /storage unavailable/i,
  );
  const [persisted] = await store.listTasks(actor.id, 10);
  assert.equal(persisted.status, "dispatching");
  assert.equal(persisted.error, undefined);
});

test("TaskService rejects artifacts with executable URIs or unsafe media types", async () => {
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_unsafe_artifact" };
    },
    async refresh() {
      return {
        status: "succeeded",
        artifacts: [{
          id: "artifact_unsafe",
          kind: "review-link",
          title: "Unsafe review",
          uri: "javascript:alert(1)",
          mediaType: "text/plain\r\nX-Injected: yes",
        }],
      };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Reject unsafe artifact",
    workspace: process.cwd(),
  });

  const refreshed = await service.refreshTask(actor, task.id);

  assert.equal(refreshed.status, "unknown");
  assert.match(refreshed.error, /artifact.*uri|artifact.*media/i);
  assert.deepEqual(refreshed.artifacts, []);
});

test("TaskService bounds cumulative artifact retention across refreshes", async () => {
  let refresh = 0;
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_artifact_retention" };
    },
    async refresh() {
      const count = refresh < 2 ? 100 : 1;
      const offset = refresh * 100;
      refresh += 1;
      return {
        status: "running",
        artifacts: Array.from({ length: count }, (_, index) => ({
          id: `artifact_${offset + index}`,
          kind: "summary",
          title: `Artifact ${offset + index}`,
          data: null,
        })),
      };
    },
    async cancel() {},
  };
  const service = new TaskService(new MemoryTaskStore(), [backend]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Bound artifacts",
    workspace: process.cwd(),
  });
  await service.refreshTask(actor, task.id);
  await service.refreshTask(actor, task.id);

  const bounded = await service.refreshTask(actor, task.id);

  assert.equal(bounded.status, "unknown");
  assert.equal(bounded.artifacts.length, 200);
  assert.match(bounded.error, /artifact.*retention|artifact.*limit/i);
});
