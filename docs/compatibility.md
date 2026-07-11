# Upstream compatibility policy

## Stable baseline

Hermes Octopus records a stable release tag and full commit hash for each upstream project. Recording metadata does not imply compatibility.

## Promotion process

1. Detect a new stable upstream release.
2. Open an update issue or pull request.
3. Update the candidate version and commit.
4. Run contract tests.
5. Run end-to-end tests for start, status, approval, cancellation, artifacts, and recovery.
6. Document behavior changes and known limitations.
7. Merge only after maintainer review.
8. Publish the supported matrix with the Hermes Octopus release.

## No automatic production upgrade

The monitoring workflow may discover releases and create proposals. It must not replace deployed upstream binaries or supported defaults without review and test evidence.

## Fork policy

Do not create organization forks preemptively. Create a fork only when a blocking upstream fix is required. Keep the fork's default branch synchronized with upstream, isolate temporary changes on `octopus/patch-*` branches, submit fixes upstream, and remove downstream patches after an upstream release includes them.
