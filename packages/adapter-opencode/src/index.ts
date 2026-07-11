import type {
  ApprovalDecision,
  BackendRefreshResult,
  BackendTaskHandle,
  ExecutionBackend,
  JsonValue,
  TaskArtifact,
  TaskRequest,
  TaskSnapshot,
} from "@hermes-octopus/contracts";

export interface OpenCodeAdapterOptions {
  baseUrl: string;
  username?: string;
  password?: string;
  reviewUrl?: string;
  fetch?: typeof globalThis.fetch;
  titlePrefix?: string;
}

interface OpenCodeHealth {
  healthy: boolean;
  version: string;
}

interface OpenCodeSession {
  id: string;
  title?: string;
  directory?: string;
  version?: string;
  share?: { url?: string };
}

type OpenCodeSessionStatus =
  | { type: "idle" }
  | { type: "busy" }
  | { type: "retry"; attempt?: number; message?: string; next?: number };

type OpenCodeStatusMap = Record<string, OpenCodeSessionStatus>;

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, "")}${path}`;
}

function buildPrompt(request: TaskRequest): string {
  const acceptance = request.acceptanceCriteria?.length
    ? `\n\nAcceptance criteria:\n${request.acceptanceCriteria.map((item) => `- ${item}`).join("\n")}`
    : "";
  const context = request.context && Object.keys(request.context).length
    ? `\n\nStructured context:\n${JSON.stringify(request.context, null, 2)}`
    : "";
  return [
    `Objective: ${request.objective}`,
    `Assigned workspace: ${request.workspace}`,
    "Work only inside the assigned workspace unless an explicit approval permits otherwise.",
    "Run relevant tests and summarize changed files, commands, test results, and remaining risks.",
    acceptance,
    context,
  ].join("\n");
}

function artifactId(sessionId: string, suffix: string): string {
  return `opencode_${sessionId}_${suffix}`;
}

export class OpenCodeAdapter implements ExecutionBackend {
  readonly kind = "opencode" as const;
  readonly #baseUrl: string;
  readonly #reviewUrl: string | undefined;
  readonly #fetch: typeof globalThis.fetch;
  readonly #authorization?: string;
  readonly #titlePrefix: string;

  constructor(options: OpenCodeAdapterOptions) {
    if (!options.baseUrl.trim()) throw new Error("OpenCode baseUrl is required.");
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#reviewUrl = options.reviewUrl;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#titlePrefix = options.titlePrefix ?? "Hermes Octopus";
    if (options.password !== undefined) {
      const username = options.username ?? "opencode";
      this.#authorization = `Basic ${btoa(`${username}:${options.password}`)}`;
    }
  }

  async start(request: TaskRequest): Promise<BackendTaskHandle> {
    const health = await this.#request<OpenCodeHealth>("GET", "/global/health");
    if (!health.healthy) throw new Error("OpenCode server reported an unhealthy state.");

    const title = request.title?.trim() || request.objective.trim().slice(0, 80);
    const session = await this.#request<OpenCodeSession>("POST", "/session", {
      title: `${this.#titlePrefix}: ${title}`,
    });
    if (!session.id) throw new Error("OpenCode session creation returned no session ID.");

    await this.#request<void>("POST", `/session/${encodeURIComponent(session.id)}/prompt_async`, {
      parts: [{ type: "text", text: buildPrompt(request) }],
    });

    const metadata: Record<string, JsonValue> = {
      serverVersion: health.version,
      baseUrl: this.#baseUrl,
    };
    if (session.directory) metadata.directory = session.directory;

    const handle: BackendTaskHandle = {
      backendTaskId: session.id,
      metadata,
    };
    const reviewUrl = session.share?.url || this.#reviewUrl;
    if (reviewUrl) handle.reviewUrl = reviewUrl;
    return handle;
  }

  async refresh(task: TaskSnapshot): Promise<BackendRefreshResult> {
    const sessionId = task.handle?.backendTaskId;
    if (!sessionId) throw new Error("OpenCode task has no backend session ID.");
    const statuses = await this.#request<OpenCodeStatusMap>("GET", "/session/status");
    const status = statuses[sessionId] ?? { type: "idle" as const };

    if (status.type === "busy") {
      return { status: "running", message: "OpenCode session is busy." };
    }
    if (status.type === "retry") {
      const detail = status.message ? `: ${status.message}` : "";
      return {
        status: "running",
        message: `OpenCode is retrying attempt ${status.attempt ?? "unknown"}${detail}`,
      };
    }

    const diffs = await this.#request<unknown[]>(
      "GET",
      `/session/${encodeURIComponent(sessionId)}/diff`,
    );
    const artifacts: TaskArtifact[] = [];
    if (diffs.length > 0) {
      artifacts.push({
        id: artifactId(sessionId, "diff"),
        kind: "diff",
        title: "OpenCode session file differences",
        mediaType: "application/json",
        data: diffs as JsonValue,
      });
    }
    if (task.handle?.reviewUrl) {
      artifacts.push({
        id: artifactId(sessionId, "review"),
        kind: "review-link",
        title: "OpenCode review link",
        uri: task.handle.reviewUrl,
      });
    }
    return {
      status: "succeeded",
      message: "OpenCode session is idle; execution is ready for review.",
      artifacts,
    };
  }

  async cancel(task: TaskSnapshot): Promise<void> {
    const sessionId = task.handle?.backendTaskId;
    if (!sessionId) return;
    await this.#request<boolean>("POST", `/session/${encodeURIComponent(sessionId)}/abort`);
  }

  async respondToApproval(task: TaskSnapshot, decision: ApprovalDecision): Promise<void> {
    const sessionId = task.handle?.backendTaskId;
    const permissionId = task.activeApproval?.backendRequestId;
    if (!sessionId || !permissionId) throw new Error("OpenCode approval correlation is incomplete.");
    const response = decision.backendResponse
      ?? (decision.decision === "reject" ? "reject" : decision.scope === "session" ? "always" : "once");
    await this.#request<boolean>(
      "POST",
      `/session/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`,
      { response },
    );
  }

  async #request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.#authorization) headers.Authorization = this.#authorization;

    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await this.#fetch(joinUrl(this.#baseUrl, path), init);
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`OpenCode ${method} ${path} failed with ${response.status}${text ? `: ${text}` : ""}`);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }
}
