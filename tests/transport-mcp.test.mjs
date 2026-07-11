import assert from "node:assert/strict";
import test from "node:test";
import { createHermesToolHandlers } from "../packages/transport-mcp/dist/index.js";

const actor = {
  id: "mcp-owner",
  workspaceRoots: [process.cwd()],
  scopes: ["tasks:create", "tasks:read", "tasks:refresh", "tasks:cancel", "tasks:approve"],
};

test("MCP handlers reject malformed task requests before invoking the service", async () => {
  let calls = 0;
  const handlers = createHermesToolHandlers({
    async createTask() {
      calls += 1;
      return {};
    },
  }, actor);

  await assert.rejects(
    handlers.octopus_create_task({
      backend: "opencode",
      objective: "Validate me",
      workspace: process.cwd(),
      unexpected: "silently trusted",
    }),
    /unknown field/i,
  );
  assert.equal(calls, 0);
});

test("MCP handlers wrap array results in a valid structured-content object", async () => {
  const handlers = createHermesToolHandlers({
    async listTasks(_actor, options) {
      assert.deepEqual(options, { limit: 25 });
      return [{ id: "task_one" }];
    },
  }, actor);

  const response = await handlers.octopus_list_tasks({ limit: 25 });

  assert.deepEqual(response.structuredContent, { result: [{ id: "task_one" }] });
});

test("MCP handlers reject spoofed approval fields and validate pagination", async () => {
  let approvalCalls = 0;
  const handlers = createHermesToolHandlers({
    async respondToApproval() {
      approvalCalls += 1;
      return {};
    },
    async listEvents(_actor, taskId, options) {
      assert.equal(taskId, "task_valid");
      assert.deepEqual(options, { cursor: "evt_cursor", limit: 10 });
      return { items: [] };
    },
  }, actor);

  await assert.rejects(
    handlers.octopus_respond_to_approval({
      taskId: "task_valid",
      decision: { decision: "approve", scope: "once", decidedBy: "admin" },
    }),
    /unknown field/i,
  );
  assert.equal(approvalCalls, 0);

  const response = await handlers.octopus_get_events({
    taskId: "task_valid",
    cursor: "evt_cursor",
    limit: 10,
  });
  assert.deepEqual(response.structuredContent, { result: { items: [] } });
});
