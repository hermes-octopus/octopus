import type { ApprovalDecision, TaskRequest } from "@hermes-octopus/contracts";
import { TaskNotFoundError, type TaskService } from "@hermes-octopus/core";

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

async function readJson<T>(request: Request): Promise<T> {
  try {
    return await request.json() as T;
  } catch {
    throw new Error("Request body must contain valid JSON.");
  }
}

/**
 * Framework-neutral request handler. Deployment packages can bind it to Node,
 * Bun, Deno, a serverless platform, or a desktop sidecar.
 */
export function createGatewayHandler(service: TaskService) {
  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);

    try {
      if (request.method === "GET" && url.pathname === "/health") {
        return json({ healthy: true, service: "hermes-octopus" });
      }

      if (segments[0] !== "v1" || segments[1] !== "tasks") {
        return json({ error: "Not found" }, 404);
      }

      if (request.method === "POST" && segments.length === 2) {
        const task = await service.createTask(await readJson<TaskRequest>(request));
        return json(task, task.status === "failed" ? 502 : 202);
      }

      if (request.method === "GET" && segments.length === 2) {
        return json(await service.listTasks());
      }

      const taskId = segments[2];
      if (!taskId) return json({ error: "Task ID is required." }, 400);

      if (request.method === "GET" && segments.length === 3) {
        return json(await service.getTask(taskId));
      }
      if (request.method === "GET" && segments[3] === "events") {
        return json(await service.listEvents(taskId));
      }
      if (request.method === "POST" && segments[3] === "refresh") {
        return json(await service.refreshTask(taskId));
      }
      if (request.method === "POST" && segments[3] === "cancel") {
        return json(await service.cancelTask(taskId));
      }
      if (request.method === "POST" && segments[3] === "approval") {
        const decision = await readJson<ApprovalDecision>(request);
        return json(await service.respondToApproval(taskId, decision));
      }
      return json({ error: "Not found" }, 404);
    } catch (error) {
      if (error instanceof TaskNotFoundError) return json({ error: error.message }, 404);
      const message = error instanceof Error ? error.message : String(error);
      return json({ error: message }, 400);
    }
  };
}
