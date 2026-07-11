# Security model

## Assets

- source code and repository history;
- model/provider credentials;
- Git credentials and deployment keys;
- terminal and filesystem authority;
- task prompts, logs, and generated artifacts;
- user identity and approval decisions;
- remote executor addresses and tokens.

## Trust boundaries

1. Hermes user/channel to Hermes identity and authorization.
2. Hermes to Octopus transport.
3. Octopus to the selected backend.
4. Backend process to workspace and host operating system.
5. Backend to model providers and external network services.

## Default policy direction

- bind backend servers to localhost or a private network;
- require authentication for non-local connections;
- deny project-external paths by default;
- ask before dependency installation, Git push, destructive changes, or broad network access;
- never inject all host environment variables into a task;
- redact authorization headers, tokens, and likely secrets from events;
- use a separate writable workspace or Git worktree per concurrent coding task;
- keep audit events append-only after durable storage is introduced.

## Mobile/IM considerations

IM clients should receive milestones and approval summaries, not raw terminal output. Approval links or commands must be bound to the originating user and expire after use. A message forwarded from another chat must not become a valid approval.

## Non-goals of the foundation code

The initial in-memory store and transport-neutral handlers are not production-grade multi-user security controls. Persistent encrypted storage, strong transport authentication, rate limiting, replay protection, and sandbox orchestration are explicit future requirements.
