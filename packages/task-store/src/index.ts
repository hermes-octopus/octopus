import type { TaskEvent, TaskSnapshot, TaskStore } from "@hermes-octopus/contracts";

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class MemoryTaskStore implements TaskStore {
  readonly #tasks = new Map<string, TaskSnapshot>();
  readonly #events = new Map<string, TaskEvent[]>();

  async saveTask(task: TaskSnapshot): Promise<void> {
    this.#tasks.set(task.id, clone(task));
  }

  async getTask(taskId: string): Promise<TaskSnapshot | undefined> {
    const task = this.#tasks.get(taskId);
    return task ? clone(task) : undefined;
  }

  async listTasks(): Promise<TaskSnapshot[]> {
    return [...this.#tasks.values()]
      .map(clone)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async appendEvent(event: TaskEvent): Promise<void> {
    const events = this.#events.get(event.taskId) ?? [];
    events.push(clone(event));
    this.#events.set(event.taskId, events);
  }

  async listEvents(taskId: string): Promise<TaskEvent[]> {
    return (this.#events.get(taskId) ?? []).map(clone);
  }
}
