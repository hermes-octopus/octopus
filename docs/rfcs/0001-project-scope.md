# RFC-0001: Project scope and non-goals

- **Status:** Proposed
- **Created:** 2026-07-11

## Decision

Hermes Octopus is a lightweight bridge and task control plane. It connects Hermes to OpenCode directly and, optionally, to OpenCode through OpenWork.

## Goals

- one task contract across Hermes desktop and IM entry points;
- normalized execution state, approval, cancellation, and artifacts;
- independent installation and upgrades for all upstream projects;
- adapter-based extensibility to future executors;
- explicit compatibility testing.

## Non-goals

- merging upstream repositories;
- replacing Hermes conversation and memory;
- replacing OpenCode's coding loop;
- replacing OpenWork's managed workspace UI;
- maintaining permanent downstream forks;
- exposing backend servers directly to the public internet;
- supporting multiple controlling backends for one task.
