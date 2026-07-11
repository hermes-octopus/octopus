import {
  ContractValidationError,
  parseApprovalDecision,
  parseTaskRequest,
  type JsonValue,
  type TaskActor,
} from "@hermes-octopus/contracts";
import type { TaskService } from "@hermes-octopus/core";

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, JsonValue>;
  isError?: boolean;
}

function record(
  value: unknown,
  allowed: readonly string[],
  label: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ContractValidationError(`${label} must be an object.`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new ContractValidationError(`${label} must be a plain object.`);
  }
  const input = value as Record<string, unknown>;
  const unknown = Object.keys(input).find((key) => !allowed.includes(key));
  if (unknown) throw new ContractValidationError(`${label} contains unknown field: ${unknown}`);
  return input;
}

function taskId(value: unknown): string {
  if (typeof value !== "string" || !/^task_[A-Za-z0-9_-]{1,200}$/.test(value)) {
    throw new ContractValidationError("Task ID is invalid.");
  }
  return value;
}

function pageLimit(value: unknown, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > 200) {
    throw new ContractValidationError(`${label} must be an integer between 1 and 200.`);
  }
  return Number(value);
}

function result(value: unknown): ToolResult {
  const text = JSON.stringify(value, null, 2);
  if (text === undefined) throw new Error("Tool result is not JSON serializable.");
  const normalized = JSON.parse(text) as JsonValue;
  return {
    content: [{ type: "text", text }],
    structuredContent: { result: normalized },
  };
}

/**
 * Transport-neutral handlers. The authenticated actor is supplied by the MCP
 * connection boundary; tool arguments never control identity or authorization.
 */
export function createHermesToolHandlers(service: TaskService, actor: TaskActor) {
  return {
    async octopus_create_task(input: unknown): Promise<ToolResult> {
      return result(await service.createTask(actor, parseTaskRequest(input)));
    },

    async octopus_get_task(input: unknown): Promise<ToolResult> {
      const parsed = record(input, ["taskId", "refresh"], "Get-task input");
      if (parsed.refresh !== undefined && typeof parsed.refresh !== "boolean") {
        throw new ContractValidationError("Get-task refresh must be a boolean.");
      }
      const id = taskId(parsed.taskId);
      const task = parsed.refresh
        ? await service.refreshTask(actor, id)
        : await service.getTask(actor, id);
      return result(task);
    },

    async octopus_list_tasks(input: unknown = {}): Promise<ToolResult> {
      const parsed = record(input, ["limit"], "List-tasks input");
      const limit = pageLimit(parsed.limit, "Task limit");
      return result(await service.listTasks(actor, limit === undefined ? {} : { limit }));
    },

    async octopus_get_events(input: unknown): Promise<ToolResult> {
      const parsed = record(input, ["taskId", "cursor", "limit"], "Get-events input");
      if (
        parsed.cursor !== undefined
        && (typeof parsed.cursor !== "string" || !/^evt_[A-Za-z0-9_-]{1,200}$/.test(parsed.cursor))
      ) {
        throw new ContractValidationError("Event cursor is invalid.");
      }
      const limit = pageLimit(parsed.limit, "Event limit");
      const options: { cursor?: string; limit?: number } = {};
      if (parsed.cursor !== undefined) options.cursor = parsed.cursor;
      if (limit !== undefined) options.limit = limit;
      return result(await service.listEvents(actor, taskId(parsed.taskId), options));
    },

    async octopus_cancel_task(input: unknown): Promise<ToolResult> {
      const parsed = record(input, ["taskId"], "Cancel-task input");
      return result(await service.cancelTask(actor, taskId(parsed.taskId)));
    },

    async octopus_respond_to_approval(input: unknown): Promise<ToolResult> {
      const parsed = record(input, ["taskId", "decision"], "Approval-response input");
      return result(await service.respondToApproval(
        actor,
        taskId(parsed.taskId),
        parseApprovalDecision(parsed.decision),
      ));
    },
  };
}
