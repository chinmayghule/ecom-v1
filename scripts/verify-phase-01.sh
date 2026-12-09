#!/usr/bin/env bash
# Local, deterministic equivalent of the Phase 1 GitHub Actions gate.
#
# Runs the same lint/typecheck, API build, single Plan 04 migration entrypoints,
# full unit/integration/API suite and Compose configuration/build/boot checks as CI. A
# fresh disposable PostgreSQL database is created for `db:deploy`; a developer's
# populated database is never reused. `db:test` provisions its own disposable
# database and applies/reset/re-applies the committed migration itself.
#
# No real credentials are accepted or printed. All env values below are
# non-secret local placeholders; the Firebase Auth emulator (demo project)
# needs zero credentials.
#
# Docker is used when its daemon is reachable; otherwise the supported local
# initdb/pg_ctl fallback (same as Plans 01-04/01-05/01-08) is used. The Docker
# daemon availability is reported honestly; no Compose runtime pass is claimed
# when only the configuration check could run. The Compose-boot smoke step
# (HIGH-01 regression gate) boots the shipped compose.yaml environment as-is
# and polls /health/live, so an incompatible env combination fails at boot
# rather than passing a config-only check.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

log() { printf '%s\n' "$*"; }
die() { printf 'FATAL: %s\n' "$*" >&2; exit 1; }

# Non-secret deterministic placeholders. Never echo these values.
export NODE_ENV=test
export FIREBASE_PROJECT_ID=demo-ecom-test
export CORS_ORIGINS=http://localhost:3000

log '==> [1/8] Vite+ check (lint; strict TS typecheck is an explicit API gate step)'
pnpm run check

# ---- disposable PostgreSQL for the single db:deploy entrypoint -------------
BASE_TMP="${TMPDIR:-/tmp/opencode}"
mkdir -p "$BASE_TMP"
WORK_DIR="$(mktemp -d "${BASE_TMP}/ecom-v1-verify-XXXXXX")"
DB_NAME=ecom_verify
PORT="$(node -e 'const n=require("net");const s=n.createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')"
DB_URL="postgresql://postgres@127.0.0.1:${PORT}/${DB_NAME}"
CONTAINER="ecom-v1-verify-$$"
MODE=local

cleanup() {
  if [[ "$MODE" == "docker" ]]; then
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  elif [[ -d "$WORK_DIR/data" ]]; then
    pg_ctl -D "$WORK_DIR/data" -m fast -w stop >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

log "==> [2/8] Provisioning disposable PostgreSQL on port ${PORT} for db:deploy"
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  MODE=docker
  docker run -d --rm --name "$CONTAINER" \
    -e POSTGRES_HOST_AUTH_METHOD=trust \
    -e POSTGRES_DB="$DB_NAME" \
    -p "${PORT}:5432" \
    postgres:17-alpine >/dev/null
else
  log '    Docker daemon unavailable; using local initdb/pg_ctl fallback'
  initdb -D "$WORK_DIR/data" --no-locale --encoding=UTF8 --auth=trust -U postgres >/dev/null
  pg_ctl -D "$WORK_DIR/data" \
    -o "-p ${PORT} -k ${WORK_DIR} -c listen_addresses=127.0.0.1" \
    -l "$WORK_DIR/postgres.log" -w start >/dev/null
  psql --no-psqlrc -q -h 127.0.0.1 -p "$PORT" -U postgres -d postgres \
    -c "CREATE DATABASE ${DB_NAME};" >/dev/null
fi

# Bounded readiness poll on the real condition (not a fixed sleep).
ready=0
for _ in $(seq 1 60); do
  if psql --no-psqlrc -q "$DB_URL" -Atc 'SELECT 1' >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.5
done
[[ "$ready" == "1" ]] || die "disposable database did not become ready"

DATABASE_URL="$DB_URL" DIRECT_URL="$DB_URL" \
  pnpm --filter @ecom-v1/api db:deploy

log '==> [3/8] Releasing the disposable db:deploy database'
cleanup
trap - EXIT

log '==> [4/8] API bundle: prisma generate + typecheck + build + db:test (apply/reset/re-apply) + full suite'
pnpm --filter @ecom-v1/api verify

log '==> [5/8] Compose configuration check'
docker compose config --quiet

log '==> [6/8] Compose build check'
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker compose build api
else
  log 'SKIP: docker compose build api — Docker daemon unavailable here; configuration validated above. No Compose runtime pass is claimed.'
fi

log '==> [7/8] Compose-boot smoke: shipped env boots api and serves /health/live'
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  # Boot exactly the shipped compose.yaml environment (development NODE_ENV
  # + emulator host default): never override NODE_ENV or
  # FIREBASE_AUTH_EMULATOR_HOST here, or this gate stops proving HIGH-01.
  compose_down() {
    docker compose down >/dev/null 2>&1 || true
  }
  if ! docker compose up -d --build postgres api; then
    compose_down
    die "docker compose up failed; shipped Compose env did not boot"
  fi
  # Bounded readiness poll on the real condition (not a fixed sleep).
  compose_ready=0
  for _ in $(seq 1 120); do
    if curl -fsS http://127.0.0.1:3000/health/live >/dev/null 2>&1; then
      compose_ready=1
      break
    fi
    sleep 1
  done
  if [[ "$compose_ready" != "1" ]]; then
    compose_down
    die "api did not reach /health/live within the poll budget; shipped Compose env is not boot-compatible"
  fi
  compose_down
else
  log 'SKIP: docker compose up (Compose-boot smoke) — Docker daemon unavailable here; configuration validated above. No Compose runtime pass is claimed.'
fi

log '==> [8/8] Firebase Auth emulator spec (real Admin SDK, D-14; demo project, zero secrets)'
EMULATOR_LOG="${BASE_TMP}/ecom-v1-emulator-spec-$$.log"
pnpm --filter @ecom-v1/api exec firebase emulators:exec --only auth --project demo-ecom-test "pnpm --filter @ecom-v1/api exec vitest run src/identity/firebase-emulator.e2e-spec.ts" 2>&1 | tee "$EMULATOR_LOG"
# Fail loudly if the suite was skipped instead of running (D-14 proof).
grep -q "firebase-emulator.e2e-spec.ts" "$EMULATOR_LOG" || die "emulator spec did not run"
grep -Eq "Tests[[:space:]]+[1-9][0-9]* passed" "$EMULATOR_LOG" || die "emulator spec was skipped or ran no tests"
rm -f "$EMULATOR_LOG"

log '==> Phase 1 local gate PASSED'
