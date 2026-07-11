#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# npm install normally creates these workspace links. This fallback lets a source
# bundle be verified with a globally available TypeScript compiler and no registry access.
mkdir -p node_modules/@hermes-octopus
for package in contracts task-store core adapter-opencode adapter-openwork transport-mcp; do
  ln -sfn "../../packages/$package" "node_modules/@hermes-octopus/$package"
done

tsc -b
node --test tests/*.test.mjs
python3 scripts/check_upstreams.py --validate-only
