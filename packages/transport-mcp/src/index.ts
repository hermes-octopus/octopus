import type { ApprovalDecision, JsonValue, TaskRequest } from "@hermes-octopus/contracts";
import type { TaskService } from "@hermes-octopus/core";

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, JsonValue>;
  isError?: boolean;
}

function result(value: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    structuredContent: value as Record<string, JsonValue>,
  };
}

/**
 * Transport-neutral handlers. A concrete MCP SDK binding can expose these as tools
 * without changing the core service or backend adapters.
 */
export function createHermesToolHandlers(service: TaskService) {
  return {
    async octopus_create_task(input: TaskRequest): Promise<ToolResult> {
      return result(await service.createTask(input));
    },

    async octopus_get_task(input: { taskId: string; refresh?: boolean }): Promise<ToolResult> {
      const task = input.refresh
        ? await service.refreshTask(input.taskId)
        : await service.getTask(input.taskId);
      return result(task);
    },

    async octopus_list_tasks(): Promise<ToolResult> {
      return result(await service.listTasks());
    },

    async octopus_get_events(input: { taskId: string }): Promise<ToolResult> {
      return result(await service.listEvents(input.taskId));
    },

    async octopus_cancel_task(input: { taskId: string }): Promise<ToolResult> {
      return result(await service.cancelTask(input.taskId));
    },

    async octopus_respond_to_approval(
      input: { taskId: string; decision: ApprovalDecision },
    ): Promise<ToolResult> {
      return result(await service.respondToApproval(input.taskId, input.decision));
    },
  };
}
