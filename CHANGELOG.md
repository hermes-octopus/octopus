# Changelog

All notable changes are documented here. Semantic Versioning begins with the first public release.

## [Unreleased]

### Added

- Identity-scoped task authorization and workspace roots.
- Runtime validation for HTTP, MCP, persistence, and OpenCode response boundaries.
- Durable SQLite task storage with schema migrations, HMAC record authentication, CAS revisions, cross-instance leases, and progress-event retention.
- Idempotent task creation and deterministic OpenCode session/message reconciliation.
- Evidence-based dispatch, approval, cancellation, unknown, and terminal states.
- Bounded OpenCode HTTP transport with timeout, origin, redirect, UTF-8, and response-size controls.
- Adversarial tests covering authorization, path replacement, concurrency, restart, tampering, malformed responses, resource limits, and credential ambiguity.

### Changed

- Gateway is fail-closed and requires explicitly configured identities and unique bearer tokens.
- MCP handlers now validate all tool arguments and return valid structured-content objects.
- CI runs strict checks on Node.js 22 and 24, audits production dependencies, and pins third-party actions to commit SHAs.
- Documentation now distinguishes implemented handlers from complete deployable servers and planned OpenWork support.

### Security

- Prevented workspace escape, cross-identity task access, false terminal states, duplicate cross-instance side effects, database record tampering, response memory exhaustion, unsafe artifact metadata, and weak/ambiguous upstream credentials.

### Not implemented

- OpenWork managed execution.
- Concrete MCP and HTTP daemon processes.
- Sandbox orchestration and deployment-layer TLS/rate limiting.
