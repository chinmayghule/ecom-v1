<!-- refreshed: 2026-12-04 -->
# Architecture

**Analysis Date:** 2026-12-04

## System Overview

The repository is a pnpm monorepo (`ecom-v1`, pnpm 11.5.2, Node 24.22.2 pinned via `.nvmrc` + `engines` + Corepack `packageManager`) whose only implemented workspace package today is the backend API `apps/api` (`@ecom-v1/api`). Per `CODING_CONVENTIONS.md` and `.planning/PROJECT.md`, the monorepo is shaped for web + API + only-justified shared packages; a Next.js 16 web app is a planned Phase 5 deliverable and no `apps/web` exists yet. The application is a **practical modular monolith**: one NestJS 12 process, no microservices, no message broker, no CQRS, no event bus, no caching layer. Current scope is **Phase 01 — platform foundation and identity** (`.planning/ROADMAP.md`): no commerce modules exist; `Store`, `Order`, and `GalleryAsset` exist only as Prisma schema capacity.

```text
┌─────────────────────────────────────────────────────────────────────┐
│                         NestJS 12 API (apps/api)                    │
│                                                                     │
│  main.ts bootstrap                                                  │
│    CORS allowlist → global ApiValidationPipe → global ApiExceptionFilter│
│    → global ClerkAuthGuard → global CapabilityGuard → setupOpenApi  │
├──────────────┬───────────────┬──────────────┬───────────────────────┤
│ HealthModule │  AuthModule   │LoggingModule │     IdentityModule    │
│ `health/`    │ `common/auth` │`common/`     │ `identity/`           │
│ +`common/   │ +`common/`    │`logging`     │ IdentityController    │
│  database`  │ `authorization`│             │ (registered at root)  │
└──────┬───────┴───────┬───────┴──────────────┴──────────┬────────────┘
       │               │                                 │
       ▼               ▼                                 ▼
┌───────────────────────────┐   ┌──────────────────┐   ┌───────────────┐
│   PrismaModule            │   │ ClerkTokenVerifier│   │ProviderRevocation│
│   PrismaService (single   │   │ → @clerk/backend  │   │→ Clerk backend │
│   PrismaClient + pg pool) │   │   verifyToken()   │   │  deleteUser()  │
│   `common/database/`      │   │ networkless JWT   │   │               │
└────────────┬──────────────┘   └──────────────────┘   └───────────────┘
             │
             ▼
┌─────────────────────────────────────────────────────────────────────┐
│                 PostgreSQL 17 (single database)                     │
│   `apps/api/prisma/schema.prisma`, migrations in                    │
│   `apps/api/prisma/migrations/`, generated client in                │
│   `apps/api/.generated` / `node_modules` via `prisma generate`      │
└─────────────────────────────────────────────────────────────────────┘
```

**Cross-module note:** `AuthModule` imports `IdentityModule` and consumes the `IDENTITY_RESOLVER` token it exports; `AppModule` imports both. `IdentityModule` imports `PrismaModule`. `HealthModule` imports `PrismaModule`. There are no known circular imports. `LoggingModule` is `@Global()`.

## Component Responsibilities

| Component | Responsibility | File |
|-----------|----------------|------|
| Bootstrap | Wire pipes, filters, guards, CORS, OpenAPI, shutdown hooks, listen :3000 | `apps/api/src/main.ts` |
| Root module | Compose `LoggingModule`, `HealthModule`, `IdentityModule`, `AuthModule`; register `IdentityController` | `apps/api/src/app.module.ts` |
| `ClerkAuthGuard` | Global deny-by-default authentication; bearer extraction; token verify; identity resolution; attach `request.user` | `apps/api/src/common/auth/clerk-auth.guard.ts` |
| `ClerkTokenVerifierService` | `ClerkTokenVerifier` port impl; official `@clerk/backend` `verifyToken()`, networkless JWT key, authorized-parties allowlist, pinned issuer/audience, custom-claim parsing, sanitized 401/403 | `apps/api/src/common/auth/clerk-token-verifier.ts` |
| `CapabilityGuard` | Global action-level authorization; `@RequireCapability` metadata; pure `hasRequiredCapability`; local state only | `apps/api/src/common/authorization/capability.guard.ts` |
| `@CurrentUser()` | Only source of caller identity in handlers; reads guard-attached `request.user`; throws 401 if absent | `apps/api/src/common/auth/current-user.decorator.ts` |
| `@IsPublic()` | Explicit metadata opt-out of authentication (`IS_PUBLIC_KEY`) | `apps/api/src/common/auth/is-public.decorator.ts` |
| `@RequireCapability()` | Explicit metadata requirement `MERCHANT`/`ADMIN` (`REQUIRE_CAPABILITY_KEY`); `CUSTOMER` excluded | `apps/api/src/common/authorization/require-capability.decorator.ts` |
| `validateEnv` | Single typed fail-closed configuration boundary; `AppConfig`; `REQUIRED_ENV_KEYS`; `ConfigurationError` names only keys | `apps/api/src/common/config/env.validation.ts` |
| `ApiValidationPipe` | One global validation policy: `transform`, `whitelist`, `forbidNonWhitelisted`, `forbidUnknownValues` | `apps/api/src/common/validation/validation.pipe.ts` |
| `ApiExceptionFilter` | One global exception→sanitized-envelope translation; server-only sink; stable codes; safe validation tokens; request id | `apps/api/src/common/errors/api-exception.filter.ts`, `apps/api/src/common/errors/api-error.ts` |
| `LoggingModule` | Global Pino (`nestjs-pino`); whitelist serializers; redaction; request id; outcome; `userId`; `service: ecom-v1-api` | `apps/api/src/common/logging/logging.module.ts`, `apps/api/src/common/logging/pino.config.ts` |
| `PrismaModule` / `PrismaService` | Single application-wide Prisma 7 client on `pg` adapter; pool max 5, 5s acquire, 10s idle; `$connect`/`$disconnect` + pool end; no generic base repository | `apps/api/src/common/database/prisma.module.ts`, `apps/api/src/common/database/prisma.service.ts` |
| `HealthModule` | Public `/health/live` (in-process) and `/health/ready` (bounded 5s `SELECT true AS ok`, 503 fail-closed) | `apps/api/src/health/*` |
| `IdentityModule` | Local-user provisioning, capability state, staged-closure + anonymization lifecycle; provides `IDENTITY_RESOLVER`; exports `IdentityService`, `IDENTITY_RESOLVER`, `AccountLifecycleService`; binds `PROVIDER_REVOCATION` | `apps/api/src/identity/identity.module.ts` |
| `IdentityService` | `IdentityResolver` impl; tombstone deny; find/refresh/re-read; conflict-safe first create; admin bootstrap; `currentProfile`; `grantCapability`/`revokeCapability` | `apps/api/src/identity/identity.service.ts` |
| `IdentityRepository` | Focused Prisma data access; `subjectDigestFor` HMAC; `USER_SELECT`; conditional profile refresh; nested atomic create; capability upsert/delete | `apps/api/src/identity/identity.repository.ts` |
| `isAdminOnFirstCreate` | Pure first-create admin policy: verified email + case-insensitive allowlist, create-branch only | `apps/api/src/identity/admin-bootstrap.policy.ts` |
| `AccountLifecycleService` | `deleteAccount` orchestration: obligations check, staged closure, single-transaction anonymization + tombstone, provider revocation after commit, concurrency handling | `apps/api/src/identity/account-lifecycle.service.ts` |
| `AccountLifecycleRepository` | `hasOutstandingObligations`, `acceptClosure`, `finalizeAnonymization`, `recordProviderOutcome`, `tombstoneFor`, `currentStatus` | `apps/api/src/identity/account-lifecycle.repository.ts` |
| `ClerkAccountRevocationService` | `ProviderRevocation` impl; `createClerkClient`, `users.deleteUser`, bounded 3-attempt retry, `classifyProviderError`, outcome recording; injectable `ClerkClientFactory` seam | `apps/api/src/identity/clerk-account-revocation.service.ts` |
| `IdentityController` | Thin HTTP layer for current caller only; `GET /users/me`; `DELETE /users/me` 204/202/409; no target-user input; `@Res` for explicit status | `apps/api/src/identity/identity.controller.ts` |
| OpenAPI assembler | Only `DocumentBuilder`/`SwaggerModule.createDocument`; bearer scheme `bearer`; deterministic `serializeOpenApiBaseline`; `setupOpenApi` at `api/docs`; `buildOpenApiDocument` | `apps/api/src/openapi.ts` |
| `emit-openapi.cjs` | Builds real `AppModule` with stubbed Prisma + placeholder env; writes deterministic baseline to gitignored `apps/api/.generated/openapi.baseline.json` | `apps/api/scripts/emit-openapi.cjs` |

## Pattern Overview

**Overall:** Feature-sliced modular monolith on NestJS — **thin controllers, business rules in services, persistence in repositories**, with **fail-closed security boundaries applied globally once**, **local-database authority for authorization**, and **explicit ports (dependency-injection tokens) at module edges** rather than reaching into another module's repository.

**Key Characteristics:**

- Deny-by-default authentication and capability authorization; no client-supplied identity/role/owner fields; no reliance on Clerk metadata for application capabilities.
- One global validation policy and one global sanitized error envelope; no leakage of stacks, SQL, provider errors, secrets, tokens, or PII.
- Domain modules are independent; cross-module calls go through a **service interface / injection token** (`IDENTITY_RESOLVER`, `CLERK_TOKEN_VERIFIER`, `PROVIDER_REVOCATION`), never another module's repository.
- **No premature abstraction**, no generic `BaseRepository`/`BaseService`, no `utils`, no event bus, no queue, no caching. Focused per-domain repositories (`IdentityRepository`, `AccountLifecycleRepository`).
- Persistence invariants pushed into the database: unique keys, FKs `ON DELETE RESTRICT`, `NOT NULL`, append-only trigger, single transactions for multi-row invariants; application checks mirrored against concurrent-write races (unique-violation `P2002` handling, conditional `updateMany`, re-check inside transaction).
- Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitReturns`, `noImplicitOverride`, `useUnknownInCatchVariables`); no `any`; `unknown` narrowed at trust boundaries; discriminated unions; `readonly`; `as const`; `satisfies`; enums derived from the single Prisma schema.
- Fail-closed everywhere: unknown claims rejected, unknown env rejected, provider errors recorded not authorizing, readiness 503, auth 401/403.
- Null vs undefined distinguished; `null` profile fields mean "anonymized", never "unknown".

## Layers

**HTTP / API boundary (`apps/api/src/main.ts`, controllers):**
- Purpose: transport, CORS, validation, error translation, OpenAPI metadata, HTTP status mapping, `@CurrentUser` extraction.
- Location: `apps/api/src/main.ts`, `apps/api/src/identity/identity.controller.ts`, `apps/api/src/health/health.controller.ts`, `apps/api/src/identity/dto/`
- Contains: Nest controllers, DTOs, decorators.
- Depends on: services, guards, pipe, filter.
- Used by: external HTTP clients; `@nestjs/swagger` document generation.

**Cross-cutting infrastructure (`apps/api/src/common/`):**
- `common/auth` — authentication boundary: `AuthModule`, `ClerkAuthGuard`, `ClerkTokenVerifierService`, `auth.types`, `CLERK_TOKEN_VERIFIER`, `IDENTITY_RESOLVER`, `@IsPublic`, `@CurrentUser`, `parseWebOrigins`, `isValidWebOrigin`, `buildCorsOptions`.
- `common/authorization` — `CapabilityGuard`, `@RequireCapability`, `hasRequiredCapability`, `RequiredCapability`.
- `common/config` — `validateEnv`, `AppConfig`, `REQUIRED_ENV_KEYS`, `ConfigurationError`.
- `common/database` — `PrismaModule`, `PrismaService`.
- `common/errors` — `ApiExceptionFilter`, `API_ERROR_CODES`, `API_ERROR_MESSAGES`, `ApiErrorBody`, `ApiErrorDetail`, `ExceptionSink`.
- `common/logging` — `LoggingModule`, `pino.config`, `requestIdFrom`, redaction, serializers.
- `common/validation` — `ApiValidationPipe`, `API_VALIDATION_OPTIONS`.
- Purpose: shared cross-cutting concerns; no domain logic.
- Depends on: NestJS, Prisma, Pino, Clerk, class-validator/transformer.

**Domain modules (`apps/api/src/identity/`, `apps/api/src/health/`, future `apps/api/src/<domain>/`):**
- Purpose: feature-owned controllers + services + repositories + DTOs + types + policy.
- `identity` owns local identity, capabilities, lifecycle, tombstones, provider revocation; `health` owns probes.
- Depends on: `common/*`, `PrismaModule`.
- Used by: `AppModule`, `AuthModule` (identity resolver), controllers.

**Persistence (`apps/api/prisma/`, Prisma client):**
- Purpose: PostgreSQL schema, immutable SQL migrations, generated client.
- Location: `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/0001_identity_foundation/migration.sql`, `apps/api/prisma7.config.ts`.
- Single `PrismaService`; migration CLI uses `DIRECT_URL`, runtime uses pooled `DATABASE_URL`.

**Test harness (`apps/api/src/test/`, co-located `*.spec.ts` / `*.e2e-spec.ts`):**
- `apps/api/src/test/setup.ts` deterministic non-secret env + restore; `apps/api/src/test/fixtures/private-resource.fixture.ts` test-only ownership/capability fixture (excluded from production build); `apps/api/src/test/app.e2e-spec.ts`; `apps/api/src/test/phase-01-acceptance.e2e-spec.ts` (real disposable PostgreSQL via `initdb`/`pg_ctl`, stubbed Clerk verifier + `PROVIDER_REVOCATION`, real resolver/guards/pipe/filter/lifecycle).
- `apps/api/src/common/database/schema.spec.ts` real-PostgreSQL constraint suite (354 lines).

## Data Flow

### Primary request path (authenticated route)

1. **Entry** — `main.ts` `bootstrap()` registers CORS → global `ApiValidationPipe` → global `ApiExceptionFilter` → global `ClerkAuthGuard` → global `CapabilityGuard`; `app.listen(3000)`.
2. **Validation** — `ApiValidationPipe` validates/narrows body/query/params against DTOs, strips/rejects unknown fields, rejects unknown-value objects. Failure → `BadRequestException` → `VALIDATION_FAILED`.
3. **Authentication** (`apps/api/src/common/auth/clerk-auth.guard.ts` `canActivate`) — `@IsPublic` bypass; strict `Authorization: Bearer <token>`; `ClerkTokenVerifierService.verify(token)` (official `@clerk/backend` `verifyToken`, `jwtKey`, `authorizedParties`, `issuer`, `audience`, custom claims `primaryEmail`/`displayName`/`emailVerified` parsed from `unknown`, 401 vs 403 split, nothing logged); then `IDENTITY_RESOLVER.resolveVerifiedIdentity(...)`, any failure → `UnauthorizedException('The request identity could not be resolved.')`; attaches frozen `AuthenticatedUser`.
4. **Identity resolution** (`apps/api/src/identity/identity.service.ts` `resolveVerifiedIdentity`) —
   a. permanent keyed tombstone check: `subjectDigestFor(clerkUserId, tombstoneSecret)` HMAC-SHA256 hex vs `identity_tombstones.subject_digest` → 401;
   b. `IdentityRepository.findByClerkSubject`; `ANONYMIZED` → 401; staged-closure statuses remain usable; `refreshProfile` conditional `updateMany` (only changed values); re-read; re-check `ANONYMIZED`;
   c. first create: `isAdminOnFirstCreate(email, emailVerified, adminEmails)`; `createUser` atomic nested create `CUSTOMER` (+ `ADMIN`); on `P2002` re-read winner (`created: false`); re-check `ANONYMIZED`;
   d. returns `{ user, created }`, user = frozen `AuthenticatedUser { id, clerkUserId, email, displayName, capabilities }`, capabilities sorted `CUSTOMER` < `MERCHANT` < `ADMIN`; Clerk subject never leaves.
5. **Authorization** (`capability.guard.ts`) — reads `REQUIRE_CAPABILITY_KEY` only from handler/class metadata; no metadata → authenticated baseline passes; else pure `hasRequiredCapability(user.capabilities, required)`; missing user → 401; insufficient → 403; never reads body/query/params/headers/Clerk claims. Guard order: `ClerkAuthGuard` then `CapabilityGuard`.
6. **Controller** (`identity.controller.ts`) — thin; `@CurrentUser()` only; never accepts target user id; self-only.
7. **Service** — business rules; no HTTP types inside services where avoidable; ports for externals.
8. **Repository** (`identity.repository.ts`, `account-lifecycle.repository.ts`) — explicit `select`s (no `SELECT *`); ownership/ownership-scoped predicates in the query; transactions for multi-row invariants; `PrismaService`.
9. **Persistence** — PostgreSQL via Prisma; `$transaction`; append-only `lifecycle_events`; `P2002` mapping.
10. **Response** — DTO projection (`UserProfileDto`, `AccountDeletionResultDto`); controller status mapping; global filter sanitizes any thrown error to `ApiErrorBody { statusCode, code, message, requestId, details? }`; request completion logged by Pino.

### Account deletion flow (`DELETE /users/me`, `docs/identity/account-deletion.md`)

1. `IdentityController.deleteAccount` → `AccountLifecycleService.deleteAccount(@CurrentUser())`; body DTO rejects any supplied fields; no target id.
2. Guard already denies keyed-tombstoned / `ANONYMIZED` subjects with 401 before reaching the handler; empty `clerkUserId` → 401.
3. `AccountLifecycleRepository.hasOutstandingObligations(userId)` — in-flight orders `PENDING_PAYMENT`/`PAID`/`SHIPPED` (`IN_FLIGHT_ORDER_STATUSES`) where user is buyer OR store owner.
4. **Staged closure** when obligations exist: `acceptClosure(userId)` single transaction — re-check obligations inside tx; `users.lifecycle_status` `ACTIVE`/`CLOSURE_REQUESTED` → `CLOSURE_ACCEPTED`; stores `ACTIVE`/`CLOSURE_REQUESTED` → `CLOSED` (new sales stop; `MERCHANT` retained for restricted completion/refund); `ADMIN` revoked for this user; append-only events only on rows that changed; if no obligations remain → `false`, fall through to finalize. Returns `CLOSURE_ACCEPTED` → **HTTP 202** `{ code, lifecycleStatus }`.
5. **Final anonymization** otherwise: `finalizeAnonymization(...)` single transaction — user `ANONYMIZED`, `email`/`displayName`/`clerkSubject` → `NULL`, `ADMIN` revoked, `IdentityTombstone` inserted (`subjectDigest` HMAC of Clerk `sub`, `expiresAt: null`, `providerRevocationOutcome: PENDING`, attempts 0; **no raw subject/email/PII**), events `PROFILE_ANONYMIZED` + `CAPABILITY_REVOKED` + `TOMBSTONE_WRITTEN`. No user row deletion; store/order FKs retained. On `P2002` tombstone race: verify row is `ANONYMIZED`, then skip re-revocation only if tombstone already `REVOKED` (idempotent success) else 409 `ConflictException`; never claim success without confirmed local state.
6. **Provider revocation after local commit** (fail-closed): `PROVIDER_REVOCATION.revoke(userId, clerkSubject, subjectDigest)` → `ClerkAccountRevocationService` Clerk `users.deleteUser`, up to `MAX_REVOCATION_ATTEMPTS = 3`, `classifyProviderError` stable classes, `recordProviderOutcome` conditional `PENDING → REVOKED|FAILED` + append-only event with sanitized `detail`, no PII/digest in event log; never rolls back or restores access. `REVOKED` → `ACCOUNT_ANONYMIZED` → **HTTP 204**; `FAILED` → `PROVIDER_REVOCATION_FAILED` → **HTTP 409** `{ code, lifecycleStatus: 'ANONYMIZED' }`.
7. **Replay after completion** → 401 from the global guard (tombstone + cleared `clerk_subject`), not an idempotent 204 over HTTP.

### Provider/port edges

- `CLERK_TOKEN_VERIFIER` (Symbol) → `ClerkTokenVerifierService` (`ClerkTokenVerifier` interface); tests override.
- `IDENTITY_RESOLVER` (Symbol) → `IdentityService` (`IdentityResolver` interface); cross-module contract for the guard; tests override.
- `PROVIDER_REVOCATION` (Symbol) → `ClerkAccountRevocationService` (`ProviderRevocation` interface); local transaction testable without credentials; tests stub.
- `READINESS_TIMEOUT_TOKEN` (`'READINESS_TIMEOUT_MS'`) → 5000; test seam for bounded readiness.
- `ClerkClientFactory` injectable seam → `createClerkClient`.
- `ExceptionSink` injected into `ApiExceptionFilter` → Pino in `main.ts`, capturing sink in tests.

### State management

- No in-process session/cache; all state in PostgreSQL + Clerk (external authority).
- `PrismaService` singleton; config immutable frozen; `AuthenticatedUser` frozen; pure helpers (`hasRequiredCapability`, `isAdminOnFirstCreate`, `subjectDigestFor`, `parseWebOrigins`, `isValidWebOrigin`, `classifyProviderError`, `outcomeFrom`, `requestIdFrom`, `serializeOpenApiBaseline`).
- Append-only `lifecycle_events`; conditional writes; transactions; unique constraints + `P2002`; no mutable module-level state besides the filter's `serverLogger` fallback and `LOG_LEVEL`.

## Key Abstractions

**`AuthenticatedUser`** (`apps/api/src/common/auth/auth.types.ts`): `{ id, clerkUserId, email: string|null, displayName: string|null, capabilities: readonly ApplicationCapability[] }`, frozen. Null profile fields only for anonymized; no lifecycle/tombstone/provider fields. `ApplicationCapability = 'CUSTOMER' | 'MERCHANT' | 'ADMIN'`; `CUSTOMER` baseline; additive independent; not derived from Clerk.

**`VerifiedClerkIdentity`**: `{ clerkUserId, email, displayName, emailVerified }`, parsed from verified custom claims; `ClerkTokenVerifier` / `IdentityResolver` ports with Symbol tokens.

**`ResolvedIdentity` / `IdentityResolutionResult`**: `{ user, created }`; `ResolveVerifiedIdentityInput`.

**`UserProfile` / `UserProfileDto`**: `{ id, email, displayName, capabilities }` only.

**Local user record** (`LocalUserRecord`): DB row projection incl. `lifecycleStatus` + `capabilities`, internal only.

**`UserLifecycleStatus`**: `ACTIVE | CLOSURE_REQUESTED | CLOSURE_ACCEPTED | ANONYMIZED`. **`StoreLifecycleStatus`**: `ACTIVE | CLOSURE_REQUESTED | CLOSED`. **`OrderStatus`**: `PENDING_PAYMENT | PAID | SHIPPED | DELIVERED | CANCELLED | PAYMENT_FAILED`. Prisma enums are source of truth; TS types re-exported (`account-lifecycle.types.ts`); no states invented.

**Account-deletion result** (`AccountDeletionResult` / `AccountDeletionResultDto`): `AccountDeletionCode = 'ACCOUNT_ANONYMIZED' | 'CLOSURE_ACCEPTED' | 'PROVIDER_REVOCATION_FAILED'` + `lifecycleStatus`; `ProviderRevocation` / `ProviderRevocationResult { outcome: TombstoneRevocationOutcome (PENDING|REVOKED|FAILED), attempts, errorCode }`; `IN_FLIGHT_ORDER_STATUSES`; `AccountLifecycleConfig`. `AccountDeletionRequestDto` accepts nothing (`@IsEmpty` `userId` guard field).

**Tombstone** (`IdentityTombstone`): keyed permanent deny; `subjectDigestFor` = `createHmac('sha256', tombstoneSecret).update(clerkSubject,'utf8').digest('hex')`; no expiry invented; `TOMBSTONE_SECRET` immutable key material (≥16 chars, non-placeholder, validated; rotation requires re-hash migration); provider bookkeeping `providerRevocationOutcome/Attempts/LastErrorCode/RevokedAt`.

**AppConfig** (`apps/api/src/common/config/env.validation.ts`): typed immutable; `REQUIRED_ENV_KEYS` = `DATABASE_URL`, `DIRECT_URL`, `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`, `CLERK_WEB_ORIGIN`, `CLERK_ISSUER`, `CLERK_AUDIENCE`, `ADMIN_EMAILS`, `TOMBSTONE_SECRET`; pool constants `DATABASE_POOL_MAX=5`, `DATABASE_ACQUIRE_TIMEOUT_MS=5000`, `DATABASE_IDLE_TIMEOUT_MS=10000`; `MIN_TOMBSTONE_SECRET_LENGTH=16`; `ConfigurationError` names keys only. `DATABASE_URL`/`DIRECT_URL` must be `postgres://|postgresql://`; `CLERK_ISSUER` http(s); `CLERK_WEB_ORIGIN` non-empty valid origins (`isValidWebOrigin`, no trailing slash/path/credentials); `ADMIN_EMAILS` comma list normalized lower-case. `LOG_LEVEL` optional outside this boundary. `.env*` secrets never read by tooling; `.env.example` template only.

**ApiErrorBody**: `{ statusCode, code, message, requestId, details? }`; `API_ERROR_CODES` = `VALIDATION_FAILED, BAD_REQUEST, UNAUTHENTICATED, FORBIDDEN, NOT_FOUND, CONFLICT, SERVICE_UNAVAILABLE, HTTP_ERROR, INTERNAL_ERROR`; fixed `API_ERROR_MESSAGES`; `ApiErrorDetail { field, constraint }` safe tokens only. Mapping: 400→BAD_REQUEST/VALIDATION_FAILED, 401→UNAUTHENTICATED, 403→FORBIDDEN, 404→NOT_FOUND, 409→CONFLICT, 503→SERVICE_UNAVAILABLE, other `HttpException`→HTTP_ERROR, else 500→INTERNAL_ERROR.

**OpenAPI contract**: single assembler; `OPENAPI_TITLE='ecom-v1 API'`, `OPENAPI_VERSION='0.1.0'`, `OPENAPI_PATH='api/docs'`, `BEARER_SECURITY_SCHEME='bearer'`, `PLANNED_CLIENT_GENERATOR='@hey-api/openapi-ts'` `0.99.0` (Phase 4); no client generated in Phase 1.

## Entry Points

**HTTP server** — `apps/api/src/main.ts`; `start:prod` = `node dist/main.js`; port 3000; `apps/api/nest-cli.json` sourceRoot `src`, output `dist`, `tsconfig.build.json`, `deleteOutDir`. Container `apps/api/Dockerfile`; Compose `compose.yaml`. Package `@ecom-v1/api` scripts: `build`, `start:prod`, `typecheck`, `test`, `test:watch`, `db:generate`, `db:deploy`, `db:test`, `openapi:emit`, `verify`.

**Routes (Phase 1):**
- `GET /health/live` — public; `{status:'ok'}`.
- `GET /health/ready` — public; `{status:'ok', checks:{database:{status:'up'}}}`; 503 detail-free.
- `GET /users/me` — authenticated; `UserProfileDto`.
- `DELETE /users/me` — authenticated self-only; 204 / 202 / 409.
- `GET /api/docs` — OpenAPI UI (document; not itself a domain route).
- **Test-only:** `GET /private/orders/:id`, `POST /private/admin/action` in `PrivateResourceFixtureModule` (`apps/api/src/test/fixtures/private-resource.fixture.ts`), never in production `AppModule`; ownership `findOrderForOwner(id, currentUser)` single DB predicate; 404 non-disclosing; `@RequireCapability('ADMIN')`.

**Persistence entrypoints:**
- `apps/api/prisma/schema.prisma`.
- Migration `apps/api/prisma/migrations/0001_identity_foundation/migration.sql` (immutable; forward-only; Prisma `_prisma_migrations` ledger; append-only trigger `reject_lifecycle_event_mutation` on `lifecycle_events`; `ON DELETE RESTRICT`; `CREATE SCHEMA public`; `gen_random_uuid()`).
- `prisma7.config.ts` (Prisma 7 CLI; `schema`, `migrations.path`, `datasource.url=DIRECT_URL` only when set so `prisma generate` needs no DB).
- `prisma generate` (`db:generate`, `apps/api/scripts`, Docker `RUN pnpm --filter @ecom-v1/api db:generate`; `ignoreScripts: true` repo-wide).
- `prisma migrate deploy` (`db:deploy`, container `CMD ... db:deploy && start:prod`, gated on PostgreSQL healthy; `scripts/verify-phase-01.sh`, `scripts/test-migrations.sh` `db:test`).
- `apps/api/scripts/test-migrations.sh` — disposable PG (Docker or `initdb`/`pg_ctl`), apply → `DROP SCHEMA public CASCADE` → re-apply, table count, `schema.spec.ts`; `TEST_DATABASE_URL`.
- `apps/api/scripts/emit-openapi.cjs` — `openapi:emit` → `apps/api/.generated/openapi.baseline.json` (gitignored).

**Ops / verification:**
- `scripts/verify-phase-01.sh` — `pnpm run verify:phase-01`: `vp check` lint, disposable PG + `db:deploy`, API `verify` (`db:generate` + typecheck + `nest build` + `db:test` + full Vitest), `docker compose config`, `docker compose build api`; non-secret placeholders; honest skip note when no Docker daemon.
- `.github/workflows/ci.yml`, `compose.yaml`, `apps/api/Dockerfile`, `apps/api/.env.example`, `.nvmrc`, `tsconfig.base.json`, `apps/api/tsconfig.json`, `apps/api/tsconfig.build.json`, root `vite.config.ts` (`vp`, single test project `apps/api/vitest.config.ts`, fmt single-quote, fmt check disabled, lint enabled), `apps/api/vitest.config.ts` (node, isolated workers, `src/test/setup.ts`, `src/**/*.spec.ts` + `src/**/*.e2e-spec.ts`), `.opencode/plugins/graphify.js`, `GRAPHIFY.md`, `graphify-out/` (gitignored).

## Architectural Constraints

- **Threading:** single-threaded Node event loop; no worker threads, no cluster; concurrency handled at the database (unique keys, conditional updates, transactions, `P2002` handling, bounded `Promise.race` readiness timeout; no sleeps in production code).
- **Global state:** no module-level mutable application state. Singletons: `PrismaService`, `LoggingModule`, guards registered once globally; frozen `AppConfig`; module-level frozen constant tables (`API_ERROR_*`, `LOG_REDACT_PATHS`, `WEAK_TOMBSTONE_SECRETS`, `IN_FLIGHT_ORDER_STATUSES`, `CAPABILITY_ORDER`, `TEST_ENV_DEFAULTS`); `serverLogger` fallback in `ApiExceptionFilter`. Global guards applied in `main.ts`, not per-route; global pipe/filter registered once.
- **Global registration order:** CORS → `ApiValidationPipe` → `ApiExceptionFilter` → `ClerkAuthGuard` → `CapabilityGuard` → OpenAPI. Deny-by-default; `@IsPublic` explicit.
- **Circular imports:** none known. `AuthModule` → `IdentityModule` one direction; `AppModule` composes both; `IdentityController` registered at root consuming exported `IdentityService`; test-only `PrivateResourceFixtureModule` separate.
- **Database:** one PostgreSQL; one `PrismaService`; no second client; no schema auto-sync; versioned immutable migrations; `DIRECT_URL` for migration CLI vs pooled `DATABASE_URL` runtime; conservative pool; `SELECT` explicit; ownership in DB predicate; `ON DELETE RESTRICT`; append-only audit; no `SELECT *`; no speculative indexes (only owner/buyer/digest/user indexes).
- **Module boundaries:** domain modules independent; cross-module via exported service interfaces/tokens; no reaching into another module's repository; controllers never decide authorization or ownership; no `BaseRepository`/`BaseService`; no shared package without two real consumers; `src/test` excluded from production build.
- **Identity/authorization:** Clerk only authenticates; every capability/ownership from local DB; `@CurrentUser` only identity source; no client role/owner fields; unknown token/claims fail closed; no token/profile logging; `emailVerified` only used for admin-on-first-create; `TOMBSTONE_SECRET` immutable; permanent keyed tombstone local-first; provider revocation after commit; fail closed on provider error; `ADMIN` separately granted, revoked on closure/anonymization; `MERCHANT` retained under staged closure.
- **Error boundary:** single filter; stable machine codes; sanitized fixed prose; no stack/SQL/provider detail to clients; details server-side only; request-id correlation; `forbidUnknownValues`.
- **Logging:** Pino only; no secrets/tokens/bodies/PII; whitelist serializers; redaction; `x-request-id` safe-token reuse or UUID; `LOG_LEVEL`.
- **Config:** `validateEnv()` once at bootstrap and in `PrismaService`/`ClerkTokenVerifierService` constructors; fail closed; names only. `ClerkTokenVerifierService` constructor throws if authorized-parties empty.
- **OpenAPI:** one assembler; no second document source; deterministic output; version frozen only at Phase 4.
- **Build output:** `dist/`, `apps/api/.generated/`, `node_modules/`, `graphify-out/`, `.env*`, `coverage/` gitignored; `.planning/` tracked; `src/test` excluded from `tsconfig.build.json`.
- **Dependencies:** pnpm workspaces; `ignoreScripts: true`; `allowBuilds` placeholders; no overlapping tools; no paid tiers; exact pinned versions; Prisma 7 generated client required explicitly.

## Anti-Patterns

### Reaching into another module's repository

**What happens:** A domain module imports another module's `*Repository` (e.g. using `IdentityRepository` from `identity` inside `auth`, or querying `prisma.user` for identity in another feature) instead of depending on the exported service interface.
**Why it's wrong:** Breaks module boundaries, bypasses invariants (tombstone check, `ANONYMIZED` re-check, profile refresh, capability ordering), and hides SQL/rules.
**Do this instead:** Inject the `IDENTITY_RESOLVER` token / exported `IdentityService`; define a narrow port (`CLERK_TOKEN_VERIFIER`, `PROVIDER_REVOCATION`); keep ownership-scoped queries inside the owning module's repository. See `apps/api/src/identity/identity.module.ts`, `apps/api/src/common/auth/auth.module.ts`.

### Client-supplied identity or authorization

**What happens:** Reading `userId`, `role`, `capability`, `ownerId`, `buyerUserId`, etc. from request body/query/params/headers, or trusting Clerk metadata/claims for application roles, or adding an `@IsPublic` route with no need.
**Why it's wrong:** Privilege escalation; breaks deny-by-default; contradicts `ClerkAuthGuard` + `CapabilityGuard` contracts.
**Do this instead:** `@CurrentUser()` only; `@RequireCapability('ADMIN'|'MERCHANT')` server metadata; capability checks against local `user.capabilities`; ownership enforced in the DB predicate (`findOrderForOwner(id, currentUser)` style); `forbidNonWhitelisted`. See `apps/api/src/common/auth/current-user.decorator.ts`, `apps/api/src/common/authorization/capability.guard.ts`, `apps/api/src/test/fixtures/private-resource.fixture.ts`.

### Leaking internals in responses or logs

**What happens:** Returning Clerk `sub`, tombstone digests, lifecycle audit rows, stacks, SQL, provider messages, secrets; or logging `Authorization`, cookies, bodies, profile values, raw tokens.
**Why it's wrong:** PII/secret disclosure; provider/implementation leakage; breaks sanitized-envelope contract.
**Do this instead:** Explicit DTO projections (`UserProfileDto`, `AccountDeletionResultDto`); `ApiExceptionFilter` fixed prose; stable non-PII codes; Pino whitelist + redaction; `x-request-id` safe tokens; `ConfigurationError` names only; append-only event `detail` sanitized; never read `.env`. See `apps/api/src/common/errors/api-exception.filter.ts`, `apps/api/src/common/logging/pino.config.ts`.

### Fat controllers / logic in HTTP layer

**What happens:** A controller computes business rules, queries Prisma directly, decides authorization/ownership, or builds SQL.
**Why it's wrong:** "A controller that builds SQL is a layering defect" (`CODING_CONVENTIONS.md`); untestable; inconsistent error semantics.
**Do this instead:** Thin controller → service → repository; DTOs at boundary; `@CurrentUser`. See `apps/api/src/identity/identity.controller.ts`, `apps/api/src/identity/identity.service.ts`, `apps/api/src/identity/identity.repository.ts`.

### Generic base repository / service / `utils` / `Base*`

**What happens:** Introducing `BaseRepository`, `BaseService`, generic CRUD, or a `utils` grab-bag.
**Why it's wrong:** Hides the SQL and the rules that matter; premature abstraction; `CODING_CONVENTIONS.md` rejects by default.
**Do this instead:** Focused per-domain repositories; explicit slightly repetitive code; interface at third duplication. See `apps/api/src/identity/identity.repository.ts` comment.

### Bypassing validation / unknown fields

**What happens:** Accepting unvalidated `object`, extra fields, or unknown values at HTTP boundary; silently dropping unknown fields.
**Why it's wrong:** `forbidUnknownValues`, `whitelist`, `forbidNonWhitelisted` contract; T-05-01.
**Do this instead:** Class-validator DTOs with metadata; `ApiValidationPipe`; reject unknown; `@IsEmpty` guard field for no-input endpoints. See `apps/api/src/common/validation/validation.pipe.ts`, `apps/api/src/identity/dto/account-deletion.dto.ts`.

### Treating provider revocation failure as authorization or rollback

**What happens:** Restoring local access or rolling back anonymization when Clerk `deleteUser` fails; re-revoking a concurrent winner; overwriting terminal provider outcome.
**Why it's wrong:** Breaks local-first authoritative tombstone; WR-02/WR-03; "failed ≠ unknown"; fail closed.
**Do this instead:** Local transaction commits first; provider after; record `FAILED` bookkeeping; conditional `PENDING→terminal`; 409 `PROVIDER_REVOCATION_FAILED`; never restore. See `apps/api/src/identity/account-lifecycle.service.ts`, `apps/api/src/identity/clerk-account-revocation.service.ts`.

### Second OpenAPI document source or hand-written parallel types

**What happens:** Building another `DocumentBuilder`, generating a separate contract, or hand-writing frontend types parallel to the API.
**Why it's wrong:** Contract drift; `openapi.ts` says "This is the ONLY place..."; OpenAPI is single source.
**Do this instead:** Extend `apps/api/src/openapi.ts`; `@nestjs/swagger` decorators; `emit-openapi.cjs`; Phase 4 generated client.

### Mutating / non-append-only audit or restoring deleted records

**What happens:** `UPDATE`/`DELETE` on `lifecycle_events`, deleting `users`/`stores`/`orders`, or cascade-deleting retained references.
**Why it's wrong:** Append-only DB trigger rejects it; D-07 retained integrity; `ON DELETE RESTRICT`.
**Do this instead:** Insert new events; anonymize in place; `updateMany` conditional; transactions. See migration `reject_lifecycle_event_mutation`.

### Unmigrated schema changes / `SELECT *`

**What happens:** Editing schema without a versioned migration, enabling auto-sync, or selecting all columns.
**Why it's wrong:** `CODING_CONVENTIONS.md`; breaks immutable applied migrations; discloses unneeded data.
**Do this instead:** New forward-only migration; `prisma migrate deploy`; explicit `select`; `prisma generate`. See `apps/api/prisma/`, `apps/api/scripts/test-migrations.sh`.

## Error Handling

**Strategy:** Fail closed; single global `ApiExceptionFilter`; stable machine-readable `ApiErrorCode` + fixed prose + `requestId`; no leakage; server-side detail only; distinguish confirmed failure from unknown outcome; correct HTTP status families (400/401/403/404/409/503/500).

**Patterns:**
- Nest `UnauthorizedException` → 401 `UNAUTHENTICATED` (generic `Authentication is required.`; distinct verifier 401 vs `PROFILE_INCOMPLETE` 403; resolution-failure 401; auth guard re-throws verifier outcomes; `@CurrentUser` 401).
- `ForbiddenException` → 403 `FORBIDDEN` (insufficient capability; profile incomplete; generic `You are not permitted...`).
- `BadRequestException` → 400 `BAD_REQUEST` or `VALIDATION_FAILED` (class-validator array; safe `field`/`constraint` tokens; `MAX_TOKEN_LENGTH`, `SAFE_TOKEN`).
- `NotFoundException` → 404 `NOT_FOUND` non-disclosing (owned-resource pattern).
- `ConflictException` → 409 `CONFLICT` `ApiErrorBody` (e.g. `LOCAL_ANONYMIZATION_INCOMPLETE`) via filter. Separately, `DELETE /users/me` uses `@Res` and returns `AccountDeletionResultDto` `{ code, lifecycleStatus }` (not `ApiErrorBody`) for its explicit **202 `CLOSURE_ACCEPTED`** and **409 `PROVIDER_REVOCATION_FAILED`**; 204 has no body; thrown `ConflictException`s on this route still flow through the filter as `ApiErrorBody`.
- `ServiceUnavailableException` → 503 `SERVICE_UNAVAILABLE` detail-free (readiness; `finally` clears timer).
- `HttpException` passthrough status → `HTTP_ERROR`; unknown → 500 `INTERNAL_ERROR`; sink `error(...)` with `err`, `requestId`, `route`, `code`, `statusCode`; message `'request failed'`.
- Prisma `P2002` unique violation handled explicitly (identity first-create race; tombstone race), not converted globally to 409.
- `Promise.race` bounded readiness; `clearTimeout`; `timer.unref`.
- `useUnknownInCatchVariables`; `catch { }` sanitization where nothing may leak; provider `classifyProviderError`.
- `ConfigurationError` at startup (fail closed, key names only).
- `ApiExceptionFilter` constructed with `ExceptionSink`; production `main.ts` wires Pino `Logger.error`.

## Cross-Cutting Concerns

**Logging:** `LoggingModule.forRoot({ pinoHttp })`, `nestjs-pino` `Logger`, `app.useLogger`; `bufferLogs`; `pinoLoggerOptions` (`level`, redact `LOG_REDACT_PATHS` `[REDACTED]`, `base.service`, whitelist `req`/`res` serializers, `genReqId`, `customProps`, `autoLogging`); `requestIdFrom` (`x-request-id` safe token or `request.id` or `randomUUID`); `outcomeFrom`; `createRequestLogContext`; no `LOG` of secrets/PII; `apps/api/src/common/logging/pino.config.ts`. Structured fields `requestId`, `userId`, `outcome`, `route`, `code`, `statusCode`. `docs/operations/local-development.md`; `CODING_CONVENTIONS.md` logging section.

**Validation:** `ApiValidationPipe` global; class-validator + class-transformer; DTOs; `whitelist`/`forbidNonWhitelisted`/`forbidUnknownValues`/`transform`; env `validateSync` + `plainToInstance` with `forbidUnknownValues: false` on picked keys; custom checks (`isValidWebOrigin`, `MIN_TOMBSTONE_SECRET_LENGTH`, `WEAK_TOMBSTONE_SECRETS`, `isAdminOnFirstCreate` normalization); unknown Clerk claims narrowed from `unknown`; DB-level constraints.

**Authentication:** Clerk; no app passwords/JWT issuance/refresh; networkless `verifyToken`; `CLERK_JWT_KEY`, `CLERK_WEB_ORIGIN`, `CLERK_ISSUER`, `CLERK_AUDIENCE`, `CLERK_SECRET_KEY`; custom JWT-template claims `primaryEmail`, `displayName`, `emailVerified`; `@IsPublic` explicit; `docs/identity/clerk-integration.md`. CORS allowlist explicit, credentials, no wildcard, `buildCorsOptions`; `parseWebOrigins`.

**Authorization:** application-owned; local DB; `ApplicationCapability`; `@RequireCapability`; `CapabilityGuard` after `ClerkAuthGuard`; ownership in DB predicate; server-derived; no client role fields; `docs/architecture/phase-01-journeys.md`. Merchant capability will derive from owned active store in a later phase (comment in `capability.guard.ts`); currently `grantCapability` explicit.

**Configuration:** `validateEnv`; `.env.example`; no secrets in repo; `.env*` gitignored; Compose passes env; Docker production `NODE_ENV=production`; `.nvmrc`/`engines`/Corepack.

**Database transactions:** `$transaction`; multi-row invariants; append-only; conditional update; race handling; `ON DELETE RESTRICT`; isolation expectations stated in code comments where relevant; no ad hoc table creation in tests; real-PG disposable DB tests.

**Health:** liveness vs readiness distinct; public; bounded; fail closed; `docs/architecture/phase-01-journeys.md`; Compose healthcheck uses `/health/live`; DB readiness independent.

**OpenAPI / contract:** `apps/api/src/openapi.ts`; `@nestjs/swagger`; `BEARER_SECURITY_SCHEME`; `@ApiTags`; `@ApiOperation`; responses; `@ApiBearerAuth`; `@ApiBody`; `@ApiNoContentResponse`; `@ApiResponse`; `@ApiProperty`; deterministic `stableValue`; `@ecom-v1/api openapi:emit`; `.generated` gitignored; Phase 4 `@hey-api/openapi-ts@0.99.0`.

**Shutdown:** `app.enableShutdownHooks()`; `PrismaService.onModuleDestroy`; pool `end()`.

**Testing architecture:** Vitest + Nest `@nestjs/testing` + Supertest; unit co-located `.spec.ts`; API `.e2e-spec.ts`; `src/test/setup.ts` deterministic env restore; `isolate: true`; stub Prisma + override `CLERK_TOKEN_VERIFIER`/`IDENTITY_RESOLVER`/`PROVIDER_REVOCATION`; real disposable PostgreSQL suites; `TESTING_CONVENTIONS.md`; `scripts/verify-phase-01.sh`. No sleeps, no `.only`, no skipped-without-reason, arrange/act/assert, `SCREAMING_SNAKE_CASE` constants. Production build excludes tests.

## References

- `CODING_CONVENTIONS.md`, `TESTING_CONVENTIONS.md`, `GIT_CONVENTIONS.md`, `GIT_WORKFLOW.md`, `GSD_WORKFLOW.md`, `AGENTS.md`
- `master-document.md`, `.planning/PROJECT.md`, `.planning/REQUIREMENTS.md`, `.planning/ROADMAP.md`, `.planning/STATE.md`, `.planning/GSD-CONTEXT.md`
- `.planning/research/STACK.md`, `.planning/research/ARCHITECTURE.md`, `.planning/codebase/CONVENTIONS.md`, `.planning/codebase/STRUCTURE.md` (this focus), `GRAPHIFY.md`
- `docs/architecture/phase-01-journeys.md`, `docs/identity/account-deletion.md`, `docs/identity/clerk-integration.md`, `docs/operations/local-development.md`, `docs/verification/phase-01-verification.md`
- `apps/api/src/main.ts`, `apps/api/src/app.module.ts`, `apps/api/src/openapi.ts`, `apps/api/prisma/schema.prisma`, `apps/api/prisma7.config.ts`, `apps/api/vitest.config.ts`, `apps/api/nest-cli.json`, `apps/api/tsconfig*.json`, `apps/api/Dockerfile`, `compose.yaml`, `.github/workflows/ci.yml`, `scripts/verify-phase-01.sh`, `DEPENDENCIES.md`, `apps/api/.env.example`

---

*Architecture analysis: 2026-12-04*
