# Architecture

## Responsibility boundaries

- **Hermes** owns the user goal, conversation, memory, scheduling, desktop entry, and IM entry.
- **Octopus core** owns task identity, route selection, authorization, normalized state, approval/cancellation intent, audit events, and backend correlation.
- **OpenCode** owns one direct coding session, file changes, commands, and tests.
- **OpenWork** will own managed workspaces and the internal OpenCode lifecycle when that adapter is implemented. Octopus must never bypass it in managed mode.

## Side-effect flow

```text
authenticated actor
  -> runtime contract validation
  -> identity scope and task ownership check
  -> canonical real-path and workspace identity check
  -> atomic intent/event persistence
  -> per-task process lock
  -> shared-store task lease
  -> selected backend operation
  -> runtime validation of backend evidence
  -> compare-and-swap task/event transaction
```

The process lock prevents duplicate operations inside one service instance. The shared-store lease prevents simultaneous backend side effects across service instances. The revision compare-and-swap is the final state-write guard; it is not treated as a substitute for side-effect serialization.

## State model

- `dispatching`: creation intent is durable; backend correlation may still require reconciliation.
- `running`: a correlated backend handle exists, but completion has not been proven.
- `awaiting_approval`: a backend request is correlated to this task.
- `resolving_approval`: the authenticated response intent is durable; backend confirmation is pending.
- `cancelling`: cancellation intent is durable; backend confirmation is pending.
- `unknown`: the backend response is unavailable, malformed, or insufficient to prove a terminal state.
- `succeeded`, `failed`, `cancelled`: terminal states backed by explicit local or backend evidence.

Idle is not success. Sending a cancellation request is not cancellation. A network error after dispatch is not proof that dispatch failed.

## Persistence

`SqliteTaskStore` provides:

- schema-versioned transactional migration;
- atomic snapshot and event updates;
- task revision compare-and-swap;
- identity-scoped idempotency lookup;
- HMAC-SHA256 authentication of persisted snapshots and events;
- database path identity checks;
- expiring cross-instance task leases;
- bounded retention for `task.progress` events while preserving lifecycle and audit events.

The integrity key authenticates records; it does not encrypt task content. Filesystem permissions, volume encryption, key management, backups, and restore tests remain deployment responsibilities.

## Adapter rules

Adapters do not depend on each other. The core does not depend on backend packages. A task route is immutable. Direct OpenCode retries reuse deterministic task/session/message correlation. OpenWork remains explicit `NotImplemented` until its managed API has contract and end-to-end tests.

## Hosting boundary

The repository exports a Web-standard gateway handler and transport-neutral MCP handlers, not complete network daemons. The hosting process must provide TLS termination, rate and concurrency limits, lifecycle shutdown, secret injection, and observability. These are deployment boundaries, not silently assumed features.
