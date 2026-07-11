# RFC-0002: Task and event contract

- **Status:** Implemented for the current direct-mode scope
- **Created:** 2026-07-11
- **Updated:** 2026-07-11 after two-round adversarial review

## Identity and route

Octopus creates the canonical task ID. The owning identity and selected backend are persisted with the task. Hermes conversation IDs and backend session IDs are correlations, not replacements. The backend route cannot change during a task lifetime.

## States

`queued`, `dispatching`, `running`, `awaiting_approval`, `resolving_approval`, `cancelling`, `succeeded`, `failed`, `cancelled`, and `unknown`.

Only `succeeded`, `failed`, and `cancelled` are terminal. A terminal transition requires evidence; network ambiguity maps to a recoverable non-terminal state.

## Events

Events include a task ID, authenticated actor ID, type, timestamp, bounded message, and bounded JSON data. Task snapshot transitions and their events are one store transaction. Event reads use stable pagination. Old `task.progress` events are retained up to a configured bound; lifecycle, approval, artifact, failure, cancellation, and success audit events are not pruned by that policy.

## Concurrency

Within one instance, operations serialize through a task lock. Across instances sharing a store, an expiring task lease serializes external side effects. Snapshot updates use revision compare-and-swap. Idempotency keys are scoped to identity and bound to a canonical request fingerprint.

## Artifacts

Artifact count, serialized bytes, cumulative retention, identifiers, media types, checksums, and URI schemes are bounded and validated. Large durable artifact bodies should live in a separately authenticated artifact store; the current task snapshot is intentionally limited to small normalized artifacts.
