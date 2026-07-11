# Roadmap / 路线图

## M0 — Foundation / 基础建设

Acceptance criteria:

- public project scope and non-goals are documented;
- stable task, event, approval, and artifact contracts exist;
- CI builds and tests the monorepo;
- upstream release metadata is recorded and monitored;
- security boundaries and disclosure process are documented;
- no upstream source is vendored.

## M1 — OpenCode direct mode / OpenCode 直连模式

Acceptance criteria:

- create an OpenCode session through the documented HTTP API;
- submit a task asynchronously;
- normalize busy, retry, idle, error, and cancellation states;
- collect file diffs and result summaries;
- forward permission requests and decisions;
- cancel a running session;
- preserve Octopus task identity across service restarts after persistent storage lands;
- cover the adapter with contract and end-to-end tests.

## M2 — Shared Hermes entry points / Hermes 多入口共用

Acceptance criteria:

- Hermes Desktop and at least one IM channel create the same task contract;
- users can query a task from a different Hermes entry point;
- mobile messages contain milestones and approvals rather than raw tool spam;
- task completion generates a concise result plus a detailed review link;
- authorization is bound to the Hermes user and deployment policy.

## M3 — OpenWork managed mode / OpenWork 托管模式

Acceptance criteria:

- OpenWork is a separate adapter behind the same contracts;
- workspace selection is explicit;
- OpenWork exclusively controls its internal OpenCode session;
- approvals and artifacts are normalized;
- a professional review link is returned;
- direct and managed mode pass the same contract suite.

## M4 — Compatibility automation / 兼容自动化

Acceptance criteria:

- upstream releases are detected automatically;
- update proposals never change production defaults automatically;
- a compatibility matrix covers start, status, approval, cancellation, recovery, and artifacts;
- releases publish supported upstream versions and known limitations;
- incompatible upstream updates block Hermes Octopus release promotion.
