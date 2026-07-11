# OpenCode: Ingest SSE events and normalize lifecycle state

Replace status-only refresh with durable event ingestion while retaining polling as recovery.

## Acceptance criteria

- busy, retry, idle, error, permission, diff, and message events are correlated by session;
- reconnect behavior is defined;
- duplicate events are idempotent;
- raw model reasoning is not copied into mobile notifications;
- a lost stream can recover by querying server state.
