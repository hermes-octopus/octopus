import { OpenCodeAdapter } from "@hermes-octopus/adapter-opencode";
import { TaskService } from "@hermes-octopus/core";
import { MemoryTaskStore } from "@hermes-octopus/task-store";

const workspace = process.cwd();
const adapterOptions = {
  baseUrl: process.env.OPENCODE_BASE_URL ?? "http://127.0.0.1:4096",
};
if (process.env.OPENCODE_SERVER_USERNAME) {
  adapterOptions.username = process.env.OPENCODE_SERVER_USERNAME;
  adapterOptions.password = process.env.OPENCODE_SERVER_PASSWORD;
}
const service = new TaskService(new MemoryTaskStore(), [
  new OpenCodeAdapter(adapterOptions),
]);

const actor = {
  id: "local-example-user",
  workspaceRoots: [workspace],
  scopes: ["tasks:create", "tasks:read", "tasks:refresh", "tasks:cancel", "tasks:approve"],
};
const task = await service.createTask(
  actor,
  {
    backend: "opencode",
    objective: "Analyze the repository and report the three highest-priority technical risks.",
    workspace,
    acceptanceCriteria: ["Do not modify files", "Include evidence for each risk"],
  },
  { idempotencyKey: `example-${crypto.randomUUID()}` },
);

console.log(task);
