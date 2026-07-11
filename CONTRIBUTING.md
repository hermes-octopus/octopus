# Contributing to Hermes Octopus

The organization-wide contribution rules apply. This repository adds the following engineering requirements.

## Architecture boundaries

- Do not import upstream internal modules into the core package.
- Put backend-specific code in its adapter package.
- Keep public contracts backend-neutral unless an extension field is unavoidable.
- A single task must never be controlled through both OpenCode direct mode and OpenWork managed mode.
- Add an RFC before changing task identity, status semantics, permission semantics, or credential boundaries.

## Development

```bash
npm install
npm test
python3 scripts/check_upstreams.py --validate-only
```

## Test expectations

- contract changes require core tests;
- adapter behavior requires mocked API tests;
- upstream version promotions require compatibility evidence;
- security-sensitive changes require negative tests for denied behavior.

## Pull requests

Keep changes small enough to review. State which execution path changes, identify upstream version assumptions, and describe security implications.
