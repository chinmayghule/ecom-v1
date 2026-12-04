# Codebase Structure

**Analysis Date:** 2026-12-04

## Directory Layout

```
ecom-v1/                                  # repo root — pnpm monorepo "ecom-v1"
├── apps/
│   └── api/                              # ONLY implemented workspace package: @ecom-v1/api (NestJS 12)
│       ├── src/
│       │   ├── main.ts                   # bootstrap(): CORS, pipe, filter, guards, OpenAPI, shutdown, listen :3000
│       │   ├── app.module.ts             # root @Module: LoggingModule, HealthModule, IdentityModule, AuthModule + IdentityController
│       │   ├── openapi.ts                # single OpenAPI assembler + deterministic serializer
│       │   ├── common/                   # cross-cutting, no domain logic
│       │   │   ├── auth/                 # AuthModule, ClerkAuthGuard, ClerkTokenVerifierService, auth.types, @CurrentUser, @IsPublic, CORS
│       │   │   ├── authorization/        # CapabilityGuard, @RequireCapability, hasRequiredCapability
│       │   │   ├── config/               # env.validation.ts: validateEnv, AppConfig, REQUIRED_ENV_KEYS, ConfigurationError
│       │   │   ├── database/             # PrismaModule, PrismaService (+ schema.spec real-PG tests)
│       │   │   ├── errors/               # ApiExceptionFilter, api-error.ts (codes/messages/envelope)
│       │   │   ├── logging/              # LoggingModule (global), pino.config
│       │   │   └── validation/           # ApiValidationPipe
│       │   ├── health/                   # HealthModule, HealthController, HealthService (+health.spec)
│       │   ├── identity/                 # IdentityModule domain
│       │   │   ├── dto/                  # AccountDeletionRequestDto, AccountDeletionResultDto, UserProfileDto
│       │   │   ├── identity.controller.ts#   @Controller('users') GET me / DELETE me
│       │   │   ├── identity.service.ts   #   IdentityResolver impl
│       │   │   ├── identity.repository.ts#   focused Prisma access + subjectDigestFor
│       │   │   ├── identity.types.ts     #   UserProfile, Resolve/Resolved...
│       │   │   ├── identity.module.ts    #   providers/exports + token bindings
│       │   │   ├── admin-bootstrap.policy.ts
│       │   │   ├── account-lifecycle.service.ts
│       │   │   ├── account-lifecycle.repository.ts
│       │   │   ├── account-lifecycle.types.ts
│       │   │   ├── clerk-account-revocation.service.ts
│       │   │   └── *.spec.ts / *.e2e-spec.ts  # co-located tests
│       │   └── test/                     # test-only harness (EXCLUDED from production build)
│       │       ├── setup.ts             #   deterministic non-secret env + restore
│       │       ├── app.e2e-spec.ts
│       │       ├── phase-01-acceptance.e2e-spec.ts  # real disposable PostgreSQL matrix
│       │       └── fixtures/
│       │           └── private-resource.fixture.ts  #   PrivateResourceFixtureModule (ownership + ADMIN proof)
│       ├── prisma/
│       │   ├── schema.prisma             # Prisma 7 schema; snake_case; UUID; enums; 7 tables (+_prisma_migrations)
│       │   └── migrations/
│       │       └── 0001_identity_foundation/migration.sql  # single immutable SQL; append-only trigger
│       ├── prisma7.config.ts             # Prisma 7 CLI config; DIRECT_URL only when set
│       ├── scripts/
│       │   ├── emit-openapi.cjs          # openapi:emit → .generated/openapi.baseline.json (gitignored)
│       │   └── test-migrations.sh        # db:test disposable PG apply→reset→reapply + schema.spec
│       ├── .env.example                  # local-only template (never a filled .env)
│       ├── .generated/                   # generated Prisma client + OpenAPI baseline (gitignored)
│       ├── dist/                         # `nest build` output (gitignored)
│       ├── node_modules/                 # workspace-local links (gitignored)
│       ├── Dockerfile                    # multi-stage node:24.22.2-alpine, pnpm 11.5.2, db:deploy + start:prod
│       ├── .dockerignore
│       ├── nest-cli.json                 # sourceRoot src; outDir dist; tsconfig.build.json; deleteOutDir
│       ├── package.json                  # @ecom-v1/api scripts + pinned deps
│       ├── tsconfig.json / tsconfig.build.json   # strict; build excludes tests + src/test
│       └── vitest.config.ts              # node; isolated; setup.ts; *.spec.ts + *.e2e-spec.ts
├── apps/web/                             # NOT PRESENT — planned Next.js 16 (Phase 5); backend-first
├── packages/                             # NOT PRESENT — no shared packages until two real consumers
├── docs/
│   ├── architecture/phase-01-journeys.md
│   ├── identity/account-deletion.md
│   ├── identity/clerk-integration.md
│   ├── operations/local-development.md
│   └── verification/phase-01-verification.md
├── .planning/                            # GSD tracked planning (NOT source)
│   ├── codebase/                         # this analysis; CONVENTIONS.md, ARCHITECTURE.md, STRUCTURE.md...
│   ├── phases/, research/, PROJECT.md, REQUIREMENTS.md, ROADMAP.md, STATE.md, GSD-CONTEXT.md, config.json
├── scripts/verify-phase-01.sh            # pnpm run verify:phase-01 — local CI equivalent
├── .github/workflows/ci.yml
├── .opencode/                            # OpenCode config; plugins/graphify.js; no project skills dir
├── graphify-out/                         # generated graph artifacts (gitignored)
├── node_modules/                         # root workspace (gitignored)
├── compose.yaml                          # postgres:17-alpine + api; healthchecks; env
├── package.json                          # root scripts: check/test/build:api/verify:phase-01
├── pnpm-workspace.yaml                   # packages: apps/api; ignoreScripts; allowBuilds
├── pnpm-lock.yaml
├── tsconfig.base.json                    # strict TS shared
├── vite.config.ts                        # Vite+ root; single test project apps/api/vitest.config.ts
├── .nvmrc                                # 24.22.2
├── .gitignore / .dockerignore
├── master-document.md                    # product context
├── CODING_CONVENTIONS.md / TESTING_CONVENTIONS.md / GIT_*.md / GSD_WORKFLOW.md / AGENTS.md / DEPENDENCIES.md
├── GRAPHIFY.md
├── LICENSE / README.md
└── opencode.json
```

## Directory Purposes

**`apps/api`** (`@ecom-v1/api`):
- Purpose: the NestJS 12 modular-monolith API; Phase 1 only.
- Contains: `src/`, `prisma/`, `scripts/`, build/test configs, `Dockerfile`, `.env.example`.
- Key files: `src/main.ts`, `src/app.module.ts`, `src/openapi.ts`, `package.json`, `nest-cli.json`, `prisma/schema.prisma`, `prisma7.config.ts`, `vitest.config.ts`, `tsconfig.build.json`.

**`apps/api/src`**:
- `main.ts` — bootstrap/entry.
- `app.module.ts` — root composition.
- `openapi.ts` — contract.
- `common/` — cross-cutting infrastructure (no domain logic).
- `identity/`, `health/` — domain modules (`*.module.ts`, `*.controller.ts`, `*.service.ts`, `*.repository.ts`, `*.types.ts`, `*.dto.ts`, `*.policy.ts`, `dto/`).
- `test/` — test harness + fixtures; excluded from production build; never imported by production `AppModule`.

**`apps/api/src/common/*`**:
- `auth/` — `auth.module.ts`, `clerk-auth.guard.ts`, `clerk-token-verifier.ts`, `auth.types.ts`, `current-user.decorator.ts`, `is-public.decorator.ts`, `auth.module.spec.ts`, `clerk-auth.guard.spec.ts`, `clerk-token-verifier.spec.ts`.
- `authorization/` — `capability.guard.ts`, `require-capability.decorator.ts`, `capability.guard.spec.ts`.
- `config/` — `env.validation.ts`.
- `database/` — `prisma.module.ts`, `prisma.service.ts`, `prisma.service.spec.ts`, `schema.spec.ts`.
- `errors/` — `api-error.ts`, `api-exception.filter.ts`, `api-exception.filter.spec.ts`.
- `logging/` — `logging.module.ts`, `pino.config.ts`, `pino.config.spec.ts`.
- `validation/` — `validation.pipe.ts`, `validation.pipe.spec.ts`.

**`apps/api/src/identity`**:
- `identity.controller.ts`, `identity.service.ts`, `identity.repository.ts`, `identity.types.ts`, `identity.module.ts`, `identity.service.spec.ts`, `identity.e2e-spec.ts`.
- `admin-bootstrap.policy.ts` + `.spec`.
- `account-lifecycle.service.ts` + `.spec`, `account-lifecycle.repository.ts`, `account-lifecycle.types.ts`, `account-lifecycle.e2e-spec.ts`.
- `clerk-account-revocation.service.ts` + `.spec`.
- `dto/account-deletion.dto.ts`, `dto/user-profile.dto.ts`.
- Naming note: `identity.e2e-spec.ts`, `identity.service.spec.ts`, `account-lifecycle.service.spec.ts`, etc. mirror source paths.

**`apps/api/src/health`**: `health.module.ts`, `health.controller.ts`, `health.service.ts`, `health.spec.ts`.

**`apps/api/prisma`**: `schema.prisma`, `migrations/0001_identity_foundation/migration.sql`. Nothing generated is committed here; client emitted to `.generated`/`node_modules`. `prisma generate` explicit (`db:generate`) because `ignoreScripts: true`.

**`apps/api/scripts`**: `emit-openapi.cjs`, `test-migrations.sh`.

**`scripts/`** (repo root): `verify-phase-01.sh`.

**`docs/`**: human-facing architecture/identity/ops/verification (not codegen targets).

**`.planning/`**: GSD artifacts tracked in git; `codebase/` output of this mapping; read `.planning/PROJECT.md`, `.planning/research/STACK.md`, `CODING_CONVENTIONS.md` per `GSD-CONTEXT.md`.

**Special / generated / ignored:**
- `node_modules/`, `dist/`, `apps/api/.generated/`, `graphify-out/`, `coverage/`, `*.tsbuildinfo`, `.vite-hooks/`, `.env`, `.env.*` (except `.env.example`) — ignored; never read secrets.
- `apps/api/src/test/**` — test-only, excluded from `tsconfig.build.json` (`**/*.spec.ts`, `**/*.e2e-spec.ts`, `src/test/**`) but included in `tsconfig.json` typecheck and Vitest.
- `.opencode/skills/<id>/SKILL.md` — none currently; no `.claude/skills` or `.agents/skills`.
- `.github/workflows/ci.yml`, `.opencode/plugins/graphify.js`, `GRAPHIFY.md`, `LICENSE`.

## Key File Locations

**Entry Points:**
- `apps/api/src/main.ts` — HTTP bootstrap; port 3000; `start:prod` = `node dist/main.js`.
- `apps/api/dist/main.js` — built output (not source).
- `apps/api/Dockerfile` `CMD sh -c "pnpm --filter @ecom-v1/api db:deploy && pnpm --filter @ecom-v1/api start:prod"`.
- `apps/api/scripts/emit-openapi.cjs` — offline OpenAPI emission.
- `scripts/verify-phase-01.sh` — full local verification.

**Configuration:**
- `package.json` (root + `apps/api`), `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.nvmrc`, `tsconfig.base.json`, `apps/api/tsconfig.json`, `apps/api/tsconfig.build.json`, `apps/api/nest-cli.json`, `apps/api/vitest.config.ts`, `vite.config.ts`, `apps/api/prisma7.config.ts`, `apps/api/.env.example`, `compose.yaml`, `apps/api/Dockerfile`, `.dockerignore`, `apps/api/.dockerignore`, `.gitignore`, `opencode.json`, `AGENTS.md`, `.opencode/`.

**Core Logic (auth / identity):**
- `apps/api/src/common/auth/auth.types.ts`, `clerk-auth.guard.ts`, `clerk-token-verifier.ts`, `is-public.decorator.ts`, `current-user.decorator.ts`, `auth.module.ts`.
- `apps/api/src/common/authorization/capability.guard.ts`, `require-capability.decorator.ts`.
- `apps/api/src/identity/identity.service.ts`, `identity.repository.ts`, `identity.module.ts`, `identity.controller.ts`, `identity.types.ts`, `admin-bootstrap.policy.ts`.
- `apps/api/src/identity/account-lifecycle.service.ts`, `account-lifecycle.repository.ts`, `account-lifecycle.types.ts`, `clerk-account-revocation.service.ts`.
- `apps/api/src/common/config/env.validation.ts`, `apps/api/src/common/errors/*`, `apps/api/src/common/validation/validation.pipe.ts`, `apps/api/src/common/logging/*`.
- `apps/api/src/openapi.ts`.

**Persistence:**
- `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/0001_identity_foundation/migration.sql`, `apps/api/prisma7.config.ts`, `apps/api/src/common/database/prisma.service.ts`, `prisma.module.ts`.

**Cross-cutting contracts:**
- `apps/api/src/common/errors/api-error.ts`, `api-exception.filter.ts`.
- `apps/api/src/identity/dto/*`, `apps/api/src/identity/identity.types.ts`, `account-lifecycle.types.ts`, `apps/api/src/common/auth/auth.types.ts`.

**Health:**
- `apps/api/src/health/health.controller.ts`, `health.service.ts`, `health.module.ts`.

**Testing:**
- Co-located `apps/api/src/**/*.spec.ts` (unit), `apps/api/src/**/*.e2e-spec.ts` (HTTP; real-PG variants).
- `apps/api/src/test/setup.ts`, `apps/api/src/test/app.e2e-spec.ts`, `apps/api/src/test/phase-01-acceptance.e2e-spec.ts`, `apps/api/src/test/fixtures/private-resource.fixture.ts`.
- `apps/api/src/common/database/schema.spec.ts` (real PostgreSQL migration contracts).
- `apps/api/vitest.config.ts`, `apps/api/scripts/test-migrations.sh`, `TESTING_CONVENTIONS.md`, root `vite.config.ts`, `scripts/verify-phase-01.sh`, `.github/workflows/ci.yml`.

**Docs (not codegen):**
- `CODING_CONVENTIONS.md`, `TESTING_CONVENTIONS.md`, `master-document.md`, `.planning/*`, `docs/architecture/phase-01-journeys.md`, `docs/identity/account-deletion.md`, `docs/identity/clerk-integration.md`, `docs/operations/local-development.md`, `docs/verification/phase-01-verification.md`, `DEPENDENCIES.md`, `GSD_WORKFLOW.md`, `GIT_WORKFLOW.md`, `GIT_CONVENTIONS.md`.

## Naming Conventions

**Files (NestJS framework conventions over personal preference):**
- All source files `kebab-case`; **one public export per file where practical; file name matches its main export** (`identity.service.ts` → `IdentityService`, `clerk-auth.guard.ts` → `ClerkAuthGuard`, `env.validation.ts` → `validateEnv`, `admin-bootstrap.policy.ts` → `isAdminOnFirstCreate`).
- Suffixes: `*.module.ts`, `*.controller.ts`, `*.service.ts`, `*.repository.ts`, `*.dto.ts`, `*.types.ts`, `*.policy.ts`, `*.guard.ts`, `*.decorator.ts`, `*.pipe.ts`, `*.filter.ts`, `*.fixture.ts`, `*.config.ts`, `*.cjs`.
- NestJS domain modules grouped in a directory named for the domain; DTOs in `dto/`.
- Tests co-located, mirror source path: unit `<name>.spec.ts`, HTTP `<name>.e2e-spec.ts`; test-only under `src/test/` + `src/test/fixtures/`.
- Migration directory named for the change: `NNNN_<change_name>`; `migration.sql`; no down migrations; immutable once applied.

**Directories:** `kebab-case`; `common/`, `<domain>/`, `dto/`, `test/`, `fixtures/`, `prisma/`, `migrations/`, `scripts/`, `docs/`, `apps/`, `packages/`, `.github/`, `.planning/`, `.opencode/`. `apps/api/src/test` (test harness); root `scripts/` vs `apps/api/scripts/`. No `utils` package/directory.

**Values / functions:** `camelCase` (`resolveVerifiedIdentity`, `hasRequiredCapability`, `subjectDigestFor`, `isAdminOnFirstCreate`, `classifyProviderError`, `requestIdFrom`, `validateEnv`, `buildOpenApiDocument`, `buildCorsOptions`, `parseWebOrigins`, `isValidWebOrigin`). Avoid `processData`, `handleThing`, `utils`, `helper`. Domain intent names (`placeOrder`, `applyInventoryAdjustment` style target).

**Types / classes / interfaces:** `PascalCase` (`IdentityService`, `AuthenticatedUser`, `AccountLifecycleRepository`, `AppConfig`, `ApiErrorBody`, `PrivateResourceFixtureModule`, `UserLifecycleStatus`...). Contracts in `*.types.ts`.

**Constants:** `SCREAMING_SNAKE_CASE` for genuine constants and named test fixtures (`REQUIRED_ENV_KEYS`, `API_ERROR_CODES`, `API_ERROR_MESSAGES`, `LOG_REDACT_PATHS`, `IS_PUBLIC_KEY`, `REQUIRE_CAPABILITY_KEY`, `IS_*`, `*_KEY`, `CLERK_TOKEN_VERIFIER`, `IDENTITY_RESOLVER`, `PROVIDER_REVOCATION`, `READINESS_TIMEOUT_TOKEN`, `MAX_REVOCATION_ATTEMPTS`, `MIN_TOMBSTONE_SECRET_LENGTH`, `IN_FLIGHT_ORDER_STATUSES`, `DATABASE_POOL_MAX`, `READINESS_TIMEOUT_MS`, `BEARER_SECURITY_SCHEME`, `OPENAPI_*`, `TEST_ENV_DEFAULTS`, `PROFILE_USER`, `VERIFIED`, `TOMBSTONE_SECRET`, `AUTHENTICATION_FAILED`, `PROFILE_INCOMPLETE`, ...). `as const` + `satisfies` + `readonly`. Named values instead of bare numbers; `0`/`1` idioms exempt. No unnamed magic numbers in tests.

**Database (PostgreSQL `snake_case`):**
- tables plural `snake_case` (`users`, `user_capabilities`, `stores`, `orders`, `identity_tombstones`, `lifecycle_events`, `gallery_assets`, `_prisma_migrations`); columns `snake_case` (`clerk_subject`, `lifecycle_status`, `owner_user_id`, `buyer_user_id`, `subject_digest`, `provider_revocation_outcome`, ...); Prisma model fields `camelCase` + `@map`; `@@map`; `@@unique([userId, capability])`; indexes `stores_owner_user_id_idx`, `orders_buyer_user_id_idx`, `lifecycle_events_user_id_idx`, `identity_tombstones_subject_digest_key`; enums `PascalCase` type + `SCREAMING_SNAKE_CASE` values (`UserLifecycleStatus`, `StoreLifecycleStatus`, `OrderStatus`, `Capability`, `TombstoneRevocationOutcome`, `LifecycleEventType`).

**HTTP / API:** plural-noun resource paths, no verbs (`/users/me`, `/health/live`, `/health/ready`, `/api/docs`, `/private/orders/:id`, `/private/admin/action` test fixture); HTTP verbs semantic; stable non-PII codes; `BEARER_SECURITY_SCHEME`. OpenAPI `@ApiTags` `identity` / `health`. Route params validated (`OrderIdParam` `@IsUUID`).

**Env vars:** `SCREAMING_SNAKE_CASE`; `DATABASE_URL`, `DIRECT_URL`, `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`, `CLERK_WEB_ORIGIN`, `CLERK_ISSUER`, `CLERK_AUDIENCE`, `ADMIN_EMAILS`, `TOMBSTONE_SECRET`, `LOG_LEVEL`, `NODE_ENV`, `TZ`, `TEST_DATABASE_URL`, `TEST_*`, `POSTGRES_*`, `PNPM_HOME`, `CI`, `TMPDIR`, `DOCKER_*`...

**Git conventions:** see `GIT_CONVENTIONS.md` / `GIT_WORKFLOW.md` (conventional commits; this mapping task does not commit).

## Where to Add New Code

**New domain feature / business module (Phase 2+ pattern to follow; no `utils`):**
- Create `apps/api/src/<domain>/` (e.g. `catalogue/`, `orders/`, `stores/`, `gallery/`, `cart/`, `checkout/`, `admin/`; `apps/web` when Phase 5 scaffolds it is separate).
- `@Module` `<domain>.module.ts`; **thin** `<name>.controller.ts`; business rules `<name>.service.ts`; persistence `<name>.repository.ts` (focused, explicit `select`, ownership in DB predicate, transactions; **no generic base repo**); contracts `<name>.types.ts`; DTOs `dto/*.dto.ts` (class-validator + `@nestjs/swagger`); pure policy `<name>.policy.ts` if needed.
- `imports: [PrismaModule]`, `providers`, `exports`; register module in `apps/api/src/app.module.ts`.
- Register in **`apps/api/src/main.ts` nothing extra needed** — global guards/pipe/filter already apply; **do not** make route public unless `@IsPublic()`; require privileges with `@RequireCapability('ADMIN'|'MERCHANT')`; identity via `@CurrentUser()` only; `@ApiBearerAuth(BEARER_SECURITY_SCHEME)`.
- **Cross-module** dependencies via exported **service interface + Symbol token**, not another module's repository; only `AuthModule` consumes `IDENTITY_RESOLVER`.
- Reuse `common/errors` codes / throw Nest HTTP exceptions; `SCREAMING_SNAKE_CASE` constants; strict TS; `readonly`.
- **Ownership** enforced server-side in the query (owner/buyer id + current local user id in one predicate; 404 non-disclosing; `MERCHANT` later derived from owned active store).
- **OpenAPI** decorators; document in `docs/`; **single** `apps/api/src/openapi.ts` assembler; no second document.
- **Tests:** co-located `<name>.spec.ts` (unit, mocked) + `<name>.e2e-spec.ts` (Supertest; real disposable PG for SQL/transaction/constraint/authz); shared helpers in `apps/api/src/test/`; no sleeps; deterministic.
- **New shared package** only if **two real consumers** + stable boundary; `packages/<domain>`, not `utils`; none today.

**New API route on an existing module:** controller method + DTO + service method + repository method + OpenAPI decorators + tests; keep controller thin.

**New database table / schema change:** edit `apps/api/prisma/schema.prisma`; **new** forward-only migration `apps/api/prisma/migrations/NNNN_<change_name>/migration.sql` (never edit applied `0001_identity_foundation`); invariants in DB; `prisma generate`; extend `schema.spec.ts`; run `db:test` / `pnpm run verify:phase-01`. Lifecycle/status enums: extend Prisma enum + migration, re-export type; no invented states.

**New capability / role:** add to `ApplicationCapability` in `auth.types.ts` + Prisma `Capability` enum + migration; `@RequireCapability`; local grant path (`IdentityService.grantCapability` / `AccountLifecycleRepository`); never client-supplied. `CUSTOMER` baseline not a `RequiredCapability`.

**New external integration (auth/payments/etc.):** keep behind a **port** (interface + Symbol token) like `ClerkTokenVerifier`, `IdentityResolver`, `ProviderRevocation`, `ClerkClientFactory`; concrete impl in module; never leak provider errors/secrets; bounded retry; fail closed; no new dependency for a few lines. Clerk remains only auth.

**Cross-cutting concern:** `apps/api/src/common/<concern>/`; global registration in `main.ts` once; no per-route duplication; preserve sanitized envelope + Pino policy + fail-closed.

**New test-only fixture:** `apps/api/src/test/fixtures/<name>.fixture.ts`; never import in production `AppModule`; excluded from prod build.

**Utilities:** domain-specific, named helpers in the owning module/file; **no `utils`**, no `Base*`.

**Configuration:** add key to `REQUIRED_ENV_KEYS` + `RuntimeEnv` + `AppConfig` + `.env.example` + `compose.yaml` + `apps/api/Dockerfile`/verify scripts + `apps/api/src/test/setup.ts` + `scripts/emit-openapi.cjs` placeholders; `validateEnv`; names-only errors; no secrets committed. `TOMBSTONE_SECRET` immutable once tombstones exist.

**Docs:** `docs/<area>/...`, `CODING_CONVENTIONS.md` references, `.planning/` GSD artifacts; update affected docs when contracts change; do not invent lifecycle states/retention per `.planning/PROJECT.md` owner resolutions.

**Verification:** run `pnpm run verify:phase-01` (or `pnpm --filter @ecom-v1/api verify`); `pnpm run check`; `pnpm test`; `pnpm --filter @ecom-v1/api db:test`; `pnpm --filter @ecom-v1/api openapi:emit`; `docker compose config`. Typecheck strict; no `.only`; no silent skips. Record evidence in `docs/verification/` + `.planning` verification artefact (`TESTING_CONVENTIONS.md`).

## Special Directories

**`apps/api/dist/`**: Purpose: `nest build` compiled JS+d.ts. Generated: Yes. Committed: No. SourceRoot `src`, `rootDir src`, `deleteOutDir`, production tsconfig excludes tests/`src/test`. Container copies built output; `start:prod` runs `dist/main.js`.

**`apps/api/.generated/`**: Purpose: Prisma generated client output (and `openapi.baseline.json` emitted artifact). Generated: Yes. Committed: No (`.gitignore` `apps/api/.generated/`). `prisma generate` required explicitly (`ignoreScripts`).

**`node_modules/`**: Purpose: pnpm-installed dependencies (root + per-workspace links; `@prisma/client`, generated client linkage). Generated: Yes. Committed: No. Do not dump in conversation.

**`apps/api/prisma/migrations/`**: Purpose: versioned SQL migrations; single `0001_identity_foundation`. Generated initially via `prisma migrate diff --from-empty` then hand-reviewed; immutable once applied; `prisma migrate deploy`; `_prisma_migrations` ledger; disposable test applies to empty DB. Committed: Yes.

**`apps/api/src/test/`**: Purpose: shared test setup + fixtures + harness suites. `setup.ts` (`src/test/setup.ts` in `vitest.config.ts`), `fixtures/`. Committed: Yes. Excluded from production build (`tsconfig.build.json`); **not** production code. Generated: No.

**`graphify-out/`**: Purpose: Graphify generated knowledge-graph artifacts (`.opencode/plugins/graphify.js`, `GRAPHIFY.md`, `.planning/codebase/CONVENTIONS.md` note `.planning/codebase/` mapping). Generated: Yes. Committed: No (`graphify-out/` gitignored; `.gitignore` comment). Not architecture source of truth; verify against code.

**`.planning/`**: Purpose: GSD project/requirements/roadmap/state/research/phases + codebase mapping (`codebase/ARCHITECTURE.md`, `codebase/STRUCTURE.md`, `codebase/CONVENTIONS.md`, ...). Committed: **Yes** (".planning/ is deliberately tracked and must stay tracked."). Generated content inside (this analysis) still tracked; `GSD-CONTEXT.md` auto blocks. Not application source.

**`.opencode/`**: Purpose: OpenCode configuration + `plugins/` (`graphify.js`); `opencode.json`. No `.opencode/skills/<id>/SKILL.md` presently; no `.claude/skills` / `.agents/skills`. Committed: Yes. `.vite-hooks/` local state ignored.

**`docs/`**: human docs; `docs/architecture`, `docs/identity`, `docs/operations`, `docs/verification`. Committed: Yes.

**`.github/`**: `workflows/ci.yml`. Committed: Yes.

**`.env*`**: `.env`, `.env.*` ignored; `.env.example` committed template (`apps/api/.env.example`); **never read or quote secrets**; no `.env` content in outputs. `.env.example` uses local placeholders.

**`dist` / `coverage` / `*.tsbuildinfo`**: ignored build/test output.

**Root `node_modules`, `scripts`, `compose.yaml`, `apps/api/scripts`**: as above; `scripts/verify-phase-01.sh` local CI equivalent; `apps/api/scripts/emit-openapi.cjs`, `test-migrations.sh`.

**`GSD` internals**: `.planning/config.json`, `GSD_WORKFLOW.md`, `AGENTS.md`, `GSD-CONTEXT.md`, `opencode.json`, `.opencode/` — workflow; not runtime source. GSD enforcement says start repo edits via GSD commands; **this mapper writes only `.planning/codebase/`**.

---

*Structure analysis: 2026-12-04*
