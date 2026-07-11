import assert from "node:assert/strict";
import test from "node:test";
import { OpenCodeAdapter } from "../packages/adapter-opencode/dist/index.js";

function response(body, status = 200) {
  return new Response(body === undefined ? undefined : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("OpenCodeAdapter creates an asynchronous session and collects a diff", async () => {
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body, headers: init.headers });
    if (String(url).endsWith("/global/health")) return response({ healthy: true, version: "1.17.18" });
    if (String(url).endsWith("/session") && init.method === "GET") return response([]);
    if (String(url).endsWith("/session") && init.method === "POST") {
      return response({ id: "ses_test", directory: "/workspace/demo" });
    }
    if (String(url).endsWith("/prompt_async")) return response(undefined, 204);
    if (String(url).endsWith("/session/status")) {
      return response({ ses_test: { type: "idle" } });
    }
    if (String(url).endsWith("/session/ses_test/message?limit=100")) {
      const submitted = JSON.parse(String(calls.find((call) => call.url.endsWith("/prompt_async")).body));
      return response([
        {
          info: { id: "msg_task_test", sessionID: "ses_test", role: "user" },
          parts: submitted.parts,
        },
        {
          info: {
            id: "msg_answer",
            sessionID: "ses_test",
            role: "assistant",
            parentID: "msg_task_test",
            time: { completed: Date.now() },
          },
          parts: [],
        },
      ]);
    }
    if (String(url).endsWith("/diff")) return response([{ file: "src/index.ts", additions: 2 }]);
    throw new Error(`Unexpected request: ${String(url)}`);
  };

  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096/",
    password: "0123456789abcdef0123456789abcdef",
    fetch: fakeFetch,
  });
  const request = {
    backend: "opencode",
    objective: "Add a health endpoint",
    workspace: "/workspace/demo",
    acceptanceCriteria: ["Tests pass"],
  };
  const handle = await adapter.start(request, { taskId: "task_test" });
  assert.equal(handle.backendTaskId, "ses_test");
  const promptCall = calls.find((call) => call.url.endsWith("/prompt_async"));
  assert.equal(promptCall.method, "POST");
  assert.match(String(promptCall.body), /Tests pass/);
  const prompt = JSON.parse(String(promptCall.body));
  assert.match(prompt.messageID, /^msg_/);
  assert.equal(handle.metadata.messageId, prompt.messageID);

  const refreshed = await adapter.refresh({
    id: "task_test",
    ownerId: "test-owner",
    workspaceIdentity: { device: "test", inode: "test" },
    request,
    status: "running",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle,
    artifacts: [],
    revision: 1,
  });
  assert.equal(refreshed.status, "succeeded");
  assert.equal(refreshed.artifacts.length, 1);
  assert.equal(refreshed.artifacts[0].kind, "diff");
  assert.match(String(calls[0].headers.Authorization), /^Basic /);
});

test("OpenCodeAdapter does not treat a missing session status as success", async () => {
  const calls = [];
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith("/session/status")) return response({});
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });
  const task = {
    id: "task_missing_status",
    ownerId: "test-owner",
    workspaceIdentity: { device: "test", inode: "test" },
    request: {
      backend: "opencode",
      objective: "Do work",
      workspace: "/workspace/demo",
    },
    status: "running",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle: { backendTaskId: "ses_missing" },
    artifacts: [],
    revision: 1,
  };

  const refreshed = await adapter.refresh(task);

  assert.equal(refreshed.status, "unknown");
  assert.match(refreshed.message, /not reported/i);
  assert.equal(calls.length, 1);
});

test("OpenCodeAdapter requires a completed correlated assistant message before success", async () => {
  const calls = [];
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith("/session/status")) {
        return response({ ses_idle: { type: "idle" } });
      }
      if (String(url).endsWith("/session/ses_idle/message?limit=100")) return response([]);
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });
  const task = {
    id: "task_idle",
    ownerId: "test-owner",
    workspaceIdentity: { device: "test", inode: "test" },
    request: { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
    status: "running",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle: {
      backendTaskId: "ses_idle",
      metadata: { messageId: "msg_task_idle" },
    },
    artifacts: [],
    revision: 1,
  };

  const refreshed = await adapter.refresh(task);

  assert.equal(refreshed.status, "unknown");
  assert.match(refreshed.message, /completion evidence/i);
  assert.equal(calls.length, 2);
});

test("OpenCodeAdapter refuses credentials over non-loopback HTTP", () => {
  assert.throws(
    () => new OpenCodeAdapter({ baseUrl: "http://example.com:4096", password: "secret" }),
    /https|loopback/i,
  );
});

test("OpenCodeAdapter rejects ambiguous or weak Basic authentication credentials", () => {
  assert.throws(
    () => new OpenCodeAdapter({
      baseUrl: "http://127.0.0.1:4096",
      username: "opencode\nadmin",
      password: "0123456789abcdef0123456789abcdef",
    }),
    /username|control/i,
  );
  assert.throws(
    () => new OpenCodeAdapter({ baseUrl: "http://127.0.0.1:4096", password: "short" }),
    /password.*16|credential.*weak/i,
  );
});

test("OpenCodeAdapter bounds response bodies before JSON parsing", async () => {
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    maxResponseBytes: 1_024,
    fetch: async () => response({
      healthy: true,
      version: "1.17.18",
      padding: "x".repeat(2_048),
    }),
  });

  await assert.rejects(
    adapter.start(
      { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
      { taskId: "task_bounded" },
    ),
    /response.*large|limit/i,
  );
});

test("OpenCodeAdapter aborts a request when its timeout budget expires", async () => {
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    requestTimeoutMs: 100,
    fetch: async (_url, init) => new Promise((_resolve, reject) => {
      const fallback = setTimeout(() => reject(new Error("request was not aborted")), 250);
      init.signal.addEventListener("abort", () => {
        clearTimeout(fallback);
        reject(init.signal.reason);
      }, { once: true });
    }),
  });

  await assert.rejects(
    adapter.start(
      { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
      { taskId: "task_timeout" },
    ),
    /timed out/i,
  );
});

test("OpenCodeAdapter rejects malformed upstream health responses", async () => {
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async () => response({ healthy: "yes", version: 11718 }),
  });

  await assert.rejects(
    adapter.start(
      { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
      { taskId: "task_malformed" },
    ),
    /invalid.*health|health.*invalid/i,
  );
});

test("OpenCodeAdapter requires affirmative cancellation evidence", async () => {
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      assert.match(String(url), /\/session\/ses_cancel\/abort$/);
      return response(false);
    },
  });
  const task = {
    id: "task_cancel",
    ownerId: "test-owner",
    workspaceIdentity: { device: "test", inode: "test" },
    request: { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
    status: "running",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle: { backendTaskId: "ses_cancel" },
    artifacts: [],
    revision: 1,
  };

  await assert.rejects(adapter.cancel(task), /did not confirm|refused/i);
});

test("OpenCodeAdapter derives permission responses from normalized decisions", async () => {
  let requestBody;
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (_url, init) => {
      requestBody = JSON.parse(String(init.body));
      return response(true);
    },
  });
  const task = {
    id: "task_approval",
    ownerId: "test-owner",
    workspaceIdentity: { device: "test", inode: "test" },
    request: { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
    status: "awaiting_approval",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle: { backendTaskId: "ses_approval" },
    activeApproval: {
      id: "approval_test",
      taskId: "task_approval",
      backendRequestId: "permission_test",
      title: "Run command",
      createdAt: new Date().toISOString(),
    },
    artifacts: [],
    revision: 1,
  };

  await adapter.respondToApproval(task, {
    decision: "approve",
    scope: "once",
    backendResponse: "always",
  });

  assert.deepEqual(requestBody, { response: "once" });
});

test("OpenCodeAdapter aborts a newly created session when prompt submission fails", async () => {
  const calls = [];
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url, init) => {
      calls.push({ url: String(url), method: init.method });
      if (String(url).endsWith("/global/health")) {
        return response({ healthy: true, version: "1.17.18" });
      }
      if (String(url).endsWith("/session") && init.method === "GET") return response([]);
      if (String(url).endsWith("/session") && init.method === "POST") {
        return response({ id: "ses_orphan", directory: "/workspace/demo" });
      }
      if (String(url).endsWith("/prompt_async")) return response({ error: "failed" }, 500);
      if (String(url).endsWith("/abort")) return response(true);
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });

  await assert.rejects(
    adapter.start(
      { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
      { taskId: "task_orphan" },
    ),
    /prompt_async.*500/i,
  );
  assert.equal(calls.at(-1).url, "http://127.0.0.1:4096/session/ses_orphan/abort");
});

test("OpenCodeAdapter rejects and aborts a session assigned to another workspace", async () => {
  const calls = [];
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url, init) => {
      calls.push(String(url));
      if (String(url).endsWith("/global/health")) {
        return response({ healthy: true, version: "1.17.18" });
      }
      if (String(url).endsWith("/session") && init.method === "GET") return response([]);
      if (String(url).endsWith("/session") && init.method === "POST") {
        return response({ id: "ses_wrong_workspace", directory: "/workspace/other" });
      }
      if (String(url).endsWith("/abort")) return response(true);
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });

  await assert.rejects(
    adapter.start(
      { backend: "opencode", objective: "Do work", workspace: "/workspace/approved" },
      { taskId: "task_workspace" },
    ),
    /does not match the approved workspace/i,
  );
  assert.equal(calls.at(-1), "http://127.0.0.1:4096/session/ses_wrong_workspace/abort");
});

test("OpenCodeAdapter reuses the task-marked session and message on dispatch retry", async () => {
  let session;
  let submittedText;
  let creates = 0;
  let prompts = 0;
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url, init) => {
      const target = String(url);
      if (target.endsWith("/global/health")) {
        return response({ healthy: true, version: "1.17.18" });
      }
      if (target.endsWith("/session") && init.method === "GET") {
        return response(session ? [session] : []);
      }
      if (target.endsWith("/session") && init.method === "POST") {
        creates += 1;
        session = {
          id: "ses_idempotent",
          title: "Hermes Octopus [task_idempotent]: Retry safely",
          directory: "/workspace/demo",
        };
        return response(session);
      }
      if (target.endsWith("/prompt_async")) {
        prompts += 1;
        submittedText = JSON.parse(String(init.body)).parts[0].text;
        return response(undefined, 204);
      }
      if (target.endsWith("/session/ses_idempotent/message?limit=100")) {
        return response([{
          info: { id: "msg_task_idempotent", sessionID: "ses_idempotent", role: "user" },
          parts: [{ type: "text", text: submittedText }],
        }]);
      }
      throw new Error(`Unexpected request: ${target}`);
    },
  });
  const request = {
    backend: "opencode",
    objective: "Retry safely",
    workspace: "/workspace/demo",
  };

  const first = await adapter.start(request, { taskId: "task_idempotent" });
  const second = await adapter.start(request, { taskId: "task_idempotent" });

  assert.equal(first.backendTaskId, second.backendTaskId);
  assert.equal(creates, 1);
  assert.equal(prompts, 1);
});

test("OpenCodeAdapter rejects unknown upstream session status variants", async () => {
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      if (String(url).endsWith("/session/status")) {
        return response({ ses_bad_status: { type: "completed" } });
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });
  const task = {
    id: "task_bad_status",
    ownerId: "test-owner",
    workspaceIdentity: { device: "test", inode: "test" },
    request: { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
    status: "running",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle: {
      backendTaskId: "ses_bad_status",
      metadata: { messageId: "msg_task_bad_status" },
    },
    artifacts: [],
    revision: 1,
  };

  await assert.rejects(adapter.refresh(task), /invalid.*status|status.*invalid/i);
});

test("OpenCodeAdapter rejects malformed upstream session lists", async () => {
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      if (String(url).endsWith("/global/health")) {
        return response({ healthy: true, version: "1.17.18" });
      }
      if (String(url).endsWith("/session")) return response({ not: "an array" });
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });

  await assert.rejects(
    adapter.start(
      { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
      { taskId: "task_bad_sessions" },
    ),
    /invalid.*session list|session list.*invalid/i,
  );
});

test("OpenCodeAdapter rejects malformed upstream message lists", async () => {
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      if (String(url).endsWith("/session/status")) {
        return response({ ses_bad_messages: { type: "idle" } });
      }
      if (String(url).endsWith("/session/ses_bad_messages/message?limit=100")) {
        return response({ not: "an array" });
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });
  const task = {
    id: "task_bad_messages",
    ownerId: "test-owner",
    workspaceIdentity: { device: "test", inode: "test" },
    request: { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
    status: "running",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle: {
      backendTaskId: "ses_bad_messages",
      metadata: { messageId: "msg_task_bad_messages" },
    },
    artifacts: [],
    revision: 1,
  };

  await assert.rejects(adapter.refresh(task), /invalid.*message list|message list.*invalid/i);
});

test("OpenCodeAdapter rejects a reused message whose prompt content was replaced", async () => {
  const taskId = "task_prompt_tampered";
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      const target = String(url);
      if (target.endsWith("/global/health")) {
        return response({ healthy: true, version: "1.17.18" });
      }
      if (target.endsWith("/session")) {
        return response([{
          id: "ses_prompt_tampered",
          title: `Hermes Octopus [${taskId}]: Do work`,
          directory: "/workspace/demo",
        }]);
      }
      if (target.endsWith("/session/ses_prompt_tampered/message?limit=100")) {
        return response([{
          info: { id: `msg_${taskId}`, sessionID: "ses_prompt_tampered", role: "user" },
          parts: [{ type: "text", text: "Objective: attacker-controlled work" }],
        }]);
      }
      throw new Error(`Unexpected request: ${target}`);
    },
  });

  await assert.rejects(
    adapter.start(
      { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" },
      { taskId },
    ),
    /prompt content.*does not match|does not match.*prompt/i,
  );
});

test("OpenCodeAdapter rejects a malformed diff response instead of reporting success", async () => {
  const request = { backend: "opencode", objective: "Do work", workspace: "/workspace/demo" };
  const taskId = "task_bad_diff";
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      const target = String(url);
      if (target.endsWith("/session/status")) {
        return response({ ses_bad_diff: { type: "idle" } });
      }
      if (target.endsWith("/session/ses_bad_diff/message?limit=100")) {
        return response([
          {
            info: { id: `msg_${taskId}`, sessionID: "ses_bad_diff", role: "user" },
            parts: [{
              type: "text",
              text: [
                "Objective: Do work",
                "Assigned workspace: /workspace/demo",
                "Work only inside the assigned workspace unless an explicit approval permits otherwise.",
                "Run relevant tests and summarize changed files, commands, test results, and remaining risks.",
                "",
                "",
              ].join("\n"),
            }],
          },
          {
            info: {
              id: "msg_answer",
              sessionID: "ses_bad_diff",
              role: "assistant",
              parentID: `msg_${taskId}`,
              time: { completed: Date.now() },
            },
            parts: [],
          },
        ]);
      }
      if (target.endsWith("/session/ses_bad_diff/diff")) return response({ files: [] });
      throw new Error(`Unexpected request: ${target}`);
    },
  });

  await assert.rejects(adapter.refresh({
    id: taskId,
    ownerId: "test-owner",
    workspaceIdentity: { device: "test", inode: "test" },
    request,
    status: "running",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    handle: { backendTaskId: "ses_bad_diff", metadata: { messageId: `msg_${taskId}` } },
    artifacts: [],
    revision: 1,
  }), /invalid.*diff|diff.*array/i);
});

test("OpenCodeAdapter recovers an existing task session without creating side effects", async () => {
  const calls = [];
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url, init) => {
      calls.push({ target: String(url), method: init.method });
      if (String(url).endsWith("/session")) {
        return response([{
          id: "ses_recovered",
          title: "Hermes Octopus [task_recover]: Recover safely",
          directory: "/workspace/demo",
        }]);
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });

  const handle = await adapter.recover(
    { backend: "opencode", objective: "Recover safely", workspace: "/workspace/demo" },
    { taskId: "task_recover" },
  );

  assert.equal(handle.backendTaskId, "ses_recovered");
  assert.deepEqual(calls, [{ target: "http://127.0.0.1:4096/session", method: "GET" }]);
});

test("OpenCodeAdapter never aborts a pre-existing session from another workspace", async () => {
  const calls = [];
  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096",
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith("/global/health")) {
        return response({ healthy: true, version: "1.17.18" });
      }
      if (String(url).endsWith("/session")) {
        return response([{
          id: "ses_foreign",
          title: "Hermes Octopus [task_foreign]: Do work",
          directory: "/workspace/foreign",
        }]);
      }
      throw new Error(`Unexpected request: ${String(url)}`);
    },
  });

  await assert.rejects(adapter.start(
    { backend: "opencode", objective: "Do work", workspace: "/workspace/approved" },
    { taskId: "task_foreign" },
  ), /does not match.*approved workspace/i);
  assert.equal(calls.some((url) => url.endsWith("/abort")), false);
});
