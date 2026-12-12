#!/usr/bin/env bash
#
# Runs the checks of the DevDigest packages the current change touches.
#
#   ./scripts/verify.sh                  # changed files since the merge base with main
#   ./scripts/verify.sh --base <ref>     # compare with another base
#   ./scripts/verify.sh --integration    # also run server integration tests (Docker)
#   ./scripts/verify.sh --all            # every check
#   ./scripts/verify.sh --verbose        # print full check output instead of logging it
#   ./scripts/verify.sh --timeout <seconds>  # kill a check after <seconds> (default 900)
#
# VERIFY_TIMEOUT_SECONDS sets the per-check timeout when --timeout is not given.
# See scripts/verify.mjs. Exits 1 when a check fails or times out, 2 when it
# cannot start, and 3 when a package is not installed.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
exec node scripts/verify.mjs "$@"
