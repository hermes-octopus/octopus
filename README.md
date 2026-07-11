# Hermes Octopus

[中文说明](README.zh-CN.md)

Hermes Octopus is a task control bridge between Hermes and independent execution backends. The upstream projects remain separate processes, repositories, configurations, and release lifecycles.

> Projects stay independent. Tasks move freely.

## Execution paths

```text
Direct:  Hermes -> Octopus -> OpenCode
Managed: Hermes -> Octopus -> OpenWork -> OpenCode (planned, explicitly unavailable today)
```

Every task selects exactly one backend. Octopus never controls the same OpenCode session directly and through OpenWork.

## Implemented today

- strict runtime contracts for tasks, approvals, persisted records, gateway requests, MCP tool inputs, and OpenCode responses;
- identity-scoped workspace authorization, operation scopes, ownership checks, and workspace identity revalidation before side effects;
- a durable SQLite task store with atomic snapshots/events, authenticated records, schema migrations, compare-and-swap revisions, cross-instance leases, and bounded progress-event retention;
- an in-memory store with the same behavioral contract for tests and disposable local use;
- idempotent task creation and deterministic OpenCode session/message correlation;
- explicit dispatch, approval-resolution, cancellation, unknown, and evidence-backed terminal states;
- a bounded OpenCode HTTP adapter with timeouts, redirect/origin controls, response-size limits, runtime validation, and fail-closed cancellation/approval semantics;
- an authenticated Web-standard gateway handler and transport-neutral Hermes/MCP tool handlers;
- an OpenWork adapter that deliberately rejects calls until the managed API contract is implemented and tested.

This repository does **not** yet include a concrete MCP server process, a complete HTTP server executable, sandbox orchestration, or the OpenWork managed adapter. The exported handlers are designed to be mounted in authenticated host processes. Do not advertise those planned capabilities as implemented.

## Repository layout

```text
apps/gateway/                 Authenticated Web-standard gateway handler
packages/contracts/           Task, event, approval, artifact, and store contracts
packages/core/                Authorization, routing, state machine, and side-effect control
packages/task-store/          Memory and durable SQLite implementations
packages/adapter-opencode/    Direct OpenCode backend
packages/adapter-openwork/    Explicitly unavailable managed backend
packages/transport-mcp/       Validated Hermes-facing tool handlers
integrations/hermes-skill/    Hermes skill instructions
docs/reviews/                 Two-round adversarial review evidence
scripts/                      Verification and upstream monitoring
```

## Development

Requirements:

- Node.js 22 through 26;
- npm 10 or newer.

```bash
npm ci
npm run verify
```

`better-sqlite3` is a native dependency. CI validates Node.js 22 and 24. Production builds must use a supported Node.js version and should build artifacts on the target platform.

## Safe direct-mode setup

Run OpenCode independently, preferably on loopback. Remote plaintext HTTP with credentials is rejected by the adapter.

```bash
OPENCODE_SERVER_PASSWORD="use-a-secret-manager-value" \
  opencode serve --hostname 127.0.0.1 --port 4096
```

For durable use, create `SqliteTaskStore` with:

- an absolute, canonical database path in a protected directory;
- a secret `integrityKey` containing at least 32 bytes, supplied by a secret manager;
- a backup policy for the database and integrity key;
- one isolated Git worktree per concurrent coding task.

The gateway requires explicit identities. Each identity has a unique high-entropy bearer token, explicit task scopes, and its own authorized workspace roots. TLS, rate limiting, request concurrency limits, and network access controls belong at the hosting reverse proxy or service boundary.

See [security model](docs/security-model.md), [architecture](docs/architecture.md), and [review results](docs/reviews/FINAL_REVIEW.md).

## Upstream baseline

Recorded on 2026-07-11:

| Project | Version | Release tag | Status |
|---|---:|---|---|
| Hermes | 0.18.2 | `v2026.7.7.2` | integration target |
| OpenCode | 1.17.18 | `v1.17.18` | direct adapter target; real-environment certification pending |
| OpenWork | 0.17.20 | `v0.17.20` | planned managed-adapter target |

The lock file records targets, not production compatibility certification. See [`upstreams.lock.yaml`](upstreams.lock.yaml).

## License and independence

MIT. Hermes Octopus is not an official project of Nous Research, OpenCode, or OpenWork. See [`LICENSE`](LICENSE) and [`NOTICE.md`](NOTICE.md).
