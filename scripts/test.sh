#!/usr/bin/env bash
# Run the unit tests with the Node in the pinned Pi image (Node 24 runs TypeScript directly).
# No API keys are passed and no network calls are made.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

exec docker run --rm --network none \
  -v "$REPO_DIR:/repo:ro" -w /repo \
  --entrypoint node pi-sandbox:1.8.0 \
  --test 'tests/**/*.test.ts'
