# Security model

## Protected assets

Source code and history, task prompts and artifacts, workspace paths, model and Git credentials, terminal authority, approval decisions, executor endpoints, and identity tokens.

## Enforced invariants

1. No task side effect occurs without an authenticated actor and the required scope.
2. Task reads and mutations are restricted to the owning identity.
3. Workspace authorization is identity-specific, based on canonical real paths, and rechecked with device/inode identity before every backend side effect.
4. One task has one immutable backend route.
5. Task intent and audit events are committed atomically before uncertain external operations where possible.
6. Shared-store leases prevent concurrent backend side effects on one task; revisions prevent lost state updates.
7. Success, cancellation, and approval resolution require correlated evidence. Uncertainty remains non-terminal.
8. All HTTP, MCP, persistence, and upstream response boundaries perform runtime validation and capacity checks.
9. OpenCode response origin cannot move outside the configured origin; authenticated remote plaintext HTTP is rejected.
10. OpenWork calls fail explicitly until the managed adapter is implemented.

## Credential handling

- Gateway bearer tokens must be unique and high entropy; duplicate tokens are rejected at startup.
- OpenCode Basic credentials reject controls, ambiguous usernames, missing passwords, and weak passwords.
- SQLite record integrity keys must contain at least 32 bytes and come from a secret manager.
- Secrets must not be placed in task context, events, source files, command lines visible to other users, or release archives.
- Error messages are length-bounded and redact common credential labels, but callers must still avoid embedding secrets in arbitrary exception text.

## Resource controls

Implemented controls include bounded gateway request bodies, strict JSON media type, paginated task/events reads, bounded task lists, bounded artifacts, bounded OpenCode responses, request timeouts, bounded structured JSON complexity, and progress-event retention.

The hosting service or reverse proxy must additionally enforce connection limits, per-identity rate limits, TLS, maximum header/URL sizes, network allowlists, and process-level resource quotas. The execution environment must enforce filesystem, command, network, and credential isolation; prompt instructions are never considered a sandbox.

## Deployment rules

- Bind OpenCode to loopback or a private authenticated network.
- Use one isolated Git worktree or sandbox per concurrent writable task.
- Protect the SQLite parent directory from replacement and unauthorized access.
- Back up the database and integrity key separately, then test restoration.
- Use a lease duration longer than the maximum configured backend operation timeout. The built-in default is five minutes; custom backends must remain within that budget or introduce lease renewal.
- Do not expose the transport-neutral MCP handlers without an authenticated connection boundary that supplies the actor.
- Treat the unauthenticated health endpoint as liveness only; do not include sensitive diagnostics.

## Explicit non-capabilities

This repository does not yet provide a complete MCP daemon, a complete gateway server process, sandbox orchestration, encrypted application-level storage, or an OpenWork adapter. Those capabilities are not implied by the handler and interface packages.
