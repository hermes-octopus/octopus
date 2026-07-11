# 🐙 Hermes Octopus

[中文说明](README.zh-CN.md)

**A lightweight control bridge between Hermes and independent execution backends.**

Hermes Octopus lets Hermes launch, observe, approve, cancel, and summarize coding work performed by OpenCode directly or by OpenCode managed through OpenWork. The upstream projects remain separate processes, repositories, configurations, and release lifecycles.

> Projects stay independent. Tasks move freely.

## Why this project exists

Hermes already provides desktop and messaging entry points, memory, scheduling, and general-purpose orchestration. OpenCode specializes in repository-level software engineering. OpenWork adds an optional managed workspace and operator interface around OpenCode.

Hermes Octopus connects these layers without merging their source trees.

## Execution modes

```text
Direct mode
Hermes → Octopus → OpenCode

Managed mode
Hermes → Octopus → OpenWork → OpenCode
```

A task selects one mode at creation time. Octopus never controls the same OpenCode task both directly and through OpenWork.

## Current scope

The repository begins with:

- backend-neutral task and event contracts;
- a task lifecycle service;
- an in-memory task store for early development;
- an OpenCode HTTP adapter skeleton using the documented server API;
- an OpenWork adapter placeholder for the second milestone;
- transport-neutral Hermes tool handlers;
- a Web-standard gateway handler;
- upstream version metadata and update monitoring;
- RFCs, security boundaries, and compatibility policy.

## Repository layout

```text
apps/gateway/                 Web-standard gateway handler
packages/contracts/           Stable task, event, approval, and artifact contracts
packages/core/                Task routing and lifecycle state machine
packages/task-store/          Storage implementations
packages/adapter-opencode/    Direct OpenCode backend
packages/adapter-openwork/    Managed OpenWork backend (planned)
packages/transport-mcp/       Hermes-facing tool handlers and future MCP binding
integrations/hermes-skill/    Hermes skill instructions
scripts/                      Verification and upstream monitoring
docs/rfcs/                    Architecture proposals
```

## Local development

Requirements:

- Node.js 22 or newer
- npm 10 or newer
- Python 3.11 or newer for upstream monitoring

```bash
npm install
npm test
```

The OpenCode adapter expects an independently running OpenCode server. The server should normally remain bound to localhost or a private network and use authentication when remote access is unavoidable.

```bash
OPENCODE_SERVER_PASSWORD=change-me opencode serve --hostname 127.0.0.1 --port 4096
```

## Upstream baseline

Release metadata recorded on 2026-07-11:

| Project | Version | Release tag | Integration status |
|---|---:|---|---|
| Hermes | 0.18.2 | `v2026.7.7.2` | contract work planned |
| OpenCode | 1.17.18 | `v1.17.18` | first adapter target |
| OpenWork | 0.17.20 | `v0.17.20` | second adapter target |

See [`upstreams.lock.yaml`](upstreams.lock.yaml). Recorded release metadata is not a claim that the full compatibility matrix has already passed.

## Project rules

1. Every task has one controlling execution path.
2. Hermes owns the user's overall goal; the selected backend owns its execution session.
3. Octopus owns task identity, normalized state, approval forwarding, and audit events.
4. Credentials are injected narrowly and never copied into task transcripts.
5. Upstream source is not copied into this repository.
6. Upstream releases are proposed and tested before becoming supported defaults.

## Roadmap

- **M0 — Foundation:** contracts, governance, security model, CI, release watcher.
- **M1 — OpenCode direct mode:** create, refresh, approve, cancel, diff, and result summary.
- **M2 — Shared desktop and IM task identity:** the same Octopus task works through all Hermes entry points.
- **M3 — OpenWork managed mode:** workspace selection, managed execution, and review links.
- **M4 — Compatibility automation:** tested version matrix and release reports.

See [`ROADMAP.md`](ROADMAP.md) for acceptance criteria.

## License

MIT. See [`LICENSE`](LICENSE).

## Independence notice

Hermes Octopus is not an official project of Nous Research, OpenCode, or OpenWork. See [`NOTICE.md`](NOTICE.md).
