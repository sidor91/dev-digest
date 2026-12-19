#!/usr/bin/env bash
# Runs the tests of every run in one iteration and saves each result next to
# the run's outputs: vitest.log and vitest.exit (0 means the tests passed).
# Usage: eval-harness/run-all.sh <iteration dir>
set -uo pipefail

if [ $# -ne 1 ] || [ ! -d "$1" ]; then
  echo "usage: $0 <iteration dir>" >&2
  exit 2
fi

harness="$(cd "$(dirname "$0")" && pwd)"
status=0
while IFS= read -r outputs; do
  run_dir="$(dirname "$outputs")"
  "$harness/run.sh" "$outputs" > "$run_dir/vitest.log" 2>&1
  code=$?
  echo "$code" > "$run_dir/vitest.exit"
  printf '%-60s %s\n' "${run_dir#"$1"/}" "$([ "$code" -eq 0 ] && echo PASS || echo "FAIL ($code)")"
  [ "$code" -eq 0 ] || status=1
done < <(find "$1" -type d -name outputs -not -path '*/node_modules/*' | sort)
exit $status
