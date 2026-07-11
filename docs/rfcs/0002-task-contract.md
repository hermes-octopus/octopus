# RFC-0002: Task and event contract

- **Status:** Proposed
- **Created:** 2026-07-11

## Task identity

Octopus creates the canonical task ID. Hermes conversation IDs and backend session IDs are correlations, not replacements.

## States

- `queued`
- `running`
- `awaiting_approval`
- `succeeded`
- `failed`
- `cancelled`
- `unknown`

Terminal states are `succeeded`, `failed`, and `cancelled`.

## Events

Events are append-only records with task ID, event type, timestamp, message, and redacted data. The first implementation uses an in-memory store; durable ordering and replay are future work.

## Artifacts

Artifacts may represent diffs, files, test reports, logs, summaries, or review links. Large artifact content should eventually live outside the event record and be referenced by URI plus checksum.
