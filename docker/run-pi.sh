#!/usr/bin/env bash
# Run Pi inside Docker with the API keys from the project's .env file.
# Pi only sees the current folder (mounted at /workspace), never the rest of the machine.
#
# Usage (from a throwaway folder, not your home or this repo):
#   /path/to/pi-routed-harness/docker/run-pi.sh                 # interactive
#   /path/to/pi-routed-harness/docker/run-pi.sh -p "say hi"     # one-shot
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$REPO_DIR/.env"
IMAGE="pi-sandbox:1.8.0"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing $ENV_FILE (needs GEMINI_API_KEY and OPENROUTER_API_KEY)" >&2
  exit 1
fi

TTY_FLAGS=()
[[ -t 0 && -t 1 ]] && TTY_FLAGS=(-it)

exec docker run --rm "${TTY_FLAGS[@]}" \
  --env-file "$ENV_FILE" \
  -v "$PWD:/workspace" \
  -v pi-agent-home:/root/.pi/agent \
  "$IMAGE" "$@"
