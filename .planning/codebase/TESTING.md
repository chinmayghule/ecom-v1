# Testing Patterns

**Analysis Date:** 2026-12-04

## Prescriptive Testing Rules

Prescriptive testing rules — test levels, what belongs at each level, organisation
and naming, test-data isolation, migration verification, what to do when a test
fails, definition of done, timing — live in the hand-crafted **`TESTING_CONVENTIONS.md`
at the repository root**; read that file rather than restating it. Engineering
conventions (including `CODING_CONVENTIONS.md` → Named values: magic numbers in
named `SCREAMING_SNAKE_CASE` constants, no `any`, strict TS) are separate;
`.planning/codebase/CONVENTIONS.md` points at `CODING_CONVENTIONS.md`. This
document describes only what testing **actually exists** in this repo today.

Project skills: no `.claude/skills/` or `.agents/skills/` directory exists;
`.opencode/plugins/graphify.js` is a plugin, not a testing skill.

## Test Framework

**Runner:**
- Vitest `5.1.0` (`vitest` in `apps/api/package.json` devDependencies)
- Orchestrated by Vite+ `vite-plus` `1.6.0` (`vp test`); root `vite.config.ts`
  registers exactly one test project, `apps/api/vitest.config.ts`, with project
  name `api`
- Config: `apps/api/vitest.config.ts`

**Assertion Library:**
- Vitest built-in `expect`; no separate assertion library

**Nest / HTTP testing:**
- `@nestjs/testing` `12.5.0` (`Test.createTestingModule`, `TestingModule`,
  `overrideProvider(...).useValue(...)`, `moduleRef.get(...)`)
- `supertest` `7.3.2` + `@types/supertest` for HTTP-level requests against
  `app.getHttpServer()` (registered pipes/filters/guards exactly as production
  registers them: `ApiValidationPipe`, `ApiExceptionFilter`, `ClerkAuthGuard`,
  `CapabilityGuard`)

**Shared setup:**
- `apps/api/src/test/setup.ts` (Vitest `setupFiles`): sets deterministic,
  non-secret env defaults before every test (`NODE_ENV=test`, `TZ=UTC`, dummy
  `DATABASE_URL`/`DIRECT_URL`, placeholder `CLERK_SECRET_KEY` /
  `CLERK_JWT_KEY` / `CLERK_WEB_ORIGIN` / `CLERK_ISSUER` / `CLERK_AUDIENCE` /
  `ADMIN_EMAILS` / `TOMBSTONE_SECRET`) and restores original values in
  `afterEach`. Values such as `sk_test_placeholder`, `jwt_test_placeholder`,
  `tombstone-test-placeholder` are non-secret. No live database or real Clerk
  credential is needed for unit tests.
- Vitest `globals: false` — every spec imports `describe`, `it`, `expect`,
  hooks, `vi` explicitly from `vitest`
- `environment: 'node'`; `isolate: true` — each test file runs in an isolated
  worker; no mutable fixture is shared across files (comment in
  `apps/api/vitest.config.ts`: real-PostgreSQL suites will give each worker its
  own disposable database)

**What is NOT present (current state):**
- No Playwright, no browser end-to-end tests, no React Testing Library — there
  is no web app yet; `apps/` contains only `apps/api`. `TESTING_CONVENTIONS.md`
  names Vitest + Supertest + React Testing Library + Playwright as the target
  direction; only Vitest + Supertest are in use.
- No coverage provider (`@vitest/coverage-*` not installed), no `coverage`
  script, no thresholds. `TESTING_CONVENTIONS.md` states coverage percentage is
  not a target. `vitest run` reports only test counts.
- No `vi.mock` module mocking anywhere; mocking is dependency injection +
  `overrideProvider`, `vi.fn`, `vi.spyOn`, `vi.restoreAllMocks`
- No `.only`, `.skip`, or `.todo`; no skipped tests
- No fake timers (`vi.useFakeTimers` unused); `TZ=UTC` is set; timestamps in
  `apps/api/src/common/auth/clerk-token-verifier.spec.ts` are generated relative
  to `Date.now()` for locally signed JWTs
- No test DB framework / testcontainers; disposable local PostgreSQL clusters
  are provisioned with `initdb` / `pg_ctl` / `psql`, or PostgreSQL 17 is
  supplied externally

**Run Commands** (cite only scripts defined in `package.json`):

```bash
pnpm test                                    # root: vp test run (one project: apps/api)
pnpm check                                   # root: vp check (lint; fmt disabled in root vite.config.ts)
pnpm run verify:phase-01                     # root: bash scripts/verify-phase-01.sh (full local CI-equivalent gate)

pnpm --filter @ecom-v1/api test             # vp test run
pnpm --filter @ecom-v1/api test:watch       # vp test watch
pnpm --filter @ecom-v1/api typecheck        # tsc --noEmit -p tsconfig.json
pnpm --filter @ecom-v1/api verify           # db:generate + typecheck + build + db:test + test
pnpm --filter @ecom-v1/api db:test          # bash scripts/test-migrations.sh (migration apply/reset/re-apply + constraint suite)
pnpm --filter @ecom-v1/api db:deploy        # prisma migrate deploy
pnpm --filter @ecom-v1/api db:generate      # prisma generate
```

Per `apps/api/vitest.config.ts`, a Vite+ caveat exists: the `pnpm test -- <path>`
wrapper does not filter files; `scripts/test-migrations.sh` therefore invokes
`vitest` directly (`./node_modules/.bin/vitest run src/common/database/schema.spec.ts`).

**Current inventory (verified `pnpm test`: 18 test files, 114 tests, all passing):**

Unit (no external I/O; collaborators mocked):
- `apps/api/src/common/auth/auth.module.spec.ts`
- `apps/api/src/common/auth/clerk-auth.guard.spec.ts`
- `apps/api/src/common/auth/clerk-token-verifier.spec.ts` (real `@clerk/backend`, no network — see Mocking)
- `apps/api/src/common/authorization/capability.guard.spec.ts` (guard + pure `hasRequiredCapability`)
- `apps/api/src/common/errors/api-exception.filter.spec.ts`
- `apps/api/src/common/logging/pino.config.spec.ts`
- `apps/api/src/common/validation/validation.pipe.spec.ts`
- `apps/api/src/identity/account-lifecycle.service.spec.ts`
- `apps/api/src/identity/admin-bootstrap.policy.spec.ts` (pure policy)
- `apps/api/src/identity/clerk-account-revocation.service.spec.ts`

Real PostgreSQL (integration + API, disposable migrated database; see below):
- `apps/api/src/common/database/schema.spec.ts` (raw `pg`, migration contract, SQLSTATE assertions; `*.spec.ts` but real DB)
- `apps/api/src/common/database/prisma.service.spec.ts` (`PrismaService` + disposable cluster + env validation)
- `apps/api/src/health/health.spec.ts` (`*.spec.ts` but real DB readiness + failure seam)
- `apps/api/src/identity/identity.service.spec.ts` (`*.spec.ts` but real DB; `IdentityService` + `IdentityRepository`)
- `apps/api/src/identity/identity.e2e-spec.ts`
- `apps/api/src/identity/account-lifecycle.e2e-spec.ts`
- `apps/api/src/test/app.e2e-spec.ts` (baseline Nest harness; `PrismaService` stubbed, no real connection)
- `apps/api/src/test/phase-01-acceptance.e2e-spec.ts` (phase acceptance matrix on one real disposable DB)

**Test-level mapping in practice** (matches `TESTING_CONVENTIONS.md` levels):

| Level | Where it lives | What is real vs mocked |
|---|---|---|
| Unit | `*.spec.ts`, pure functions or services constructed with `new` | Collaborators replaced with `vi.fn` stubs; `as never` / `as unknown as X` casts at the seam |
| Unit + probe Nest app | `*.spec.ts` | Minimal in-file `@Controller` probe; `PrismaService` stubbed `as unknown as PrismaService`; `CLERK_TOKEN_VERIFIER`, `IDENTITY_RESOLVER`, `PROVIDER_REVOCATION`, etc. overridden |
| Integration (real PostgreSQL) | `schema.spec.ts`, `identity.service.spec.ts`, `prisma.service.spec.ts`, `health.spec.ts` | No SQL mocked; disposable `initdb` cluster + committed migration applied with `psql`; `TRUNCATE ... RESTART IDENTITY` between tests |
| API / contract | `*.e2e-spec.ts` | Full `AppModule` (+ `PrivateResourceFixtureModule` in tests), `ApiValidationPipe`, `ApiExceptionFilter`, `ClerkAuthGuard`, `CapabilityGuard`, real `PrismaService` on a real migrated DB; mocked seams only at `CLERK_TOKEN_VERIFIER` and `PROVIDER_REVOCATION` |
| Browser E2E | not present in this repo | — |

## Test File Organization

**Location:** co-located with source.

**Naming:** `<name>.spec.ts` beside the unit under test; `<name>.e2e-spec.ts`
for HTTP/API-level suites; test file names mirror source paths. Per
`apps/api/vitest.config.ts` comment:

```text
apps/api/src/<domain>/<name>.spec.ts        co-located unit tests
apps/api/src/<domain>/<name>.e2e-spec.ts    HTTP / API suites
apps/api/src/test/fixtures/                 shared fixtures
apps/api/src/test/setup.ts                  shared setup
```

**No separate top-level `apps/api/test/` tree** (only `apps/api/src/test/`).

**Shared test harness** (`apps/api/src/test/`):
- `setup.ts` — env isolation (above)
- `fixtures/private-resource.fixture.ts` — TEST-ONLY Nest module
  `PrivateResourceFixtureModule` (`PrivateResourceController` `/private/...`,
  `PrivateResourceService` with owner-scoped `prisma.order.findFirst({ where:
  { id, buyerUserId }, select: ... })`, `OrderIdParam` with `@IsUUID()`,
  `@RequireCapability('ADMIN')` route). Lives under `src/test/`, excluded from
  production build, imported only by role/ownership e2e suites; production
  `AppModule` never imports it.
- `app.e2e-spec.ts`, `phase-01-acceptance.e2e-spec.ts` — harness + acceptance suites

**Production build excludes tests:** `apps/api/tsconfig.build.json` excludes
`**/*.spec.ts`, `**/*.e2e-spec.ts`, `src/test/**`. Typecheck (`tsc --noEmit -p
tsconfig.json`, `apps/api/tsconfig.json` extends root `tsconfig.base.json`)
INCLUDES test files. Root `tsconfig.base.json` has `strict`, `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `noImplicitReturns`, `useUnknownInCatchVariables`,
`noImplicitOverride`, ES2023, CommonJS. Nest test sources still use Nest's
`experimentalDecorators`/`emitDecoratorMetadata`.

**Naming inside tests:** `SCREAMING_SNAKE_CASE` named test fixtures/constants,
`Object.freeze(...)`, `as const` (e.g. `VERIFIED`, `SERVER_USER`, `CUSTOMER`,
`ADMIN`, `PROFILE_USER`, `TOKEN_SUBJECTS`, `LEAK_MARKERS`, `ALLOWLIST`,
`TEST_ENV_DEFAULTS`); factory functions `makeUser`, `repositoryStub`,
`revokerStub`, `prismaStub`, `signedToken`. Test names describe observable
behaviour, e.g. `rejects checkout when stock is insufficient` style (see
`TESTING_CONVENTIONS.md`). **Arrange / act / assert; one behaviour per test.**

## Test Structure

**Suite organization:** `describe` / `it`, explicit `vitest` imports; no globals.

Typical unit shape (`apps/api/src/identity/account-lifecycle.service.spec.ts`):

```typescript
const repo: RepositoryStub = repositoryStub();
const service = serviceWith(repo);                    // new AccountLifecycleService(repo as never, revoker, { tombstoneSecret })
const result = await service.deleteAccount(makeUser()); // act
expect(result).toEqual({ code: 'ACCOUNT_ANONYMIZED', lifecycleStatus: 'ANONYMIZED' });
expect(repo.finalizeAnonymization).toHaveBeenCalledTimes(1);
```

Typical Nest + Supertest shape (`apps/api/src/common/auth/clerk-auth.guard.spec.ts`):

```typescript
const moduleRef = await Test.createTestingModule({
  controllers: [ProbeController],
  providers: [ClerkAuthGuard, Reflector, { provide: CLERK_TOKEN_VERIFIER, useValue: verifier }, { provide: IDENTITY_RESOLVER, useValue: resolver }],
}).compile();
app = moduleRef.createNestApplication();
app.useGlobalGuards(moduleRef.get(ClerkAuthGuard));
await app.init();
await request(app.getHttpServer()).get('/probe/protected').set('Authorization', 'Bearer valid.token').expect(401);
// afterEach: await app.close();
```

**Setup / teardown:** `beforeEach` rebuilds app + mocks fresh (no shared mutable
state); `afterEach` closes `app`, restores env, `vi.restoreAllMocks()`;
real-DB suites use `beforeAll` (provision + migrate + `PrismaService`),
`afterAll` (close + `pg_ctl stop` + `rmSync`), `beforeEach` (`TRUNCATE` +
fresh rows). Note (comment in `identity.e2e-spec.ts` / `account-lifecycle.e2e-spec.ts`):
`beforeAll` runs before the shared setup file's per-test env defaults, so
real-DB suites set `DATABASE_URL`/`DIRECT_URL`/Clerk/TOMBSTONE env explicitly
in `beforeAll`. `SPAWN_ENV` is captured at module load so child-process DB
binaries keep the real `PATH`.

**Patterns in use:** arrange/act/assert; table-driven loops over `readonly`
case arrays (e.g. `for (const [label, token] of cases) ...`, `for (const header
of [...])`); explicit async/await; `rejects.toBeInstanceOf`; `toEqual` /
`toMatchObject` / `not.toHaveProperty` / `not.toContain` / `toBeFrozen`;
`Object.freeze` fixtures; no sleeps.

**No `sleep` in tests.** Real-DB readiness uses bounded condition polls, not
arbitrary delays: `pickFreePort`, then poll `psql ... SELECT 1` (60 tries);
`scripts/test-migrations.sh` / `scripts/verify-phase-01.sh` poll DB readiness
the same bounded way (`sleep 0.5` inside a 60-try readiness loop in shell, not
in tests; `TESTING_CONVENTIONS.md` says no sleep + wait on a condition).

## Mocking

**Framework:** Vitest `vi`; Nest DI + `TestingModule.overrideProvider`. **No `vi.mock`.**

**Patterns actually used:**

- `vi.fn(async () => ...)` inline stubs; typed `let x: { verify: ReturnType<typeof vi.fn> }`
- Hand-rolled stub objects cast at the seam: `repo as never`, `repo as unknown as AccountLifecycleRepository`, `as unknown as PrismaService`, `as ProviderRevocation`, `as never` for Clerk client
- `overrideProvider(TOKEN).useValue(stub)` for Nest providers; `moduleRef.get(TOKEN, { strict: false })`
- Dependency-injection seams owned by the code: `CLERK_TOKEN_VERIFIER`, `IDENTITY_RESOLVER`, `PROVIDER_REVOCATION`; `ExceptionSink` (`{ error(): void }`) for `ApiExceptionFilter`; `ClerkClient` factory injected into `ClerkAccountRevocationService` (`() => ({ users: { deleteUser } as never })`)
- `vi.spyOn(console, 'log'|'info'|'error'|'warn').mockImplementation(() => undefined)` + `vi.restoreAllMocks()`
- `mockRejectedValueOnce`, `mockResolvedValueOnce`, `mock.calls`, `mockReset`-style per-test re-stubbing on the same `vi.fn`
- `PrismaService` stubs `{ onModuleInit, onModuleDestroy, $queryRaw }` `as unknown as PrismaService` for app-init tests; real-DB suites pass a proxy over a real `PrismaService` with no-op lifecycle hooks and bound `$queryRaw` / model delegates so `app.close()` cannot end the shared pool
- `Prisma.PrismaClientKnownRequestError` constructed directly to simulate `P2002` (clientVersion matching installed `@prisma/client` `7.10.1`)

**What IS mocked (unit/API level):** Clerk token verification (`CLERK_TOKEN_VERIFIER`),
identity resolution (`IDENTITY_RESOLVER`), Clerk provider revocation
(`PROVIDER_REVOCATION`), `PrismaService` (app-init probes only), console output,
logger `error` sink.

**What is NOT mocked:** SQL / repository logic in integration tests (real
PostgreSQL), `IdentityService`, `AccountLifecycleService`, guards, validation
pipe, exception filter, `ClerkTokenVerifierService` in
`clerk-token-verifier.spec.ts`. `apps/api/src/common/auth/clerk-token-verifier.spec.ts`
exercises the REAL `@clerk/backend` networkless verifier — no online
session-calling shortcut: a throwaway RSA key pair generated with
`node:crypto` `generateKeyPairSync` signs JWTs locally, PEM public key supplied
as `CLERK_JWT_KEY`; asserts sanitized 401 on empty/malformed/expired/
wrong-signature/wrong-azp/wrong-issuer/wrong-audience/missing-subject tokens,
403 profile-incomplete on missing/blank/non-string `displayName`, `emailVerified`
passthrough, `Object.isFrozen`, and that nothing is logged or echoed.

**Security-negative testing pattern:** leak markers (`LEAK_MARKERS`:
`hunter2`, `sk_test_secret`, `SELECT * FROM users`, `at ErrorsController.`,
`postgres://`, plus `sub_SHOULD_NOT_BE_RETURNED`, `clerkUserId`, `clerkSubject`,
`clerk_subject`, `tombstone`, `lifecycleStatus`, `provider`, ...) asserted
absent from responses, OpenAPI output, and logs; `controllerCalls` counter
asserts rejected input never reaches the controller; client-supplied
`userId`/`capabilities`/`role`/`capability` fields asserted ignored; tombstone
digest asserted to never contain raw Clerk subject.

## Fixtures and Factories

**Test data:** per-test creation; no shared mutable fixture; no dependence on
execution order; unique per test (see `TESTING_CONVENTIONS.md`).

**Patterns:** `Object.freeze` + `as const` constants; small factory functions
(`makeUser(overrides)`, `repositoryStub(...)`, `revokerStub(...)`, `prismaStub()`,
`signedToken(claims, overrides)`, `pickFreePort`, `run`, `provisionLocalCluster`,
`withClient`, `expectPgError`); `SCREAMING_SNAKE_CASE` named test values
(e.g. `SECRET`, `TOMBSTONE_SECRET`, `TOKEN_SUBJECTS`, `VALID_ENV`,
`SPAWN_ENV`, `MAX_REVOCATION_ATTEMPTS`); `__dirname`-relative migration path
`apps/api/prisma/migrations/0001_identity_foundation/migration.sql`.

**Real-database fixtures:** `TRUNCATE TABLE lifecycle_events, orders, stores,
user_capabilities, identity_tombstones, gallery_assets, users RESTART IDENTITY`
between tests; explicit `prisma.user.create` / `prisma.store.create` /
`prisma.order.create` per test; raw `pg` inserts in `schema.spec.ts`. Seed/demo
data is a separate artefact; tests do not depend on it (`apps/api` has no
committed seed test data; `schema.spec.ts` asserts the migration itself creates
≥200 curated `gallery_assets` rows).

**Disposable cluster (pattern duplicated per real-DB spec):** `mkdtempSync`
root → `initdb -D data --no-locale --encoding=UTF8 --auth=trust -U postgres` →
`pg_ctl -D data -o "-p <freeport> -k <root> -c listen_addresses=127.0.0.1" -l
postgres.log -w start` → `psql ... CREATE DATABASE <name>;` → apply committed
migration `psql -v ON_ERROR_STOP=1 -f migration.sql` → on stop
`pg_ctl -m fast -w stop` + `rmSync(root, recursive, force)`. Free port picked
via `node:net` `createServer().listen(0, '127.0.0.1')`. Per-suite DB names
(`ecom_schema_test`, `ecom_authz_test`, `ecom_lifecycle_test`, `ecom_health_test`,
`ecom_prisma...`, ...). `TEST_DATABASE_URL` env var overrides to use an
already-migrated external DB (`apps/api/src/test/setup.ts` does NOT set it).

**Location:** fixtures in `apps/api/src/test/fixtures/`; shared setup
`apps/api/src/test/setup.ts`. No global seed.

## Coverage

**Requirements:** none enforced. No coverage thresholds; no `@vitest/coverage-*`
provider installed; no `coverage` script; nothing generated. Rationale in
hand-crafted `TESTING_CONVENTIONS.md`: "Coverage percentage is not a target.
Untested invariants are the problem."

**Definition of done** (from `TESTING_CONVENTIONS.md`, referenced not copied):
new behaviour tested at the appropriate level; existing tests pass; migration
apply/revert exercised; build + typecheck pass; no skipped/`.only`; verification
evidence recorded. Concrete gates in this repo: `pnpm --filter @ecom-v1/api
verify`, `pnpm run verify:phase-01`, `.github/workflows/ci.yml`, and phase
artefacts under `docs/verification/` (`docs/verification/phase-01-verification.md`).

## Test Types

**Unit Tests:**
- Pure functions: `isAdminOnFirstCreate` / `normalizeEmail`
  (`apps/api/src/identity/admin-bootstrap.policy.spec.ts`), `hasRequiredCapability`
  (`apps/api/src/common/authorization/capability.guard.spec.ts`), `subjectDigestFor`,
  env validation `validateEnv`, `buildCorsOptions`, `buildOpenApiDocument`
- Services with mocked collaborators: `AccountLifecycleService`,
  `ClerkAccountRevocationService`, guard/filter/pipe unit probes
- Structure/migration text checks + doc-content checks (`schema.spec.ts`
  `information_schema` assertions; `identity.e2e-spec.ts` "Clerk session
  configuration documentation" reads `docs/identity/clerk-integration.md` and
  asserts required headings/claim names)

**Integration Tests (real PostgreSQL):**
- `apps/api/src/common/database/schema.spec.ts` — committed migration contract:
  unique `clerk_subject` (SQLSTATE 23505), capability uniqueness, `ON DELETE
  RESTRICT` blocking deletes of referenced users/stores (accepts SQLSTATE
  23001 on PostgreSQL 18+ / 23503 on PostgreSQL 17), no raw Clerk identifiers
  in tombstones, append-only `lifecycle_events` (P0001), 8-table count, ≥200
  gallery assets, `TRUNCATE` isolation; standalone-provisioning or
  `TEST_DATABASE_URL`
- `apps/api/src/identity/identity.service.spec.ts` — real `PrismaService` +
  real migration; no mocked repository/SQL
- `apps/api/src/common/database/prisma.service.spec.ts` — pool config, real DB
- `apps/api/src/health/health.spec.ts` — readiness against real DB + controlled
  `PrismaService` failure seam; no sleep-based timeout
- API-level real-DB suites below

**API / contract tests (`*.e2e-spec.ts`, Supertest + real app):**
- `apps/api/src/identity/identity.e2e-spec.ts` — `GET /users/me` shape,
  non-disclosure of Clerk/internal fields, OpenAPI baseline
  (`BEARER_SECURITY_SCHEME`, version, no secrets), 401 unauthenticated;
  **real-PostgreSQL role/ownership denials** with `PrivateResourceFixtureModule`:
  401 no/invalid token, 400 malformed UUID, 403 customer→admin, 403
  admin-field injection, 200 own order, non-disclosing 404 (no row data,
  no id echo)
- `apps/api/src/identity/account-lifecycle.e2e-spec.ts` — `DELETE /users/me`
  lifecycle on real PostgreSQL; `PROVIDER_REVOCATION` stub; provider
  failure/success; retained records; real `IdentityService` resolver retained
- `apps/api/src/test/phase-01-acceptance.e2e-spec.ts` — Phase-1 acceptance
  matrix composing focused outcomes on ONE disposable DB; deterministic
  signed-claim verifier seam; provider revocation stubbed; REAL
  `IdentityService`, guards, `ApiValidationPipe`, `ApiExceptionFilter`,
  `AccountLifecycleService`
- `apps/api/src/test/app.e2e-spec.ts` — baseline harness: app init/close, no
  open handles, `PrismaService` stubbed; no production endpoint added

**Migration tests:** `apps/api/scripts/test-migrations.sh` (`db:test`).
Provisions empty PostgreSQL 17 (`postgres:17-alpine` Docker when daemon
reachable; `initdb`/`pg_ctl` + `psql CREATE DATABASE` fallback), `prisma
migrate deploy` against `DIRECT_URL`, asserts 8 tables, **apply → drop schema
→ re-apply** (revert applicability; Prisma generates no down migration; no
`migrate down` used), then runs `vitest run src/common/database/schema.spec.ts`
with `TEST_DATABASE_URL`, tears everything down (`trap cleanup EXIT`, unique
port, unique DB/container names). Requires PostgreSQL client binaries on PATH
(`initdb`, `pg_ctl`, `psql`); CI exposes versioned `/usr/lib/postgresql/*/bin`.
Committed migration: `apps/api/prisma/migrations/0001_identity_foundation/migration.sql`.
`scripts/verify-phase-01.sh` additionally runs `db:deploy` on a fresh
disposable DB then the full `pnpm --filter @ecom-v1/api verify` (which runs
`db:test`). Verified locally: `pnpm --filter @ecom-v1/api db:test` →
"Migration verification PASSED" (6/6 constraint tests); `pnpm test` → 18
files / 114 tests passed. `TESTING_CONVENTIONS.md` migration rules are
referenced, not restated.

**E2E (browser):** not present. `TESTING_CONVENTIONS.md` names Playwright +
the full user journeys as the eventual target; nothing exists in this Phase-1
repo. No `playwright.config.*`, no `*.e2e-spec.ts` browser suites (`*.e2e-spec.ts`
here means NestJS HTTP-level, not browser).

## Common Patterns

**Async testing:** `async`/`await`, `await expect(...).rejects.toBeInstanceOf(...)`,
`await expect(verifier.verify(token), label).rejects...`, Supertest `.expect(status)`
promises, `Promise<void>` hooks. No fake timers.

**Error testing:** rejected promises asserted with `rejects.toBeInstanceOf`;
Nest `BadRequestException` / `UnauthorizedException` / `ForbiddenException` /
`NotFoundException` / `ConflictException`; HTTP status assertions; consistent
sanitized error envelope; `expectPgError(work, SQLSTATE)` for PostgreSQL error
codes; `Prisma.PrismaClientKnownRequestError` P2002; sanitized-401/no-log
checks; `@ts-expect-error` not used in tests; no try/catch swallowing.

**Environment handling in tests:** shared `setup.ts` snapshots + restores env
per test; placeholder-only secrets; `TZ=UTC`; `process.env` mutation only
with restoration; `SPAWN_ENV` captured at module load for child processes.

**CI:** `.github/workflows/ci.yml` "Phase 1 CI" — every push/PR runs the same
gate as `pnpm run verify:phase-01`; `permissions: contents: read`; Node from
`.nvmrc` (Node `24.22.2`; engines `node 24.22.2`, pnpm `11.5.2`); pinned
action refs; PostgreSQL 17 service (`postgres:17-alpine`, isolated non-secret
CI credentials, `pg_isready` health); `pnpm install --frozen-lockfile`; PG
binaries exposed; then `pnpm run verify:phase-01` + `docker compose config
--quiet` + `docker compose build api`. Non-secret placeholder env only.
`scripts/verify-phase-01.sh` locally reproduces CI: `pnpm run check` →
disposable Postgres + `db:deploy` → `pnpm --filter @ecom-v1/api verify` →
Compose checks; honest Docker-daemon reporting, no claimed runtime pass.

## References

- **`TESTING_CONVENTIONS.md` (repo root)** — prescriptive testing rules;
  reference, do not copy. (`CODING_CONVENTIONS.md`, `.planning/codebase/CONVENTIONS.md`)
- `apps/api/vitest.config.ts`, `vite.config.ts`, `apps/api/tsconfig.build.json`, `apps/api/tsconfig.json`, `tsconfig.base.json`
- `apps/api/src/test/setup.ts`, `apps/api/src/test/fixtures/private-resource.fixture.ts`
- `apps/api/scripts/test-migrations.sh`, `apps/api/scripts/emit-openapi.cjs`, `scripts/verify-phase-01.sh`, `.github/workflows/ci.yml`
- `apps/api/package.json`, `package.json`, `pnpm-workspace.yaml`
- `docs/verification/phase-01-verification.md`
- Prisma schema/migrations: `apps/api/prisma/` (`migrations/0001_identity_foundation/migration.sql`), `apps/api/prisma7.config.ts`

---

*Testing analysis: 2026-12-04*
