import type {
  ApprovalDecision,
  BackendRefreshResult,
  BackendTaskHandle,
  ExecutionBackend,
  TaskRequest,
  TaskSnapshot,
} from "@hermes-octopus/contracts";

export class OpenWorkAdapterNotImplementedError extends Error {
  constructor() {
    super("OpenWork managed mode is planned for milestone M3 and is not implemented yet.");
    this.name = "OpenWorkAdapterNotImplementedError";
  }
}

/**
 * Contract-complete placeholder that keeps OpenWork isolated behind its own adapter.
 * It deliberately fails rather than falling through to direct OpenCode control.
 */
export class OpenWorkAdapter implements ExecutionBackend {
  readonly kind = "openwork" as const;

  async start(_request: TaskRequest): Promise<BackendTaskHandle> {
    throw new OpenWorkAdapterNotImplementedError();
  }

  async refresh(_task: TaskSnapshot): Promise<BackendRefreshResult> {
    throw new OpenWorkAdapterNotImplementedError();
  }

  async cancel(_task: TaskSnapshot): Promise<void> {
    throw new OpenWorkAdapterNotImplementedError();
  }

  async respondToApproval(_task: TaskSnapshot, _decision: ApprovalDecision): Promise<void> {
    throw new OpenWorkAdapterNotImplementedError();
  }
}
