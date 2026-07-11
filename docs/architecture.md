# Architecture

## Context

Hermes Octopus connects an orchestration/user-entry layer to one selected execution backend. It does not replace Hermes, OpenCode, or OpenWork and does not embed their source code.

## Components

### Hermes

Owns the user's overall objective, conversation, memory, scheduling, desktop entry point, and IM entry points.

### Octopus core

Owns:

- an immutable task identifier;
- the selected backend route;
- normalized lifecycle state;
- approval and cancellation routing;
- normalized events and artifacts;
- backend/session correlation metadata;
- compatibility and audit records.

### OpenCode adapter

Owns translation between Octopus contracts and the OpenCode server API. OpenCode owns the coding session, file modifications, command execution, and tests.

### OpenWork adapter

Owns translation between Octopus contracts and the OpenWork managed environment. In managed mode, OpenWork—not Octopus—controls the internal OpenCode process and session.

## Mandatory invariants

1. A task has one backend for its full lifetime.
2. Direct mode and managed mode never control the same OpenCode session.
3. Backend-native identifiers are metadata; the Octopus task ID is the cross-entry-point identity.
4. Approval responses are authenticated, single-use, and tied to a task plus backend request ID.
5. A backend cannot access a workspace unless policy assigned it to the task.
6. Credentials are referenced or injected; they are not persisted in task events.

## Initial request flow

```text
Hermes
  │ create_task
  ▼
Octopus TaskService
  │ validates route and policy
  ▼
Selected adapter
  │ creates backend session and submits prompt
  ▼
OpenCode or OpenWork
```

Status is refreshed manually in the foundation implementation. Event-stream ingestion and durable workers are M1 work.

## Package dependency direction

```text
contracts ← task-store
contracts ← core
contracts ← adapter-opencode
contracts ← adapter-openwork
contracts + core ← transport-mcp
core + adapters + store ← gateway
```

Adapters must not depend on each other. Core must not depend on backend-specific packages.
