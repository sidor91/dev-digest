#!/usr/bin/env bash
#
# DevDigest local bootstrap — bring the whole stack up from zero.
#
#   ./scripts/dev.sh              # full: docker → migrate → seed → server + client
#   ./scripts/dev.sh --no-seed    # skip the demo seed
#   ./scripts/dev.sh --no-client  # run only Postgres + API (no Next.js)
#   ./scripts/dev.sh --db-only    # just Postgres + migrate + seed, then exit
#
# Idempotent: re-running installs only what's missing, migrations and seed
# both upsert. Ctrl-C stops the dev servers and leaves Postgres running.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

CONTAINER="devdigest-postgres"
RUN_SEED=1
RUN_CLIENT=1
DB_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --no-seed)   RUN_SEED=0 ;;
    --no-client) RUN_CLIENT=0 ;;
    --db-only)   DB_ONLY=1 ;;
    -h|--help)   sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done

log()  { printf '\033[1;36m▸ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }

# --- prerequisites -----------------------------------------------------------
command -v docker >/dev/null || { echo "docker not found"; exit 1; }
command -v pnpm   >/dev/null || { echo "pnpm not found (npm i -g pnpm)"; exit 1; }

# --- env files ---------------------------------------------------------------
CREATED_SERVER_ENV=0
for dir in server client; do
  if [ ! -f "$dir/.env" ] && [ -f "$dir/.env.example" ]; then
    cp "$dir/.env.example" "$dir/.env"
    [ "$dir" = server ] && CREATED_SERVER_ENV=1
    warn "created $dir/.env from .env.example — add your API keys (OPENAI/ANTHROPIC/GITHUB_TOKEN) in server/.env"
  fi
done

# --- database and ports of this checkout --------------------------------------
# Each Git worktree needs its own database and ports, or two stacks share data
# and migrations and fight over :3000/:3001. They come from server/.env
# (DATABASE_URL, API_PORT, WEB_PORT); the environment overrides the file.
env_value() {
  local value="${!1:-}"
  if [ -z "$value" ] && [ -f server/.env ]; then
    value="$(grep -E "^$1=" server/.env | tail -1 | cut -d= -f2- || true)"
  fi
  printf '%s' "$value"
}
port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
set_env_line() { # key value: replace or append the line in server/.env
  awk -v k="$1" -v v="$2" 'BEGIN{done=0} $0 ~ "^"k"=" {print k"="v; done=1; next} {print} END{if(!done) print k"="v}' \
    server/.env > server/.env.tmp && mv server/.env.tmp server/.env
}

# A new server/.env in a linked worktree gets a database named after the
# worktree folder and the first free port pair from 3300/3301 upwards (3100/3101
# and 3200/3201 belong to the isolated stack of scripts/e2e.sh).
if [ "$CREATED_SERVER_ENV" -eq 1 ] && [ "$(git rev-parse --git-dir 2>/dev/null)" != "$(git rev-parse --git-common-dir 2>/dev/null)" ]; then
  slug="$(basename "$ROOT" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9\n' '_' | cut -c1-40)"
  taken="$(git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r wt; do
    [ -f "$wt/server/.env" ] && grep -hE '^(API_PORT|WEB_PORT)=' "$wt/server/.env" | cut -d= -f2; done || true)"
  port=3300
  while port_in_use "$port" || port_in_use "$((port + 1))" \
    || grep -qx "$port" <<<"$taken" || grep -qx "$((port + 1))" <<<"$taken"; do
    port=$((port + 10))
  done
  set_env_line DATABASE_URL "postgres://devdigest:devdigest@localhost:5432/devdigest_${slug}"
  set_env_line WEB_PORT "$port"
  set_env_line API_PORT "$((port + 1))"
  warn "worktree: server/.env uses database devdigest_${slug}, web :$port, API :$((port + 1))"
fi

API_PORT="$(env_value API_PORT)"; API_PORT="${API_PORT:-3001}"
WEB_PORT="$(env_value WEB_PORT)"; WEB_PORT="${WEB_PORT:-3000}"
DATABASE_URL="$(env_value DATABASE_URL)"
DB_NAME="$(printf '%s' "${DATABASE_URL:-}" | sed -nE 's#^postgres(ql)?://[^/]*@(localhost|127\.0\.0\.1):5432/([a-z0-9_]+)([?].*)?$#\3#p')"

# --- Postgres ----------------------------------------------------------------
# The container name is fixed (container_name: devdigest-postgres), so if one is
# already running (possibly under another compose project) we reuse it instead
# of failing on a name conflict. If it exists but is stopped, start it; else
# create it via compose.
state="$(docker inspect -f '{{.State.Status}}' "$CONTAINER" 2>/dev/null || echo "missing")"
case "$state" in
  running) log "Postgres container already running — reusing it" ;;
  exited|created) log "starting existing Postgres container"; docker start "$CONTAINER" >/dev/null ;;
  *)       log "starting Postgres (docker compose up -d)"; docker compose up -d ;;
esac

log "waiting for Postgres to be healthy"
for _ in $(seq 1 60); do
  status="$(docker inspect -f '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo "starting")"
  [ "$status" = "healthy" ] && break
  sleep 1
done
[ "${status:-}" = "healthy" ] || { echo "Postgres did not become healthy in time"; exit 1; }
log "Postgres healthy"

# The container creates only "devdigest"; create this checkout's database once.
if [ -n "$DB_NAME" ] && [ "$DB_NAME" != devdigest ]; then
  if [ "$(docker exec "$CONTAINER" psql -U devdigest -d devdigest -tAc "select 1 from pg_database where datname = '$DB_NAME'")" != 1 ]; then
    log "creating database $DB_NAME"
    docker exec "$CONTAINER" createdb -U devdigest "$DB_NAME"
  fi
fi

# --- install deps (only if missing) ------------------------------------------
install_if_needed() {
  if [ ! -d "$1/node_modules" ]; then
    log "installing deps in $1"
    (cd "$1" && pnpm install)
  fi
}
install_if_needed server
[ "$DB_ONLY" -eq 0 ] && [ "$RUN_CLIENT" -eq 1 ] && install_if_needed client
# reviewer-core's RAW source is imported by the API at runtime (tsconfig alias);
# without its deps the API crashes at boot with ERR_MODULE_NOT_FOUND. It uses npm.
[ -d reviewer-core/node_modules ] || { log "installing deps in reviewer-core"; (cd reviewer-core && npm ci); }
# Export to CI copies the built agent-runner into the target repository; without
# agent-runner/dist the wizard's Install stays disabled (spec AC-19). Built only
# when missing: after a runner change, rebuild with `cd agent-runner && pnpm build`.
# --ignore-scripts: the ncc build needs no install script, and pnpm 11+ fails an
# install whose dependency scripts (esbuild via vitest) are not approved.
if [ ! -f agent-runner/dist/index.js ]; then
  log "building agent-runner"
  (cd agent-runner && { [ -d node_modules ] || pnpm install --frozen-lockfile --ignore-scripts; } && pnpm build) \
    || warn "agent-runner build failed; the Export wizard's Install stays disabled"
fi

# --- migrate + seed ----------------------------------------------------------
log "applying migrations"
(cd server && pnpm db:migrate)

if [ "$RUN_SEED" -eq 1 ]; then
  log "seeding demo data"
  (cd server && pnpm db:seed)
fi

if [ "$DB_ONLY" -eq 1 ]; then
  log "DB ready. Postgres is running; server/client not started (--db-only)."
  exit 0
fi

# --- dev servers -------------------------------------------------------------
SERVER_PID=""
cleanup() {
  log "shutting down dev servers (Postgres stays up; stop it with: docker compose down)"
  [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

log "starting API on :$API_PORT (server)"
(cd server && pnpm dev) &
SERVER_PID=$!

if [ "$RUN_CLIENT" -eq 1 ]; then
  log "starting web on :$WEB_PORT (client) — Ctrl-C to stop both"
  (cd client && NEXT_PUBLIC_API_BASE="http://localhost:$API_PORT" pnpm exec next dev -p "$WEB_PORT")
else
  log "API running (PID $SERVER_PID) — Ctrl-C to stop"
  wait "$SERVER_PID"
fi
