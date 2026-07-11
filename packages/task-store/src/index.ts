import type {
  TaskEvent,
  TaskEventPage,
  TaskSnapshot,
  TaskStore,
} from "@hermes-octopus/contracts";
import { parseTaskEvent, parseTaskSnapshot } from "@hermes-octopus/contracts";
import Database from "better-sqlite3";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";
import path from "node:path";

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class MemoryTaskStore implements TaskStore {
  readonly #tasks = new Map<string, TaskSnapshot>();
  readonly #events = new Map<string, TaskEvent[]>();
  readonly #leases = new Map<string, { holderId: string; expiresAtMs: number }>();
  readonly #maxProgressEventsPerTask: number;

  constructor(options: { maxProgressEventsPerTask?: number } = {}) {
    this.#maxProgressEventsPerTask = validateProgressEventLimit(
      options.maxProgressEventsPerTask ?? 5_000,
    );
  }

  async createTask(task: TaskSnapshot, events: TaskEvent[]): Promise<void> {
    task = parseTaskSnapshot(task);
    events = events.map(parseTaskEvent);
    if (events.some((event) => event.taskId !== task.id)) {
      throw new Error("Task event identity does not match its snapshot.");
    }
    if (this.#tasks.has(task.id)) throw new Error(`Task already exists: ${task.id}`);
    this.#tasks.set(task.id, clone(task));
    this.#events.set(task.id, this.#pruneProgressEvents(events.map(clone)));
  }

  async updateTask(
    task: TaskSnapshot,
    expectedRevision: number,
    events: TaskEvent[],
  ): Promise<boolean> {
    task = parseTaskSnapshot(task);
    events = events.map(parseTaskEvent);
    if (events.some((event) => event.taskId !== task.id)) {
      throw new Error("Task event identity does not match its snapshot.");
    }
    const current = this.#tasks.get(task.id);
    if (!current || current.revision !== expectedRevision) return false;
    this.#tasks.set(task.id, clone(task));
    const existingEvents = this.#events.get(task.id) ?? [];
    existingEvents.push(...events.map(clone));
    this.#events.set(task.id, this.#pruneProgressEvents(existingEvents));
    return true;
  }

  async getTask(taskId: string): Promise<TaskSnapshot | undefined> {
    const task = this.#tasks.get(taskId);
    return task ? clone(task) : undefined;
  }

  async tryAcquireTaskLease(
    taskId: string,
    holderId: string,
    acquiredAtMs: number,
    expiresAtMs: number,
  ): Promise<boolean> {
    if (!this.#tasks.has(taskId)) return false;
    const current = this.#leases.get(taskId);
    if (current && current.holderId !== holderId && current.expiresAtMs > acquiredAtMs) {
      return false;
    }
    this.#leases.set(taskId, { holderId, expiresAtMs });
    return true;
  }

  async releaseTaskLease(taskId: string, holderId: string): Promise<void> {
    if (this.#leases.get(taskId)?.holderId === holderId) this.#leases.delete(taskId);
  }

  async findTaskByIdempotency(
    ownerId: string,
    idempotencyKey: string,
  ): Promise<TaskSnapshot | undefined> {
    const task = [...this.#tasks.values()].find(
      (candidate) => candidate.ownerId === ownerId && candidate.idempotencyKey === idempotencyKey,
    );
    return task ? clone(task) : undefined;
  }

  async listTasks(ownerId: string, limit: number): Promise<TaskSnapshot[]> {
    return [...this.#tasks.values()]
      .filter((task) => task.ownerId === ownerId)
      .map(clone)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, limit);
  }

  async listEvents(
    taskId: string,
    options: { cursor?: string; limit: number },
  ): Promise<TaskEventPage> {
    const all = this.#events.get(taskId) ?? [];
    let start = 0;
    if (options.cursor !== undefined) {
      const cursorIndex = all.findIndex((event) => event.id === options.cursor);
      if (cursorIndex < 0) throw new Error("Event cursor is invalid for this task.");
      start = cursorIndex + 1;
    }
    const window = all.slice(start, start + options.limit + 1);
    const items = window.slice(0, options.limit).map(clone);
    const page: TaskEventPage = { items };
    if (window.length > options.limit) page.nextCursor = items.at(-1)!.id;
    return page;
  }

  #pruneProgressEvents(events: TaskEvent[]): TaskEvent[] {
    let excess = events.filter((event) => event.type === "task.progress").length
      - this.#maxProgressEventsPerTask;
    if (excess <= 0) return events;
    return events.filter((event) => {
      if (event.type !== "task.progress" || excess <= 0) return true;
      excess -= 1;
      return false;
    });
  }
}

function validateProgressEventLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100_000) {
    throw new Error("Progress-event retention limit must be between 1 and 100000.");
  }
  return value;
}

const SCHEMA_VERSION = 5;

export class SqliteTaskStore implements TaskStore {
  readonly #database: Database.Database;
  readonly #databasePath: string;
  readonly #databaseIdentity: { device: string; inode: string };
  readonly #parentPath: string;
  readonly #parentIdentity: { device: string; inode: string };
  readonly #integrityKey: Buffer;
  readonly #maxProgressEventsPerTask: number;

  constructor(
    databasePath: string,
    options: { integrityKey: string | Uint8Array; maxProgressEventsPerTask?: number },
  ) {
    if (!databasePath.trim()) throw new Error("SQLite database path is required.");
    this.#integrityKey = typeof options.integrityKey === "string"
      ? Buffer.from(options.integrityKey, "utf8")
      : Buffer.from(options.integrityKey);
    if (this.#integrityKey.byteLength < 32) {
      throw new Error("SQLite integrityKey must contain at least 32 bytes.");
    }
    this.#maxProgressEventsPerTask = validateProgressEventLimit(
      options.maxProgressEventsPerTask ?? 5_000,
    );
    if (!path.isAbsolute(databasePath)) throw new Error("SQLite database path must be absolute.");
    this.#databasePath = path.resolve(databasePath);
    this.#parentPath = path.dirname(this.#databasePath);
    const parentLstat = lstatSync(this.#parentPath, { bigint: true });
    const canonicalParent = realpathSync.native(this.#parentPath);
    if (
      !parentLstat.isDirectory()
      || parentLstat.isSymbolicLink()
      || canonicalParent !== this.#parentPath
    ) {
      throw new Error("SQLite database parent must use its canonical real path without aliases.");
    }
    this.#parentIdentity = {
      device: parentLstat.dev.toString(),
      inode: parentLstat.ino.toString(),
    };
    try {
      const existing = lstatSync(this.#databasePath, { bigint: true });
      if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1n) {
        throw new Error("SQLite database must be a regular, single-link file.");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.#database = new Database(this.#databasePath);
    const databaseStat = statSync(this.#databasePath, { bigint: true });
    this.#databaseIdentity = {
      device: databaseStat.dev.toString(),
      inode: databaseStat.ino.toString(),
    };
    this.#database.pragma("journal_mode = WAL");
    this.#database.pragma("foreign_keys = ON");
    this.#database.pragma("busy_timeout = 5000");
    this.#migrate();
  }

  close(): void {
    this.#database.close();
  }

  async createTask(task: TaskSnapshot, events: TaskEvent[]): Promise<void> {
    this.#assertIdentity();
    task = parseTaskSnapshot(task);
    events = events.map(parseTaskEvent);
    if (events.some((event) => event.taskId !== task.id)) {
      throw new Error("Task event identity does not match its snapshot.");
    }
    const transaction = this.#database.transaction(() => {
      const snapshot = JSON.stringify(task);
      this.#database.prepare(`
        INSERT INTO tasks (
          id, snapshot, snapshot_mac, revision, owner_id, idempotency_key, request_fingerprint
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        task.id,
        snapshot,
        this.#mac("task", task.id, snapshot),
        task.revision,
        task.ownerId,
        task.idempotencyKey ?? null,
        task.requestFingerprint ?? null,
      );
      this.#insertEvents(events);
    });
    transaction();
  }

  async updateTask(
    task: TaskSnapshot,
    expectedRevision: number,
    events: TaskEvent[],
  ): Promise<boolean> {
    this.#assertIdentity();
    task = parseTaskSnapshot(task);
    events = events.map(parseTaskEvent);
    if (events.some((event) => event.taskId !== task.id)) {
      throw new Error("Task event identity does not match its snapshot.");
    }
    const transaction = this.#database.transaction(() => {
      const snapshot = JSON.stringify(task);
      const result = this.#database.prepare(`
        UPDATE tasks SET snapshot = ?, snapshot_mac = ?, revision = ?
        WHERE id = ? AND revision = ?
      `).run(
        snapshot,
        this.#mac("task", task.id, snapshot),
        task.revision,
        task.id,
        expectedRevision,
      );
      if (result.changes !== 1) return false;
      this.#insertEvents(events);
      return true;
    });
    return transaction();
  }

  async getTask(taskId: string): Promise<TaskSnapshot | undefined> {
    this.#assertIdentity();
    const row = this.#database.prepare(
      "SELECT id, snapshot, snapshot_mac FROM tasks WHERE id = ?",
    ).get(taskId) as
      | { id: string; snapshot: string; snapshot_mac: string }
      | undefined;
    return row ? this.#decodeTask(row) : undefined;
  }

  async tryAcquireTaskLease(
    taskId: string,
    holderId: string,
    acquiredAtMs: number,
    expiresAtMs: number,
  ): Promise<boolean> {
    this.#assertIdentity();
    if (
      !Number.isSafeInteger(acquiredAtMs)
      || !Number.isSafeInteger(expiresAtMs)
      || expiresAtMs <= acquiredAtMs
      || !/^[A-Za-z0-9._:-]{16,200}$/.test(holderId)
    ) {
      throw new Error("Invalid task lease request.");
    }
    const transaction = this.#database.transaction(() => {
      const task = this.#database.prepare("SELECT 1 FROM tasks WHERE id = ?").get(taskId);
      if (!task) return false;
      const result = this.#database.prepare(`
        INSERT INTO task_leases (task_id, holder_id, expires_at_ms)
        VALUES (?, ?, ?)
        ON CONFLICT(task_id) DO UPDATE SET
          holder_id = excluded.holder_id,
          expires_at_ms = excluded.expires_at_ms
        WHERE task_leases.holder_id = excluded.holder_id
           OR task_leases.expires_at_ms <= ?
      `).run(taskId, holderId, expiresAtMs, acquiredAtMs);
      return result.changes === 1;
    });
    return transaction();
  }

  async releaseTaskLease(taskId: string, holderId: string): Promise<void> {
    this.#assertIdentity();
    this.#database.prepare(
      "DELETE FROM task_leases WHERE task_id = ? AND holder_id = ?",
    ).run(taskId, holderId);
  }

  async findTaskByIdempotency(
    ownerId: string,
    idempotencyKey: string,
  ): Promise<TaskSnapshot | undefined> {
    this.#assertIdentity();
    const row = this.#database.prepare(`
      SELECT id, snapshot, snapshot_mac FROM tasks WHERE owner_id = ? AND idempotency_key = ?
    `).get(ownerId, idempotencyKey) as
      | { id: string; snapshot: string; snapshot_mac: string }
      | undefined;
    return row ? this.#decodeTask(row) : undefined;
  }

  async listTasks(ownerId: string, limit: number): Promise<TaskSnapshot[]> {
    this.#assertIdentity();
    const rows = this.#database.prepare(`
      SELECT id, snapshot, snapshot_mac FROM tasks
      WHERE owner_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `).all(ownerId, limit) as Array<{ id: string; snapshot: string; snapshot_mac: string }>;
    return rows.map((row) => this.#decodeTask(row));
  }

  async listEvents(
    taskId: string,
    options: { cursor?: string; limit: number },
  ): Promise<TaskEventPage> {
    this.#assertIdentity();
    let afterSequence = 0;
    if (options.cursor !== undefined) {
      const cursor = this.#database.prepare(
        "SELECT sequence FROM events WHERE task_id = ? AND id = ?",
      ).get(taskId, options.cursor) as { sequence: number } | undefined;
      if (!cursor) throw new Error("Event cursor is invalid for this task.");
      afterSequence = cursor.sequence;
    }
    const rows = this.#database.prepare(`
      SELECT id, payload, payload_mac FROM events
      WHERE task_id = ? AND sequence > ?
      ORDER BY sequence ASC
      LIMIT ?
    `).all(taskId, afterSequence, options.limit + 1) as Array<{
      id: string;
      payload: string;
      payload_mac: string;
    }>;
    const events = rows.map((row) => this.#decodeEvent(row));
    const items = events.slice(0, options.limit);
    const page: TaskEventPage = { items };
    if (events.length > options.limit) page.nextCursor = items.at(-1)!.id;
    return page;
  }

  #insertEvents(events: TaskEvent[]): void {
    const insert = this.#database.prepare(`
      INSERT INTO events (id, task_id, timestamp, event_type, payload, payload_mac)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const affectedTasks = new Set<string>();
    for (const event of events) {
      const payload = JSON.stringify(event);
      insert.run(
        event.id,
        event.taskId,
        event.timestamp,
        event.type,
        payload,
        this.#mac("event", event.id, payload),
      );
      if (event.type === "task.progress") affectedTasks.add(event.taskId);
    }
    const prune = this.#database.prepare(`
      DELETE FROM events
      WHERE sequence IN (
        SELECT sequence FROM events
        WHERE task_id = ? AND event_type = 'task.progress'
        ORDER BY sequence DESC
        LIMIT -1 OFFSET ?
      )
    `);
    for (const taskId of affectedTasks) {
      prune.run(taskId, this.#maxProgressEventsPerTask);
    }
  }

  #assertIdentity(): void {
    const canonicalParent = realpathSync.native(this.#parentPath);
    const parent = statSync(this.#parentPath, { bigint: true });
    const canonicalDatabase = realpathSync.native(this.#databasePath);
    const database = statSync(this.#databasePath, { bigint: true });
    if (
      canonicalParent !== this.#parentPath
      || canonicalDatabase !== this.#databasePath
      || parent.dev.toString() !== this.#parentIdentity.device
      || parent.ino.toString() !== this.#parentIdentity.inode
      || database.dev.toString() !== this.#databaseIdentity.device
      || database.ino.toString() !== this.#databaseIdentity.inode
      || database.nlink !== 1n
    ) {
      throw new Error("SQLite database path identity changed after opening.");
    }
  }

  #mac(domain: "task" | "event", id: string, payload: string): string {
    return createHmac("sha256", this.#integrityKey)
      .update(domain)
      .update("\0")
      .update(id)
      .update("\0")
      .update(payload)
      .digest("hex");
  }

  #verifyMac(domain: "task" | "event", id: string, payload: string, actual: string): void {
    const expected = Buffer.from(this.#mac(domain, id, payload), "hex");
    let supplied: Buffer;
    try {
      supplied = Buffer.from(actual, "hex");
    } catch {
      throw new Error("SQLite record integrity authentication failed.");
    }
    if (supplied.byteLength !== expected.byteLength || !timingSafeEqual(supplied, expected)) {
      throw new Error("SQLite record integrity authentication failed.");
    }
  }

  #decodeTask(row: { id: string; snapshot: string; snapshot_mac: string }): TaskSnapshot {
    this.#verifyMac("task", row.id, row.snapshot, row.snapshot_mac);
    const task = parseTaskSnapshot(JSON.parse(row.snapshot) as unknown);
    if (task.id !== row.id) throw new Error("SQLite task record identity mismatch.");
    return task;
  }

  #decodeEvent(row: { id: string; payload: string; payload_mac: string }): TaskEvent {
    this.#verifyMac("event", row.id, row.payload, row.payload_mac);
    const event = parseTaskEvent(JSON.parse(row.payload) as unknown);
    if (event.id !== row.id) throw new Error("SQLite event record identity mismatch.");
    return event;
  }

  #migrate(): void {
    const migrate = this.#database.transaction(() => {
      this.#database.exec(`
        CREATE TABLE IF NOT EXISTS schema_metadata (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          version INTEGER NOT NULL
        );
      `);
      const row = this.#database.prepare(
        "SELECT version FROM schema_metadata WHERE singleton = 1",
      ).get() as { version: number } | undefined;
      if (row && row.version > SCHEMA_VERSION) {
        throw new Error(
          `SQLite schema version ${row.version} is newer than supported version ${SCHEMA_VERSION}.`,
        );
      }
      if (!row) {
        this.#database.prepare(
          "INSERT INTO schema_metadata (singleton, version) VALUES (1, 0)",
        ).run();
      }
      const currentVersion = row?.version ?? 0;
      if (currentVersion < 1) {
        this.#database.exec(`
          CREATE TABLE tasks (
            id TEXT PRIMARY KEY,
            snapshot TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK (revision >= 0),
            created_at TEXT GENERATED ALWAYS AS (json_extract(snapshot, '$.createdAt')) VIRTUAL
          );
          CREATE TABLE events (
            sequence INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE,
            task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            timestamp TEXT NOT NULL,
            payload TEXT NOT NULL
          );
          CREATE INDEX events_task_sequence ON events(task_id, sequence);
        `);
        this.#database.prepare(
          "UPDATE schema_metadata SET version = 1 WHERE singleton = 1",
        ).run();
      }
      if (currentVersion < 2) {
        this.#database.exec(`
          ALTER TABLE tasks ADD COLUMN owner_id TEXT;
          ALTER TABLE tasks ADD COLUMN idempotency_key TEXT;
          ALTER TABLE tasks ADD COLUMN request_fingerprint TEXT;
          UPDATE tasks SET owner_id = json_extract(snapshot, '$.ownerId');
          CREATE UNIQUE INDEX tasks_owner_idempotency
            ON tasks(owner_id, idempotency_key)
            WHERE idempotency_key IS NOT NULL;
        `);
        this.#database.prepare(
          "UPDATE schema_metadata SET version = 2 WHERE singleton = 1",
        ).run();
      }
      if (currentVersion < 3) {
        this.#database.exec(`
          ALTER TABLE tasks ADD COLUMN snapshot_mac TEXT;
          ALTER TABLE events ADD COLUMN payload_mac TEXT;
        `);
        const tasks = this.#database.prepare("SELECT id, snapshot FROM tasks").all() as Array<{
          id: string;
          snapshot: string;
        }>;
        const updateTask = this.#database.prepare(
          "UPDATE tasks SET snapshot_mac = ? WHERE id = ?",
        );
        for (const task of tasks) {
          parseTaskSnapshot(JSON.parse(task.snapshot) as unknown);
          updateTask.run(this.#mac("task", task.id, task.snapshot), task.id);
        }
        const events = this.#database.prepare("SELECT id, payload FROM events").all() as Array<{
          id: string;
          payload: string;
        }>;
        const updateEvent = this.#database.prepare(
          "UPDATE events SET payload_mac = ? WHERE id = ?",
        );
        for (const event of events) {
          parseTaskEvent(JSON.parse(event.payload) as unknown);
          updateEvent.run(this.#mac("event", event.id, event.payload), event.id);
        }
        this.#database.prepare(
          "UPDATE schema_metadata SET version = 3 WHERE singleton = 1",
        ).run();
      }
      if (currentVersion < 4) {
        this.#database.exec(`
          CREATE TABLE task_leases (
            task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
            holder_id TEXT NOT NULL,
            expires_at_ms INTEGER NOT NULL
          );
          CREATE INDEX task_leases_expiry ON task_leases(expires_at_ms);
        `);
        this.#database.prepare(
          "UPDATE schema_metadata SET version = 4 WHERE singleton = 1",
        ).run();
      }
      if (currentVersion < 5) {
        this.#database.exec("ALTER TABLE events ADD COLUMN event_type TEXT;");
        const events = this.#database.prepare("SELECT id, payload FROM events").all() as Array<{
          id: string;
          payload: string;
        }>;
        const updateEventType = this.#database.prepare(
          "UPDATE events SET event_type = ? WHERE id = ?",
        );
        for (const event of events) {
          const parsed = parseTaskEvent(JSON.parse(event.payload) as unknown);
          updateEventType.run(parsed.type, event.id);
        }
        this.#database.exec(`
          CREATE INDEX events_task_type_sequence
            ON events(task_id, event_type, sequence);
        `);
        this.#database.prepare(
          "UPDATE schema_metadata SET version = 5 WHERE singleton = 1",
        ).run();
      }
    });
    migrate();
  }
}
