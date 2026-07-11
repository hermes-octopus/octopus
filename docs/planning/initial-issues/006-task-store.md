# Core: Add a durable task and event store

Replace the in-memory development store with a restart-safe implementation.

## Acceptance criteria

- task and event records survive process restart;
- writes are atomic;
- credentials are not persisted;
- schema migration strategy exists;
- concurrent task updates use revision checks or transactions.
