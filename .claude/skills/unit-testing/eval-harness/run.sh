#!/usr/bin/env bash
# Runs the *.test.ts files in one folder with the server's Vitest.
# Usage: eval-harness/run.sh <folder with a fixture and its test>
set -euo pipefail

if [ $# -ne 1 ] || [ ! -d "$1" ]; then
  echo "usage: $0 <folder with a fixture and its test>" >&2
  exit 2
fi

target="$(cd "$1" && pwd)"
harness="$(cd "$(dirname "$0")" && pwd)"
repo_root="$(git -C "$harness" rev-parse --show-toplevel)"

# A worktree often has no node_modules; fall back to the main checkout.
node_modules="${EVAL_NODE_MODULES:-$repo_root/server/node_modules}"
if [ ! -d "$node_modules/vitest" ]; then
  main_checkout="$(git -C "$repo_root" worktree list --porcelain | awk 'NR==1 {print $2}')"
  node_modules="$main_checkout/server/node_modules"
fi
if [ ! -d "$node_modules/vitest" ] || [ ! -d "$node_modules/zod" ]; then
  echo "No vitest or zod in $node_modules. Run 'pnpm install --frozen-lockfile' in server/ or set EVAL_NODE_MODULES." >&2
  exit 3
fi

export EVAL_NODE_MODULES="$node_modules"
export EVAL_REPO_ROOT="$repo_root"
exec node "$node_modules/vitest/vitest.mjs" run \
  --config "$harness/vitest.config.mjs" \
  --root "$target"
