import assert from "node:assert/strict";
import test from "node:test";
import { TaskService } from "../packages/core/dist/index.js";
import { MemoryTaskStore } from "../packages/task-store/dist/index.js";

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
  const created = await service.createTask({
    backend: "opencode",
    objective: "Update the test fixture",
    workspace: "/workspace/demo",
  });
  assert.equal(created.status, "running");
  assert.equal(created.handle.backendTaskId, "fake-session");

  const running = await service.refreshTask(created.id);
  assert.equal(running.status, "running");

  const completed = await service.refreshTask(created.id);
  assert.equal(completed.status, "succeeded");
  assert.equal(completed.artifacts.length, 1);

  const events = await service.listEvents(created.id);
  assert.deepEqual(
    events.map((event) => event.type),
    ["task.created", "task.started", "task.progress", "artifact.created", "task.succeeded"],
  );
});

test("TaskService fails safely when a backend is not registered", async () => {
  const service = new TaskService(new MemoryTaskStore());
  const task = await service.createTask({
    backend: "openwork",
    objective: "Run in a managed workspace",
    workspace: "/workspace/demo",
  });
  assert.equal(task.status, "failed");
  assert.match(task.error, /not registered/i);
});
