# RFC-0004: Upstream version compatibility

- **Status:** Proposed
- **Created:** 2026-07-11

## Decision

Hermes Octopus supports tested version combinations, not unbounded version ranges.

## Lock contents

For each upstream:

- repository;
- semantic version when available;
- release tag;
- full release commit;
- integration role;
- compatibility status;
- metadata check date.

## Automation boundary

Automation may detect and propose an update. A human-reviewed change with passing tests promotes it. Deployed binaries are never replaced merely because a newer upstream release exists.
