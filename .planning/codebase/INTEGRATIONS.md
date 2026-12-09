# External Integrations

**Analysis Date:** 2026-12-04

## APIs & External Services

**Authentication / Identity Provider:**
- Clerk (`@clerk/backend` 3.29.0, official Clerk SDK) - Clerk owns credentials, sign-up/sign-in, email verification, persistent browser sessions and sign-out; the NestJS API owns all application capability/ownership decisions from local DB state; there is no application password store, no own JWT issuer, no refresh-token system
  - SDK/Client: `verifyToken()` (`apps/api/src/common/auth/clerk-token-verifier.ts`) and `createClerkClient()` (`apps/api/src/identity/clerk-account-revocation.service.ts`)
  - Token verification: **networkless** JWT verification with instance `jwtKey`, `issuer`, `audience`, `authorizedParties`; **no Clerk Backend API call per request**; fail-closed 401 `Authentication is required.` / 403 `The signed-in profile is incomplete.`; bearer transport `Authorization: Bearer <token>` only, single unambiguous header (`apps/api/src/common/auth/clerk-auth.guard.ts`); deny-by-default global guard, only `@IsPublic()` routes bypass (`/health/live`, `/health/ready`, `/api/docs` Swagger UI)
  - Required signed session-token claims (Clerk JWT template): `sub` (Clerk subject; unique external key), `primaryEmail` non-empty, `displayName` non-empty, `emailVerified === true` (only admin-bootstrap signal); contract `docs/identity/clerk-integration.md`, `apps/api/src/common/auth/auth.types.ts`
  - Authorized parties: `CLERK_WEB_ORIGIN` allowlist (`azp`); CORS restricted to same origins, never wildcard with credentials
  - Provider revocation (account deletion): `users.deleteUser(clerkSubject)` against the Clerk Backend API using `CLERK_SECRET_KEY`, attempted **after** local anonymization commit, max `MAX_REVOCATION_ATTEMPTS = 3`, error classification `PROVIDER_AUTH_CONFIG` / `PROVIDER_USER_NOT_FOUND` / `PROVIDER_RATE_LIMITED` / `PROVIDER_SERVER_ERROR` / `PROVIDER_NETWORK_OR_UNKNOWN`, **fails closed** (local denial remains; only bookkeeping recorded) (`apps/api/src/identity/clerk-account-revocation.service.ts`, port `PROVIDER_REVOCATION` `apps/api/src/identity/account-lifecycle.types.ts`)
  - Env auth keys: `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`, `CLERK_WEB_ORIGIN`, `CLERK_ISSUER`, `CLERK_AUDIENCE`
  - Clerk instance configuration requirements are documented in `docs/identity/clerk-integration.md`; no Clerk credentials are committed; CI uses non-secret placeholders

**Webhooks & Callbacks:**
- Incoming: **None.** No webhook endpoint exists; "No webhook provisioning" is an explicit Clerk integration contract point (`docs/identity/clerk-integration.md`, `apps/api/src/identity/identity.e2e-spec.ts`)
- Outgoing: **None.**

**Other external APIs:** None. No payment provider (no Stripe/PayPal/etc.), no email/SMS service, no SMS, no OAuth app of its own, no cloud storage, no CDN, no search service, no analytics/telemetry vendor, no message queue. The `Order`/`Store`/`GalleryAsset` models and `OrderStatus` enum are schema capacity only; no payment, order, store, product or gallery behaviour is implemented (`apps/api/prisma/schema.prisma` comments, `apps/api/src/app.module.ts` — only `IdentityController`, `HealthController` registered).

## Data Storage

**Databases:**
- PostgreSQL 17 (`postgres:17-alpine`; CI `postgres:17-alpine`; production-grade PostgreSQL 17 assumed) - single relational store
  - Connection: `DATABASE_URL` (pooled runtime; `postgres://`/`postgresql://`; pool `max=5`, `connectionTimeoutMillis=5000`, `idleTimeoutMillis=10000`; `PrismaPg` adapter over `pg.Pool`); `DIRECT_URL` (direct, non-pooled; `prisma migrate deploy`, `prisma migrate diff`, `apps/api/prisma7.config.ts`); local Compose default `postgresql://ecom:ecom_local_dev@postgres:5432/ecom_dev`; template `apps/api/.env.example`
  - Client: Prisma ORM 7.10.1 `PrismaClient` singleton `apps/api/src/common/database/prisma.service.ts` (`PrismaModule`, `$connect`/`$disconnect` + pool end, shutdown hooks); no `BaseRepository`, no second client; `onDelete: Restrict` everywhere; readiness `SELECT true AS ok` with 5 s bound (`apps/api/src/health/health.service.ts`)
  - Schema `apps/api/prisma/schema.prisma`; 7 domain tables + `_prisma_migrations`; forward-only migration `apps/api/prisma/migrations/0001_identity_foundation/migration.sql` (`prisma migrate deploy`, immutable once applied; no down migrations; revert proven by drop/re-apply on disposable DB `apps/api/scripts/test-migrations.sh`)
  - Tables: `users`, `user_capabilities`, `stores`, `orders`, `identity_tombstones`, `lifecycle_events` (append-only; DB trigger rejects UPDATE/DELETE), `gallery_assets` (empty capacity); enums `UserLifecycleStatus`, `StoreLifecycleStatus`, `OrderStatus`, `Capability`, `TombstoneRevocationOutcome`, `LifecycleEventType`; UUID PKs `gen_random_uuid()`, `TIMESTAMPTZ(6)`
  - Constraint suite `apps/api/src/common/database/schema.spec.ts` against real PostgreSQL

**File Storage:**
- Local filesystem only; no object storage service. `gallery_assets.source_url` stores URLs only; no gallery pipeline implemented. `apps/api/.generated/openapi.baseline.json` is a generated, committed-by-tooling artifact; `apps/api/dist` build output.

**Caching:**
- None. No Redis/memcached; no application cache; no session store (Clerk owns browser sessions; local `users` row is resolved per request).

## Authentication & Identity

**Auth Provider:**
- Clerk (external) for credentials/sessions; application-owned authorization in PostgreSQL (`apps/api/src/common/auth/`, `apps/api/src/identity/`)
  - Implementation: `ClerkAuthGuard` (global, deny-by-default, `@IsPublic`) → `ClerkTokenVerifierService` (official `verifyToken`, fail closed) → `IdentityService` local-user provisioning keyed on unique `clerk_subject`, conflict-safe first-create, profile refresh on later requests; `CapabilityGuard` + `@RequireCapability` authorize CUSTOMER/MERCHANT/ADMIN from **local DB only**, never client-supplied role fields (`apps/api/src/common/authorization/`); `@CurrentUser`
  - Platform-admin bootstrap: `ADMIN_EMAILS` verified-email allowlist on first create only (`apps/api/src/identity/admin-bootstrap.policy.ts`); `emailVerified === true` required
  - Staged closure + keyed permanent tombstone: anonymization clears PII in same transaction as `identity_tombstones` insert; `subjectDigest` = HMAC-SHA256 hex of Clerk `sub` keyed with `TOMBSTONE_SECRET`; no raw subject/email stored; local-first authoritative, provider revocation separate (`apps/api/src/identity/`, `docs/identity/account-deletion.md`); no legal retention period invented
  - `TOMBSTONE_SECRET` is effectively permanent key material; `validateEnv` rejects short/weak values (min 16); rotation requires key-version migration re-hashing existing tombstones
  - Nothing is restored on provider error; nothing client-supplied is trusted for identity

## Monitoring & Observability

**Error Tracking:**
- None. No Sentry/Datadog/etc.; `ApiExceptionFilter` (`apps/api/src/common/errors/api-exception.filter.ts`) returns a stable sanitized `ApiError` shape, no stack/provider/secret leakage; internals go to the structured log sink `ExceptionSink`.

**Logs:**
- `pino` 10.4.0 + `nestjs-pino` 5.3.1 structured JSON to stdout (`apps/api/src/common/logging/pino.config.ts`); `service: ecom-v1-api`; `LOG_LEVEL` (default `info`); request-id `x-request-id` (safe-token reuse or random UUID); auto request logging; **whitelist serializers** (method, path-without-query, route, status, `userId`); no headers/cookies/bodies/profile values; defence-in-depth `redact` list censor `[REDACTED]` (authorization, cookie, set-cookie, x-api-key, x-csrf-token, body, `*.password`, `*.token`, `*.secret`, `*.authorization`, `*.cookie`); query strings stripped

**Health:**
- `GET /health/live` (public; in-process only) and `GET /health/ready` (public; bounded real PostgreSQL probe, 5 s, 503 detail-free on failure) (`apps/api/src/health/`); Compose container healthcheck uses `/health/live`; readiness independently probeable

## CI/CD & Deployment

**Hosting:**
- Containerized Node.js service; Docker multi-stage `apps/api/Dockerfile` (`node:24.22.2-alpine`, Corepack pnpm 11.5.2, frozen-lockfile, `prisma generate`, production-only offline install, `USER node`, `EXPOSE 3000`, `NODE_ENV=production`, `CMD db:deploy && start:prod`); Docker Compose `compose.yaml` (`postgres` + `api`, `pgdata`, env passthrough with local placeholders, healthchecks, restart); specific cloud/orchestrator hosting not configured in-repo

**CI Pipeline:**
- GitHub Actions `.github/workflows/ci.yml` (Phase 1 CI; push + `pull_request`; `permissions: contents: read`; no `pull_request_target`/`workflow_run`; no deploy/write credentials; concurrency cancel; PostgreSQL 17 service; Node from `.nvmrc`; Corepack pnpm 11.5.2; `--frozen-lockfile`; non-secret placeholder env; runs `pnpm run verify:phase-01`); actions pinned by immutable SHA
- Local equivalent `pnpm run verify:phase-01` → `scripts/verify-phase-01.sh` (Vite+ check → disposable-DB `db:deploy` → API `verify` incl. `db:test` + full suite → `docker compose config --quiet` → optional `docker compose build api`); disposable PostgreSQL (Docker or local `initdb`/`pg_ctl`); fresh disposable DBs, never reuse populated DBs
- Supply chain: no postinstall scripts repo-wide (`ignoreScripts`); `DEPENDENCIES.md` authoritative; `allowBuilds` for `@prisma/engines`/`@scarf/scarf`/`prisma` pending owner decision; historical `vitest` SUS verdict retained + owner approval

## Environment Configuration

**Required env vars** (`REQUIRED_ENV_KEYS`, `apps/api/src/common/config/env.validation.ts`; startup fails closed, names-only errors):
- `DATABASE_URL`, `DIRECT_URL` — PostgreSQL URLs
- `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`, `CLERK_WEB_ORIGIN`, `CLERK_ISSUER`, `CLERK_AUDIENCE` — Clerk
- `ADMIN_EMAILS` — verified-email platform-admin allowlist
- `TOMBSTONE_SECRET` — HMAC key material (min 16, weak values rejected)

**Optional env vars:**
- `LOG_LEVEL` (default `info`), `NODE_ENV`, `TEST_DATABASE_URL`, `TMPDIR`

**Secrets location:**
- Environment only; `apps/api/.env.example` non-secret template; `.env` git-ignored (not committed; only `.env.example` present); Compose `${VAR:-placeholder}` passthrough with **non-secret local placeholders**; CI placeholders; **nothing secret is logged, persisted, or echoed** (threat T-04-03); `.env`, `.env.*`, `*.key`, `*.pem`, `.npmrc`, `.pypirc`, `.netrc`, `secrets/` etc. forbidden from reading/quoting; no tokens or profile values in `lifecycle_events`; raw Clerk subject/email never stored in tombstones

## Webhooks & Callbacks

**Incoming:**
- None

**Outgoing:**
- None

---

*Integration audit: 2026-12-04*
