import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { TaskService } from "../packages/core/dist/index.js";
import { SqliteTaskStore } from "../packages/task-store/dist/index.js";

test("SqliteTaskStore restores tasks and events after reopening", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "octopus-sqlite-"));
  let reopenedStore;
  t.after(async () => {
    reopenedStore?.close();
    await rm(directory, { recursive: true, force: true });
  });
  const databasePath = path.join(directory, "tasks.sqlite");
  const actor = {
    id: "owner",
    workspaceRoots: [directory],
    scopes: ["tasks:create", "tasks:read", "tasks:refresh", "tasks:cancel", "tasks:approve"],
  };
  const backend = {
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_persisted" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  };

  const firstStore = new SqliteTaskStore(databasePath, {
    integrityKey: "0123456789abcdef0123456789abcdef",
  });
  const firstService = new TaskService(firstStore, [backend]);
  const created = await firstService.createTask(actor, {
    backend: "opencode",
    objective: "Persist this task",
    workspace: directory,
  });
  firstStore.close();

  reopenedStore = new SqliteTaskStore(databasePath, {
    integrityKey: "0123456789abcdef0123456789abcdef",
  });
  const reopenedService = new TaskService(reopenedStore, [backend]);
  const restored = await reopenedService.getTask(actor, created.id);
  const { items: events } = await reopenedService.listEvents(actor, created.id);

  assert.equal(restored.handle.backendTaskId, "session_persisted");
  assert.deepEqual(events.map((event) => event.type), ["task.created", "task.started"]);
});

test("SqliteTaskStore rejects a database reached through a replaced path alias", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "octopus-db-identity-"));
  const dataDirectory = path.join(root, "data");
  const aliasDirectory = path.join(root, "alias");
  await mkdir(dataDirectory);
  await symlink(dataDirectory, aliasDirectory, "junction");
  t.after(() => rm(root, { recursive: true, force: true }));

  assert.throws(
    () => new SqliteTaskStore(path.join(aliasDirectory, "tasks.sqlite"), {
      integrityKey: "0123456789abcdef0123456789abcdef",
    }),
    /canonical|symbolic|alias|real path/i,
  );
});

test("SqliteTaskStore detects authenticated snapshot tampering", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "octopus-db-mac-"));
  const databasePath = path.join(directory, "tasks.sqlite");
  const store = new SqliteTaskStore(databasePath, {
    integrityKey: "0123456789abcdef0123456789abcdef",
  });
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const actor = {
    id: "owner",
    workspaceRoots: [directory],
    scopes: ["tasks:create", "tasks:read", "tasks:refresh", "tasks:cancel", "tasks:approve"],
  };
  const service = new TaskService(store, [{
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_mac" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  }]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Protect persistence",
    workspace: directory,
  });

  const attacker = new Database(databasePath);
  attacker.prepare(`
    UPDATE tasks SET snapshot = json_set(snapshot, '$.ownerId', 'attacker') WHERE id = ?
  `).run(task.id);
  attacker.close();

  await assert.rejects(store.getTask(task.id), /integrity|authentication/i);
});

test("SqliteTaskStore rejects structurally invalid snapshots before authentication", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "octopus-db-schema-"));
  const store = new SqliteTaskStore(path.join(directory, "tasks.sqlite"), {
    integrityKey: "0123456789abcdef0123456789abcdef",
  });
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });

  await assert.rejects(
    store.createTask({ id: "task_invalid", ownerId: "attacker", revision: 0 }, []),
    /invalid task snapshot|workspace identity/i,
  );
});

test("SqliteTaskStore bounds progress-event retention and preserves lifecycle audit", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "octopus-db-retention-"));
  const store = new SqliteTaskStore(path.join(directory, "tasks.sqlite"), {
    integrityKey: "0123456789abcdef0123456789abcdef",
    maxProgressEventsPerTask: 2,
  });
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const actor = {
    id: "owner",
    workspaceRoots: [directory],
    scopes: ["tasks:create", "tasks:read", "tasks:refresh", "tasks:cancel", "tasks:approve"],
  };
  const service = new TaskService(store, [{
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_sqlite_retention" };
    },
    async refresh() {
      return { status: "running", message: "Progress" };
    },
    async cancel() {},
  }]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Retain bounded progress",
    workspace: directory,
  });
  for (let index = 0; index < 5; index += 1) await service.refreshTask(actor, task.id);

  const { items } = await service.listEvents(actor, task.id, { limit: 100 });

  assert.deepEqual(items.map((event) => event.type), [
    "task.created",
    "task.started",
    "task.progress",
    "task.progress",
  ]);
});

test("SqliteTaskStore coordinates leases across independent database connections", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "octopus-db-lease-"));
  const databasePath = path.join(directory, "tasks.sqlite");
  const key = "0123456789abcdef0123456789abcdef";
  const first = new SqliteTaskStore(databasePath, { integrityKey: key });
  const second = new SqliteTaskStore(databasePath, { integrityKey: key });
  t.after(async () => {
    first.close();
    second.close();
    await rm(directory, { recursive: true, force: true });
  });
  const actor = {
    id: "owner",
    workspaceRoots: [directory],
    scopes: ["tasks:create", "tasks:read", "tasks:refresh", "tasks:cancel", "tasks:approve"],
  };
  const service = new TaskService(first, [{
    kind: "opencode",
    async start() {
      return { backendTaskId: "session_sqlite_lease" };
    },
    async refresh() {
      return { status: "running" };
    },
    async cancel() {},
  }]);
  const task = await service.createTask(actor, {
    backend: "opencode",
    objective: "Coordinate database leases",
    workspace: directory,
  });
  const now = Date.now();

  assert.equal(await first.tryAcquireTaskLease(
    task.id,
    "worker-first-0000000001",
    now,
    now + 60_000,
  ), true);
  assert.equal(await second.tryAcquireTaskLease(
    task.id,
    "worker-second-000000002",
    now + 1,
    now + 60_001,
  ), false);
  assert.equal(await second.tryAcquireTaskLease(
    task.id,
    "worker-second-000000002",
    now + 60_001,
    now + 120_001,
  ), true);
});
