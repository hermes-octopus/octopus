# RFC-0003: Permission and approval model

- **Status:** Proposed
- **Created:** 2026-07-11

## Principles

- default-deny for host-level or project-external authority;
- every approval belongs to one Octopus task and one backend request;
- approvals are explicit, authenticated, and single-use;
- the UI may normalize presentation while preserving backend semantics;
- no backend may silently broaden an approval scope.

## Initial normalized decisions

- approve once;
- approve for the current backend session;
- reject.

Backend adapters translate normalized decisions into backend-native values and record that translation without persisting secrets.

## High-risk categories

- destructive commands;
- dependency installation or executable download;
- access outside the assigned workspace;
- credential access;
- Git commit or push;
- network access beyond an allowlist;
- long-running background processes;
- changes to deployment or production systems.
