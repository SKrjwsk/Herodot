#!/usr/bin/env bash
# Runs unit tests and (once it exists) the smoke test in a temp folder outside the source.
# Usage: ./tests/run-tests.sh
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/herodot-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/unit" "$WORK/smoke" "$WORK/extension"
node "$REPO/tests/unit.test.js" "$REPO" "$WORK/unit"
if [ -f "$REPO/tests/smoke.test.js" ]; then
  node "$REPO/tests/smoke.test.js" "$REPO" "$WORK/smoke"
fi
node "$REPO/tests/extension.test.js" "$REPO" "$WORK/extension"
