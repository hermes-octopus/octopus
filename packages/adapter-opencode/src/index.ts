import type {
  ApprovalDecision,
  BackendRefreshResult,
  BackendStartContext,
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
  requestTimeoutMs?: number;
  maxResponseBytes?: number;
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

interface OpenCodeMessage {
  info: {
    id: string;
    sessionID: string;
    role: "user" | "assistant";
    parentID?: string;
    time?: { completed?: number };
    error?: unknown;
  };
  parts: unknown[];
}

function upstreamRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`OpenCode returned an invalid ${label} response.`);
  }
  return value as Record<string, unknown>;
}

function parseHealth(value: unknown): OpenCodeHealth {
  const input = upstreamRecord(value, "health");
  if (
    typeof input.healthy !== "boolean"
    || typeof input.version !== "string"
    || !input.version
    || input.version.length > 100
  ) {
    throw new Error("OpenCode returned an invalid health response.");
  }
  return { healthy: input.healthy, version: input.version };
}

function parseStatusMap(value: unknown): OpenCodeStatusMap {
  const input = upstreamRecord(value, "session status");
  const entries = Object.entries(input);
  if (entries.length > 10_000) {
    throw new Error("OpenCode returned an invalid session status response.");
  }
  const statuses: OpenCodeStatusMap = {};
  for (const [sessionId, rawStatus] of entries) {
    if (!sessionId || sessionId.length > 200) {
      throw new Error("OpenCode returned an invalid session status response.");
    }
    const status = upstreamRecord(rawStatus, "session status");
    if (status.type === "idle" || status.type === "busy") {
      statuses[sessionId] = { type: status.type };
      continue;
    }
    if (status.type === "retry") {
      if (
        (status.attempt !== undefined && (!Number.isSafeInteger(status.attempt) || Number(status.attempt) < 0))
        || (status.message !== undefined && (typeof status.message !== "string" || status.message.length > 2_000))
        || (status.next !== undefined && (typeof status.next !== "number" || !Number.isFinite(status.next)))
      ) {
        throw new Error("OpenCode returned an invalid session status response.");
      }
      const retry: Extract<OpenCodeSessionStatus, { type: "retry" }> = { type: "retry" };
      if (typeof status.attempt === "number") retry.attempt = status.attempt;
      if (typeof status.message === "string") retry.message = status.message;
      if (typeof status.next === "number") retry.next = status.next;
      statuses[sessionId] = retry;
      continue;
    }
    throw new Error("OpenCode returned an invalid session status response.");
  }
  return statuses;
}

function parseSession(value: unknown): OpenCodeSession {
  const input = upstreamRecord(value, "session");
  if (typeof input.id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(input.id)) {
    throw new Error("OpenCode returned an invalid session response.");
  }
  const session: OpenCodeSession = { id: input.id };
  for (const field of ["title", "directory", "version"] as const) {
    const fieldValue = input[field];
    if (fieldValue !== undefined) {
      if (typeof fieldValue !== "string" || fieldValue.length > 4_096) {
        throw new Error("OpenCode returned an invalid session response.");
      }
      session[field] = fieldValue;
    }
  }
  if (input.share !== undefined) {
    const share = upstreamRecord(input.share, "session share");
    if (share.url !== undefined) {
      if (typeof share.url !== "string" || share.url.length > 4_096) {
        throw new Error("OpenCode returned an invalid session response.");
      }
      let shareUrl: URL;
      try {
        shareUrl = new URL(share.url);
      } catch {
        throw new Error("OpenCode returned an invalid session response.");
      }
      if (shareUrl.protocol !== "https:" && shareUrl.protocol !== "http:") {
        throw new Error("OpenCode returned an invalid session response.");
      }
      session.share = { url: share.url };
    } else {
      session.share = {};
    }
  }
  return session;
}

function parseSessionList(value: unknown): OpenCodeSession[] {
  if (!Array.isArray(value) || value.length > 10_000) {
    throw new Error("OpenCode returned an invalid session list response.");
  }
  try {
    return value.map(parseSession);
  } catch {
    throw new Error("OpenCode returned an invalid session list response.");
  }
}

function parseMessageList(value: unknown): OpenCodeMessage[] {
  if (!Array.isArray(value) || value.length > 1_000) {
    throw new Error("OpenCode returned an invalid message list response.");
  }
  try {
    return value.map((rawMessage) => {
      const message = upstreamRecord(rawMessage, "message");
      const info = upstreamRecord(message.info, "message info");
      if (
        typeof info.id !== "string"
        || !/^[A-Za-z0-9_-]{1,200}$/.test(info.id)
        || typeof info.sessionID !== "string"
        || !/^[A-Za-z0-9_-]{1,200}$/.test(info.sessionID)
        || (info.role !== "user" && info.role !== "assistant")
        || !Array.isArray(message.parts)
        || message.parts.length > 10_000
      ) {
        throw new Error("invalid");
      }
      const parsedInfo: OpenCodeMessage["info"] = {
        id: info.id,
        sessionID: info.sessionID,
        role: info.role,
      };
      if (info.parentID !== undefined) {
        if (typeof info.parentID !== "string" || info.parentID.length > 200) throw new Error("invalid");
        parsedInfo.parentID = info.parentID;
      }
      if (info.time !== undefined) {
        const time = upstreamRecord(info.time, "message time");
        if (
          time.completed !== undefined
          && (typeof time.completed !== "number" || !Number.isFinite(time.completed))
        ) {
          throw new Error("invalid");
        }
        parsedInfo.time = {};
        if (typeof time.completed === "number") parsedInfo.time.completed = time.completed;
      }
      if (info.error !== undefined) parsedInfo.error = info.error;
      return { info: parsedInfo, parts: message.parts };
    });
  } catch {
    throw new Error("OpenCode returned an invalid message list response.");
  }
}

function parseDiffList(value: unknown): JsonValue[] {
  if (!Array.isArray(value)) throw new Error("Invalid OpenCode diff response: expected an array.");
  if (value.length > 256) throw new Error("Invalid OpenCode diff response: too many entries.");
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new Error("Invalid OpenCode diff response: content is not serializable.");
  }
  if (Buffer.byteLength(serialized) > 4 * 1_024 * 1_024) {
    throw new Error("Invalid OpenCode diff response: content exceeds the artifact limit.");
  }
  return JSON.parse(serialized) as JsonValue[];
}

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

function userPromptText(message: OpenCodeMessage): string | undefined {
  const textParts: string[] = [];
  for (const rawPart of message.parts) {
    if (typeof rawPart !== "object" || rawPart === null || Array.isArray(rawPart)) continue;
    const part = rawPart as Record<string, unknown>;
    if (part.type === "text" && part.synthetic !== true && typeof part.text === "string") {
      textParts.push(part.text);
    }
  }
  return textParts.length === 1 ? textParts[0] : undefined;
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
  readonly #requestTimeoutMs: number;
  readonly #maxResponseBytes: number;

  constructor(options: OpenCodeAdapterOptions) {
    if (!options.baseUrl.trim()) throw new Error("OpenCode baseUrl is required.");
    let baseUrl: URL;
    try {
      baseUrl = new URL(options.baseUrl);
    } catch {
      throw new Error("OpenCode baseUrl must be an absolute HTTP or HTTPS URL.");
    }
    if (baseUrl.protocol !== "http:" && baseUrl.protocol !== "https:") {
      throw new Error("OpenCode baseUrl must use HTTP or HTTPS.");
    }
    if (baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash) {
      throw new Error("OpenCode baseUrl must not contain credentials, a query, or a fragment.");
    }
    const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
    if (baseUrl.protocol === "http:" && !loopbackHosts.has(baseUrl.hostname)) {
      throw new Error("OpenCode requires HTTPS unless the server is on a loopback address.");
    }
    this.#baseUrl = baseUrl.href.replace(/\/$/, "");
    this.#reviewUrl = options.reviewUrl;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#titlePrefix = options.titlePrefix ?? "Hermes Octopus";
    this.#requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.#maxResponseBytes = options.maxResponseBytes ?? 4 * 1_024 * 1_024;
    if (
      !Number.isSafeInteger(this.#requestTimeoutMs)
      || this.#requestTimeoutMs < 100
      || this.#requestTimeoutMs > 300_000
    ) {
      throw new Error("OpenCode requestTimeoutMs must be between 100 and 300000.");
    }
    if (
      !Number.isSafeInteger(this.#maxResponseBytes)
      || this.#maxResponseBytes < 1_024
      || this.#maxResponseBytes > 16 * 1_024 * 1_024
    ) {
      throw new Error("OpenCode maxResponseBytes must be between 1024 and 16777216.");
    }
    if (options.username !== undefined && options.password === undefined) {
      throw new Error("OpenCode username cannot be configured without a password.");
    }
    if (options.password !== undefined) {
      const username = options.username ?? "opencode";
      if (!/^[\x21-\x39\x3B-\x7E]{1,128}$/.test(username)) {
        throw new Error("OpenCode username must be printable ASCII without control characters or colons.");
      }
      if (
        options.password.length < 16
        || options.password.length > 1_024
        || /[\u0000-\u001F\u007F]/.test(options.password)
      ) {
        throw new Error("OpenCode password must contain 16 to 1024 characters without controls.");
      }
      this.#authorization = `Basic ${Buffer.from(`${username}:${options.password}`, "utf8").toString("base64")}`;
    }
  }

  async start(request: TaskRequest, context: BackendStartContext): Promise<BackendTaskHandle> {
    const health = parseHealth(await this.#request<unknown>("GET", "/global/health"));
    if (!health.healthy) throw new Error("OpenCode server reported an unhealthy state.");

    const correlatedTitle = this.#correlatedTitle(request, context);
    const sessions = parseSessionList(await this.#request<unknown>("GET", "/session"));
    const matchingSessions = sessions.filter((candidate) => candidate.title === correlatedTitle);
    if (matchingSessions.length > 1) {
      throw new Error("OpenCode returned multiple sessions for the same Octopus task.");
    }
    let session = matchingSessions[0];
    const created = !session;
    if (!session) {
      session = parseSession(await this.#request<unknown>("POST", "/session", {
        title: correlatedTitle,
      }));
    }
    if (!session.id) throw new Error("OpenCode session creation returned no session ID.");
    const assignedDirectory = session.directory?.replace(/[\\/]+$/, "");
    const approvedWorkspace = request.workspace.replace(/[\\/]+$/, "");
    if (!assignedDirectory || assignedDirectory !== approvedWorkspace) {
      if (created) {
        try {
          await this.#abortSession(session.id);
        } catch (cleanupError) {
          throw new AggregateError(
            [cleanupError],
            "OpenCode assigned an unexpected workspace and the new session could not be confirmed aborted.",
          );
        }
      }
      throw new Error("OpenCode session directory does not match the approved workspace.");
    }

    const messageId = `msg_${context.taskId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    const promptText = buildPrompt(request);
    let promptAlreadySubmitted = false;
    if (!created) {
      const messages = parseMessageList(await this.#request<unknown>(
        "GET",
        `/session/${encodeURIComponent(session.id)}/message?limit=100`,
      ));
      const correlatedMessage = messages.find(
        (message) => message.info.id === messageId
          && message.info.sessionID === session.id
          && message.info.role === "user",
      );
      if (correlatedMessage && userPromptText(correlatedMessage) !== promptText) {
        throw new Error("OpenCode reused message prompt content does not match the Octopus task.");
      }
      promptAlreadySubmitted = correlatedMessage !== undefined;
    }
    try {
      if (!promptAlreadySubmitted) {
        await this.#request<void>("POST", `/session/${encodeURIComponent(session.id)}/prompt_async`, {
          messageID: messageId,
          parts: [{ type: "text", text: promptText }],
        });
      }
    } catch (submissionError) {
      if (!created) throw submissionError;
      try {
        await this.#abortSession(session.id);
      } catch (cleanupError) {
        throw new AggregateError(
          [submissionError, cleanupError],
          "OpenCode prompt submission failed and the new session could not be confirmed aborted.",
        );
      }
      throw submissionError;
    }

    const metadata: Record<string, JsonValue> = {
      serverVersion: health.version,
      baseUrl: this.#baseUrl,
      messageId,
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

  async recover(
    request: TaskRequest,
    context: BackendStartContext,
  ): Promise<BackendTaskHandle | undefined> {
    const correlatedTitle = this.#correlatedTitle(request, context);
    const sessions = parseSessionList(await this.#request<unknown>("GET", "/session"));
    const matchingSessions = sessions.filter((candidate) => candidate.title === correlatedTitle);
    if (matchingSessions.length > 1) {
      throw new Error("OpenCode returned multiple sessions for the same Octopus task.");
    }
    const session = matchingSessions[0];
    if (!session) return undefined;
    const assignedDirectory = session.directory?.replace(/[\\/]+$/, "");
    const approvedWorkspace = request.workspace.replace(/[\\/]+$/, "");
    if (!assignedDirectory || assignedDirectory !== approvedWorkspace) {
      throw new Error("OpenCode recovered session directory does not match the approved workspace.");
    }
    const messageId = `msg_${context.taskId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    const metadata: Record<string, JsonValue> = {
      baseUrl: this.#baseUrl,
      messageId,
      directory: assignedDirectory,
    };
    const handle: BackendTaskHandle = { backendTaskId: session.id, metadata };
    const reviewUrl = session.share?.url || this.#reviewUrl;
    if (reviewUrl) handle.reviewUrl = reviewUrl;
    return handle;
  }

  #correlatedTitle(request: TaskRequest, context: BackendStartContext): string {
    const title = request.title?.trim() || request.objective.trim().slice(0, 80);
    return `${this.#titlePrefix} [${context.taskId}]: ${title}`;
  }

  async refresh(task: TaskSnapshot): Promise<BackendRefreshResult> {
    const sessionId = task.handle?.backendTaskId;
    if (!sessionId) throw new Error("OpenCode task has no backend session ID.");
    const statuses = parseStatusMap(await this.#request<unknown>("GET", "/session/status"));
    const status = statuses[sessionId];
    if (!status) {
      return {
        status: "unknown",
        message: "The OpenCode session was not reported in the status response.",
      };
    }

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

    const messageId = task.handle?.metadata?.messageId;
    if (typeof messageId !== "string" || !messageId) {
      return {
        status: "unknown",
        message: "OpenCode completion evidence cannot be correlated because the task message ID is missing.",
      };
    }
    const messages = parseMessageList(await this.#request<unknown>(
      "GET",
      `/session/${encodeURIComponent(sessionId)}/message?limit=100`,
    ));
    const submittedMessage = messages.find(
      (message) => message.info.id === messageId
        && message.info.sessionID === sessionId
        && message.info.role === "user",
    );
    if (submittedMessage && userPromptText(submittedMessage) !== buildPrompt(task.request)) {
      throw new Error("OpenCode correlated message prompt content does not match the Octopus task.");
    }
    const completion = messages.find(
      (message) => message.info.sessionID === sessionId
        && message.info.role === "assistant"
        && message.info.parentID === messageId
        && typeof message.info.time?.completed === "number",
    );
    if (!submittedMessage || !completion) {
      return {
        status: "unknown",
        message: "OpenCode is idle but did not provide correlated completion evidence.",
      };
    }
    if (completion.info.error !== undefined) {
      return {
        status: "failed",
        message: "OpenCode completed the task with an execution error.",
        error: "The correlated OpenCode assistant message contains an execution error.",
      };
    }

    const diffs = parseDiffList(await this.#request<unknown>(
      "GET",
      `/session/${encodeURIComponent(sessionId)}/diff`,
    ));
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
    await this.#abortSession(sessionId);
  }

  async #abortSession(sessionId: string): Promise<void> {
    const cancelled = await this.#request<unknown>(
      "POST",
      `/session/${encodeURIComponent(sessionId)}/abort`,
    );
    if (cancelled !== true) throw new Error("OpenCode did not confirm session cancellation.");
  }

  async respondToApproval(task: TaskSnapshot, decision: ApprovalDecision): Promise<void> {
    const sessionId = task.handle?.backendTaskId;
    const permissionId = task.activeApproval?.backendRequestId;
    if (!sessionId || !permissionId) throw new Error("OpenCode approval correlation is incomplete.");
    const response = decision.decision === "reject"
      ? "reject"
      : decision.scope === "session"
        ? "always"
        : "once";
    const accepted = await this.#request<unknown>(
      "POST",
      `/session/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`,
      { response },
    );
    if (accepted !== true) throw new Error("OpenCode did not confirm the approval response.");
  }

  async #request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.#authorization) headers.Authorization = this.#authorization;

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(new Error("OpenCode request timed out.")),
      this.#requestTimeoutMs,
    );
    const init: RequestInit = { method, headers, redirect: "manual", signal: controller.signal };
    if (body !== undefined) init.body = JSON.stringify(body);
    let response: Response;
    try {
      response = await this.#fetch(joinUrl(this.#baseUrl, path), init);
    } catch (error) {
      if (controller.signal.aborted) throw new Error("OpenCode request timed out.");
      throw error;
    } finally {
      clearTimeout(timeout);
    }
    if (response.url) {
      const responseUrl = new URL(response.url);
      const configuredUrl = new URL(this.#baseUrl);
      if (responseUrl.origin !== configuredUrl.origin) {
        throw new Error("OpenCode response origin does not match the configured server.");
      }
    }
    const text = await this.#readResponse(response);
    if (!response.ok) {
      throw new Error(`OpenCode ${method} ${path} failed with ${response.status}${text ? `: ${text}` : ""}`);
    }
    if (response.status === 204) return undefined as T;
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`OpenCode ${method} ${path} returned invalid JSON.`);
    }
  }

  async #readResponse(response: Response): Promise<string> {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > this.#maxResponseBytes) {
        await reader.cancel("response body limit exceeded").catch(() => undefined);
        throw new Error(`OpenCode response exceeded the ${this.#maxResponseBytes}-byte limit.`);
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
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("OpenCode response was not valid UTF-8.");
    }
  }
}
