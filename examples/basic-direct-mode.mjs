import { OpenCodeAdapter } from "@hermes-octopus/adapter-opencode";
import { TaskService } from "@hermes-octopus/core";
import { MemoryTaskStore } from "@hermes-octopus/task-store";

const service = new TaskService(new MemoryTaskStore(), [
  new OpenCodeAdapter({
    baseUrl: process.env.OPENCODE_BASE_URL ?? "http://127.0.0.1:4096",
    username: process.env.OPENCODE_SERVER_USERNAME,
    password: process.env.OPENCODE_SERVER_PASSWORD,
  }),
]);

const task = await service.createTask({
  backend: "opencode",
  objective: "Analyze the repository and report the three highest-priority technical risks.",
  workspace: process.cwd(),
  acceptanceCriteria: ["Do not modify files", "Include evidence for each risk"],
});

console.log(task);
