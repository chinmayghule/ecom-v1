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

# WR-03: cleanup state shared by the explicit step-3 release and the EXIT
# trap, which stays armed for the whole run (never `trap - EXIT`).
SKIPPED_COMPOSE=0
COMPOSE_UP=0
EMULATOR_LOG=""
compose_down() {
  if command -v docker >/dev/null 2>&1; then
    docker compose down >/dev/null 2>&1 || true
  fi
  COMPOSE_UP=0
}
cleanup() {
  if [[ "$MODE" == "docker" ]]; then
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  elif [[ -d "$WORK_DIR/data" ]]; then
    pg_ctl -D "$WORK_DIR/data" -m fast -w stop >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK_DIR"
  # Leak guards (WR-03): a failure/interruption after step 7 begins must not
  # leave Compose containers or the emulator log behind.
  if [[ "$COMPOSE_UP" == "1" ]]; then
    compose_down
  fi
  if [[ -n "$EMULATOR_LOG" ]]; then
    rm -f "$EMULATOR_LOG" || true
  fi
  return 0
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

# IN-02 drift check: the schema datamodel must agree exactly with the
# migrated disposable DB (no orphan enums, no missing PG labels).
# Prisma 7 reads the live datasource from prisma7.config.ts (DIRECT_URL);
# --exit-code makes any drift fail the gate (exit 2 on diff).
log '==> Prisma schema drift check (migrate diff against the migrated DB)'
DATABASE_URL="$DB_URL" DIRECT_URL="$DB_URL" \
  pnpm --filter @ecom-v1/api exec prisma migrate diff \
    --from-config-datasource \
    --to-schema prisma/schema.prisma \
    --exit-code

log '==> [3/8] Releasing the disposable db:deploy database'
# Release the DB now; the EXIT trap stays armed (cleanup is idempotent) so
# later steps' resources are still reclaimed on failure/interruption (WR-03).
cleanup

log '==> [4/8] API bundle: prisma generate + typecheck + build + db:test (apply/reset/re-apply) + full suite'
pnpm --filter @ecom-v1/api verify

log '==> [5/8] Compose configuration check'
# WR-03: config validation needs only the Docker CLI (not the daemon), but
# must not kill the supported no-Docker fallback under `set -e`.
if command -v docker >/dev/null 2>&1; then
  docker compose config --quiet
else
  SKIPPED_COMPOSE=1
  log 'SKIP: docker compose config — Docker CLI unavailable here. No Compose configuration or runtime pass is claimed.'
fi

log '==> [6/8] Compose build check'
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker compose build api
else
  SKIPPED_COMPOSE=1
  log 'SKIP: docker compose build api — Docker daemon unavailable here; configuration validated above (when the CLI is present). No Compose runtime pass is claimed.'
fi

log '==> [7/8] Compose-boot smoke: shipped env boots api and serves /health/live'
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  # Boot exactly the shipped compose.yaml environment (development NODE_ENV
  # + emulator host default): never override NODE_ENV or
  # FIREBASE_AUTH_EMULATOR_HOST here, or this gate stops proving HIGH-01.
  # Only PostgreSQL's HOST-side published port is moved (default 15432 here):
  # in CI a postgres service container already binds host 5432 for the whole
  # job, so publishing 5432 again fails before the app can boot. The api
  # service env and the container-side 5432 are untouched.
  if ! POSTGRES_HOST_PORT="${POSTGRES_HOST_PORT:-15432}" docker compose up -d --build postgres api; then
    compose_down
    die "docker compose up failed; shipped Compose env did not boot"
  fi
  COMPOSE_UP=1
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
  SKIPPED_COMPOSE=1
  log 'SKIP: docker compose up (Compose-boot smoke) — Docker daemon unavailable here; configuration validated above (when the CLI is present). No Compose runtime pass is claimed.'
fi

log '==> [8/8] Firebase Auth emulator spec (real Admin SDK, D-14; demo project, zero secrets)'
EMULATOR_LOG="${BASE_TMP}/ecom-v1-emulator-spec-$$.log"
pnpm --filter @ecom-v1/api exec firebase emulators:exec --only auth --project demo-ecom-test "pnpm --filter @ecom-v1/api exec vitest run src/identity/firebase-emulator.e2e-spec.ts" 2>&1 | tee "$EMULATOR_LOG"
# Fail loudly if the suite was skipped instead of running (D-14 proof).
grep -q "firebase-emulator.e2e-spec.ts" "$EMULATOR_LOG" || die "emulator spec did not run"
# Strip ANSI escapes first: CI runners force color (FORCE_COLOR), which puts
# SGR sequences between "Tests" and the count and defeats a plain grep.
sed $'s/\033\\[[0-9;]*m//g' "$EMULATOR_LOG" | grep -Eq "Tests[[:space:]]+[1-9][0-9]* passed" || die "emulator spec was skipped or ran no tests"
rm -f "$EMULATOR_LOG"
EMULATOR_LOG=""

# WR-03: the final banner must not claim a full pass when Compose steps were
# skipped. The supported no-Docker fallback still exits 0 (initdb path), but
# the banner — and any log-scraping consumer — sees the skips honestly.
if [[ "$SKIPPED_COMPOSE" == "1" ]]; then
  log '==> Phase 1 local gate PASSED (Compose steps skipped: no Docker)'
else
  log '==> Phase 1 local gate PASSED'
fi
