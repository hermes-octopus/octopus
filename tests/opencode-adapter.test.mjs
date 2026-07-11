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
    if (String(url).endsWith("/session") && init.method === "POST") {
      return response({ id: "ses_test", directory: "/workspace/demo" });
    }
    if (String(url).endsWith("/prompt_async")) return response(undefined, 204);
    if (String(url).endsWith("/session/status")) return response({});
    if (String(url).endsWith("/diff")) return response([{ file: "src/index.ts", additions: 2 }]);
    throw new Error(`Unexpected request: ${String(url)}`);
  };

  const adapter = new OpenCodeAdapter({
    baseUrl: "http://127.0.0.1:4096/",
    password: "secret",
    fetch: fakeFetch,
  });
  const request = {
    backend: "opencode",
    objective: "Add a health endpoint",
    workspace: "/workspace/demo",
    acceptanceCriteria: ["Tests pass"],
  };
  const handle = await adapter.start(request);
  assert.equal(handle.backendTaskId, "ses_test");
  assert.equal(calls[2].method, "POST");
  assert.match(String(calls[2].body), /Tests pass/);

  const refreshed = await adapter.refresh({
    id: "task_test",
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
