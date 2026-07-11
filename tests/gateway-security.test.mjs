import assert from "node:assert/strict";
import test from "node:test";
import { createGatewayHandler } from "../apps/gateway/dist/index.js";

const scopes = ["tasks:create", "tasks:read", "tasks:refresh", "tasks:cancel", "tasks:approve"];

test("gateway rejects unauthenticated task creation before invoking the service", async () => {
  let createCalls = 0;
  const service = {
    async createTask() {
      createCalls += 1;
      throw new Error("must not be called");
    },
  };
  const handler = createGatewayHandler(service, {
    identities: [
      {
        id: "owner",
        token: "0123456789abcdef0123456789abcdef",
        workspaceRoots: ["/workspace/owner"],
        scopes,
      },
    ],
  });

  const response = await handler(
    new Request("http://localhost/v1/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        backend: "opencode",
        objective: "Do work",
        workspace: "/workspace/owner/project",
      }),
    }),
  );

  assert.equal(response.status, 401);
  assert.equal(createCalls, 0);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("gateway derives task ownership from the authenticated identity", async () => {
  const calls = [];
  const service = {
    async createTask(actor, request) {
      calls.push({ actor, request });
      return { id: "task_test", status: "queued" };
    },
  };
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler(service, {
    identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }],
  });

  const response = await handler(
    new Request("http://localhost/v1/tasks", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        backend: "opencode",
        objective: "Do work",
        workspace: "/workspace/owner/project",
      }),
    }),
  );

  assert.equal(response.status, 202);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].actor, {
    id: "owner",
    workspaceRoots: ["/workspace/owner"],
    scopes,
  });
});

test("gateway rejects unknown task fields instead of silently trusting them", async () => {
  let createCalls = 0;
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler(
    {
      async createTask() {
        createCalls += 1;
      },
    },
    { identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }] },
  );

  const response = await handler(
    new Request("http://localhost/v1/tasks", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        backend: "opencode",
        objective: "Do work",
        workspace: "/workspace/owner/project",
        requestedBy: "spoofed-owner",
      }),
    }),
  );

  assert.equal(response.status, 400);
  assert.equal(createCalls, 0);
  assert.match(await response.text(), /unknown field/i);
});

test("gateway enforces the request body limit before parsing JSON", async () => {
  let createCalls = 0;
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler(
    {
      async createTask() {
        createCalls += 1;
      },
    },
    {
      identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }],
      maxRequestBodyBytes: 1_024,
    },
  );

  const response = await handler(
    new Request("http://localhost/v1/tasks", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        backend: "opencode",
        objective: "x".repeat(2_048),
        workspace: "/workspace/owner/project",
      }),
    }),
  );

  assert.equal(response.status, 413);
  assert.equal(createCalls, 0);
});

test("gateway validates event pagination and rejects ambiguous extra path segments", async () => {
  const calls = [];
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler(
    {
      async listEvents(actor, taskId, options) {
        calls.push({ actor, taskId, options });
        return { items: [] };
      },
    },
    { identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }] },
  );
  const headers = { Authorization: `Bearer ${token}` };

  const page = await handler(new Request(
    "http://localhost/v1/tasks/task_1/events?limit=25&cursor=evt_1",
    { headers },
  ));
  const ambiguous = await handler(new Request(
    "http://localhost/v1/tasks/task_1/events/ignored",
    { headers },
  ));

  assert.equal(page.status, 200);
  assert.deepEqual(calls[0].options, { limit: 25, cursor: "evt_1" });
  assert.equal(ambiguous.status, 404);
  assert.equal(calls.length, 1);
});

test("gateway does not expose internal backend errors to callers", async () => {
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler(
    {
      async listTasks() {
        throw new Error("Authorization: Basic super-secret at http://internal-host:4096");
      },
    },
    { identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }] },
  );

  const response = await handler(new Request("http://localhost/v1/tasks", {
    headers: { Authorization: `Bearer ${token}` },
  }));
  const body = await response.text();

  assert.equal(response.status, 500);
  assert.match(body, /internal server error/i);
  assert.equal(body.includes("super-secret"), false);
  assert.equal(body.includes("internal-host"), false);
});

test("gateway forwards a validated Idempotency-Key to task creation", async () => {
  const calls = [];
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler(
    {
      async createTask(_actor, _request, options) {
        calls.push(options);
        return { id: "task_idempotent", status: "running" };
      },
    },
    { identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }] },
  );

  const response = await handler(new Request("http://localhost/v1/tasks", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "Idempotency-Key": "create-0123456789abcdef",
    },
    body: JSON.stringify({
      backend: "opencode",
      objective: "Do work",
      workspace: "/workspace/owner/project",
    }),
  }));

  assert.equal(response.status, 202);
  assert.deepEqual(calls, [{ idempotencyKey: "create-0123456789abcdef" }]);
});

test("gateway validates and forwards bounded task list limits", async () => {
  const calls = [];
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler(
    {
      async listTasks(_actor, options) {
        calls.push(options);
        return [];
      },
    },
    { identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }] },
  );
  const headers = { Authorization: `Bearer ${token}` };

  const response = await handler(new Request("http://localhost/v1/tasks?limit=25", { headers }));
  const invalid = await handler(new Request("http://localhost/v1/tasks?limit=201", { headers }));

  assert.equal(response.status, 200);
  assert.deepEqual(calls, [{ limit: 25 }]);
  assert.equal(invalid.status, 400);
});

test("gateway rejects credentials shared by multiple identities", () => {
  const token = "0123456789abcdef0123456789abcdef";
  assert.throws(
    () => createGatewayHandler({}, {
      identities: [
        { id: "first", token, workspaceRoots: ["/workspace/first"], scopes },
        { id: "second", token, workspaceRoots: ["/workspace/second"], scopes },
      ],
    }),
    /token.*unique|credential.*unique/i,
  );
});

test("gateway rejects request bodies on side-effect routes that define no body", async () => {
  let refreshCalls = 0;
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler({
    async refreshTask() {
      refreshCalls += 1;
      return {};
    },
  }, {
    identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }],
  });

  const response = await handler(new Request("http://localhost/v1/tasks/task_valid/refresh", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ignored: "ambiguous request" }),
  }));

  assert.equal(response.status, 400);
  assert.equal(refreshCalls, 0);
  assert.match(await response.text(), /body.*not allowed|must not.*body/i);
});

test("gateway validates task identifiers before store access", async () => {
  let getCalls = 0;
  const token = "0123456789abcdef0123456789abcdef";
  const handler = createGatewayHandler({
    async getTask() {
      getCalls += 1;
      return {};
    },
  }, {
    identities: [{ id: "owner", token, workspaceRoots: ["/workspace/owner"], scopes }],
  });

  const response = await handler(new Request("http://localhost/v1/tasks/not-a-task", {
    headers: { Authorization: `Bearer ${token}` },
  }));

  assert.equal(response.status, 400);
  assert.equal(getCalls, 0);
});

test("gateway rejects ambiguous identity configuration at startup", () => {
  const token = "0123456789abcdef0123456789abcdef";
  assert.throws(
    () => createGatewayHandler({}, {
      identities: [{ id: "owner\nadmin", token, workspaceRoots: ["relative/path"], scopes }],
    }),
    /identity.*id|safe.*id|workspace.*absolute/i,
  );
  assert.throws(
    () => createGatewayHandler({}, {
      identities: [{ id: "owner", token: `${token}\n`, workspaceRoots: ["/workspace"], scopes }],
    }),
    /token.*control|token.*safe/i,
  );
});
