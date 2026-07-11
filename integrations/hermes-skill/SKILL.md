---
name: hermes-octopus
description: Delegate coding tasks from Hermes to a selected Hermes Octopus execution backend while preserving task identity, approvals, and result summaries.
---

# Hermes Octopus skill

Use Hermes Octopus when a user asks Hermes to analyze, modify, test, or review a software repository through OpenCode directly or through an OpenWork-managed workspace.

## Backend selection

Choose `opencode` by default for a local or already-managed single workspace.

Choose `openwork` only when the deployment explicitly requires OpenWork workspace management, remote nodes, sandboxing, or its professional operator interface.

Never select both backends for one task.

## Before creating a task

Confirm or infer:

- the exact workspace;
- the objective;
- measurable acceptance criteria;
- whether network access, dependency installation, destructive operations, Git commit, or Git push may be required;
- the requested backend when the deployment offers more than one.

Do not place credentials in the task objective or context.

## Task workflow

1. Call `octopus_create_task`.
2. Return the Octopus task ID to the user.
3. For long-running work, query with `octopus_get_task` and `refresh=true` at meaningful intervals rather than streaming every low-level tool event into chat.
4. Present approval requests with the operation, scope, workspace, and risk.
5. Use `octopus_respond_to_approval` only after an authorized user decides.
6. On completion, summarize changed files, tests, failures, remaining risks, and the review link.
7. Use `octopus_cancel_task` when the authorized user cancels or when policy requires termination.

## Mobile and IM behavior

Send milestone summaries, approval requests, failures, and completion results. Avoid flooding the conversation with raw command output or file-read events. Detailed logs and diffs should remain in artifacts or the backend review interface.
