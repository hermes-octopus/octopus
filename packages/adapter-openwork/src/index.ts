import type {
  ApprovalDecision,
  BackendRefreshResult,
  BackendStartContext,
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
 * Explicitly unavailable adapter boundary. It reserves the managed-mode route
 * without pretending the OpenWork API contract has been implemented, and it
 * deliberately fails rather than falling through to direct OpenCode control.
 */
export class OpenWorkAdapter implements ExecutionBackend {
  readonly kind = "openwork" as const;

  async start(_request: TaskRequest, _context: BackendStartContext): Promise<BackendTaskHandle> {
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
