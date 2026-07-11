import {
  ContractValidationError,
  parseApprovalDecision,
  parseTaskRequest,
  TASK_SCOPES,
  type TaskActor,
  type TaskScope,
} from "@hermes-octopus/contracts";
import {
  TaskAuthorizationError,
  TaskIdempotencyConflictError,
  TaskNotFoundError,
  WorkspaceAuthorizationError,
  type TaskService,
} from "@hermes-octopus/core";
import { createHash } from "node:crypto";
import path from "node:path";

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value, null, 2), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export interface GatewayIdentity {
  id: string;
  token: string;
  workspaceRoots: string[];
  scopes: TaskScope[];
}

export interface GatewayOptions {
  identities: GatewayIdentity[];
  maxRequestBodyBytes?: number;
}

class GatewayHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "GatewayHttpError";
  }
}

function tokenDigest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

type AuthenticatedIdentity = Omit<GatewayIdentity, "token">;

function eventPageOptions(url: URL): { cursor?: string; limit?: number } {
  const allowed = new Set(["cursor", "limit"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length !== 1) {
      throw new GatewayHttpError(400, `Invalid event pagination parameter: ${key}`);
    }
  }
  const options: { cursor?: string; limit?: number } = {};
  const cursor = url.searchParams.get("cursor");
  if (cursor !== null) {
    if (!/^evt_[A-Za-z0-9_-]{1,200}$/.test(cursor)) {
      throw new GatewayHttpError(400, "Event cursor is invalid.");
    }
    options.cursor = cursor;
  }
  const rawLimit = url.searchParams.get("limit");
  if (rawLimit !== null) {
    const limit = Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new GatewayHttpError(400, "Event page limit must be between 1 and 200.");
    }
    options.limit = limit;
  }
  return options;
}

function taskListOptions(url: URL): { limit?: number } {
  for (const key of url.searchParams.keys()) {
    if (key !== "limit" || url.searchParams.getAll(key).length !== 1) {
      throw new GatewayHttpError(400, `Invalid task list parameter: ${key}`);
    }
  }
  const rawLimit = url.searchParams.get("limit");
  if (rawLimit === null) return {};
  const limit = Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new GatewayHttpError(400, "Task list limit must be between 1 and 200.");
  }
  return { limit };
}

async function authenticate(
  request: Request,
  identitiesByDigest: Map<string, AuthenticatedIdentity>,
): Promise<AuthenticatedIdentity | undefined> {
  const authorization = request.headers.get("authorization");
  const match = /^Bearer ([^\s]+)$/.exec(authorization ?? "");
  if (!match) return undefined;
  return identitiesByDigest.get(tokenDigest(match[1]!));
}

async function readJson(request: Request, maximumBytes: number): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new GatewayHttpError(415, "Content-Type must be application/json.");
  }
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new GatewayHttpError(400, "Content-Length is invalid.");
    }
    if (length > maximumBytes) throw new GatewayHttpError(413, "Request body is too large.");
  }
  if (!request.body) throw new GatewayHttpError(400, "Request body is required.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel("request body limit exceeded").catch(() => undefined);
      throw new GatewayHttpError(413, "Request body is too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new GatewayHttpError(400, "Request body must contain valid UTF-8 JSON.");
  }
}

function assertNoRequestBody(request: Request): void {
  const declaredLength = request.headers.get("content-length");
  const transferEncoding = request.headers.get("transfer-encoding");
  if (
    request.body !== null
    || (declaredLength !== null && declaredLength !== "0")
    || transferEncoding !== null
  ) {
    throw new GatewayHttpError(400, "A request body is not allowed on this route.");
  }
}

function validatedTaskId(value: string): string {
  if (!/^task_[A-Za-z0-9_-]{1,200}$/.test(value)) {
    throw new GatewayHttpError(400, "Task ID is invalid.");
  }
  return value;
}

/**
 * Framework-neutral request handler. Deployment packages can bind it to Node,
 * Bun, Deno, a serverless platform, or a desktop sidecar.
 */
export function createGatewayHandler(service: TaskService, options: GatewayOptions) {
  if (!options.identities.length) {
    throw new Error("At least one gateway identity is required.");
  }
  const identityIds = new Set<string>();
  const identitiesByDigest = new Map<string, AuthenticatedIdentity>();
  const maximumBodyBytes = options.maxRequestBodyBytes ?? 64 * 1_024;
  if (!Number.isSafeInteger(maximumBodyBytes) || maximumBodyBytes < 1_024 || maximumBodyBytes > 1_048_576) {
    throw new Error("maxRequestBodyBytes must be between 1024 and 1048576.");
  }
  for (const identity of options.identities) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(identity.id) || identityIds.has(identity.id)) {
      throw new Error("Gateway identity IDs must be safe, non-empty, and unique.");
    }
    if (
      identity.token.length < 32
      || identity.token.length > 4_096
      || /[^\x21-\x7E]/.test(identity.token)
    ) {
      throw new Error(
        `Gateway token for ${identity.id} must contain 32 to 4096 printable ASCII characters without controls.`,
      );
    }
    const digest = tokenDigest(identity.token);
    if (identitiesByDigest.has(digest)) {
      throw new Error("Gateway identity tokens must be unique credentials.");
    }
    if (
      !identity.workspaceRoots.length
      || identity.workspaceRoots.length > 100
      || identity.workspaceRoots.some(
        (root) => typeof root !== "string" || root.length > 4_096 || !path.isAbsolute(root),
      )
      || new Set(identity.workspaceRoots).size !== identity.workspaceRoots.length
    ) {
      throw new Error(
        `Gateway identity ${identity.id} must have unique absolute workspace roots.`,
      );
    }
    if (
      !identity.scopes.length
      || identity.scopes.some((scope) => !TASK_SCOPES.includes(scope))
      || new Set(identity.scopes).size !== identity.scopes.length
    ) {
      throw new Error(`Gateway identity ${identity.id} must have valid, unique task scopes.`);
    }
    identityIds.add(identity.id);
    identitiesByDigest.set(digest, {
      id: identity.id,
      workspaceRoots: structuredClone(identity.workspaceRoots),
      scopes: structuredClone(identity.scopes),
    });
  }

  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);

    try {
      if (request.method === "GET" && url.pathname === "/health") {
        return json({ healthy: true, service: "hermes-octopus" });
      }

      const identity = await authenticate(request, identitiesByDigest);
      if (!identity) {
        return json({ error: "Unauthorized" }, 401);
      }
      const actor: TaskActor = {
        id: identity.id,
        workspaceRoots: structuredClone(identity.workspaceRoots),
        scopes: structuredClone(identity.scopes),
      };

      if (segments[0] !== "v1" || segments[1] !== "tasks") {
        return json({ error: "Not found" }, 404);
      }

      if (request.method === "POST" && segments.length === 2) {
        const taskRequest = parseTaskRequest(await readJson(request, maximumBodyBytes));
        const idempotencyKey = request.headers.get("idempotency-key");
        const createOptions: { idempotencyKey?: string } = {};
        if (idempotencyKey !== null) {
          if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,199}$/.test(idempotencyKey)) {
            throw new GatewayHttpError(400, "Idempotency-Key must contain 16 to 200 safe characters.");
          }
          createOptions.idempotencyKey = idempotencyKey;
        }
        const task = await service.createTask(actor, taskRequest, createOptions);
        return json(task, task.status === "failed" ? 502 : 202);
      }

      if (request.method === "GET" && segments.length === 2) {
        return json(await service.listTasks(actor, taskListOptions(url)));
      }

      const rawTaskId = segments[2];
      if (!rawTaskId) return json({ error: "Task ID is required." }, 400);
      const taskId = validatedTaskId(rawTaskId);

      if (request.method === "GET" && segments.length === 3 && !url.search) {
        return json(await service.getTask(actor, taskId));
      }
      if (request.method === "GET" && segments.length === 4 && segments[3] === "events") {
        return json(await service.listEvents(actor, taskId, eventPageOptions(url)));
      }
      if (request.method === "POST" && segments.length === 4 && segments[3] === "refresh" && !url.search) {
        assertNoRequestBody(request);
        return json(await service.refreshTask(actor, taskId));
      }
      if (request.method === "POST" && segments.length === 4 && segments[3] === "cancel" && !url.search) {
        assertNoRequestBody(request);
        return json(await service.cancelTask(actor, taskId));
      }
      if (request.method === "POST" && segments.length === 4 && segments[3] === "approval" && !url.search) {
        const decision = parseApprovalDecision(await readJson(request, maximumBodyBytes));
        return json(await service.respondToApproval(actor, taskId, decision));
      }
      return json({ error: "Not found" }, 404);
    } catch (error) {
      if (error instanceof TaskNotFoundError) return json({ error: error.message }, 404);
      if (error instanceof TaskAuthorizationError) return json({ error: "Forbidden" }, 403);
      if (error instanceof TaskIdempotencyConflictError) {
        return json({ error: error.message }, 409);
      }
      if (error instanceof WorkspaceAuthorizationError) return json({ error: "Forbidden" }, 403);
      if (error instanceof GatewayHttpError) return json({ error: error.message }, error.status);
      if (error instanceof ContractValidationError) return json({ error: error.message }, 400);
      return json({ error: "Internal server error" }, 500);
    }
  };
}
