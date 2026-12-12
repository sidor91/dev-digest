#!/usr/bin/env bash
#
# Creates the local copy of the seeded demo repo (acme/payments-api) that the
# Project Context flows read: a throwaway Git repository with three Markdown
# documents in one commit and no remote.
#
#   e2e/fixtures/create-context-checkout.sh <clone-dir>
#
# <clone-dir> is the API's DEVDIGEST_CLONE_DIR for the e2e run. It must be an
# absolute path to an empty or missing directory that only the e2e run uses;
# the script refuses anything else, so it never touches a real local copy, the
# seed, or repos.clone_path.

set -euo pipefail

CLONE_DIR="${1:-}"
case "$CLONE_DIR" in
  /*) : ;;
  *) echo "usage: $0 <absolute clone dir>" >&2; exit 2 ;;
esac
if [ -d "$CLONE_DIR" ] && [ -n "$(ls -A "$CLONE_DIR")" ]; then
  echo "refusing: $CLONE_DIR is not empty" >&2
  exit 1
fi

CHECKOUT="$CLONE_DIR/acme/payments-api"
mkdir -p "$CHECKOUT/docs" "$CHECKOUT/specs"

cat > "$CHECKOUT/docs/architecture.md" <<'MD'
# Architecture

The HTTP layer in `api/` calls services in `core/`. `api/` does not import `db/`.
MD

cat > "$CHECKOUT/specs/public-api.md" <<'MD'
# Public API

Every endpoint returns JSON and validates its input before it reaches a service.
MD

cat > "$CHECKOUT/INSIGHTS.md" <<'MD'
# Insights

- Refunds are idempotent: retrying a refund with the same key returns the first result.
MD

# Ignore the caller's Git configuration (signing, hooks, templates) so the
# commit is the same on every machine.
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME="DevDigest e2e" GIT_AUTHOR_EMAIL="e2e@devdigest.invalid"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
export GIT_AUTHOR_DATE="2026-01-01T00:00:00Z" GIT_COMMITTER_DATE="2026-01-01T00:00:00Z"

git -C "$CHECKOUT" init -q -b main
git -C "$CHECKOUT" add docs/architecture.md specs/public-api.md INSIGHTS.md
git -C "$CHECKOUT" commit -q -m "Add project context fixture documents"

echo "context checkout ready at $CHECKOUT ($(git -C "$CHECKOUT" rev-parse --short HEAD))"
