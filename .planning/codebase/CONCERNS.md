# Codebase Concerns

**Analysis Date:** 2026-12-04

Scope: full-repo scan of `ecom-v1`. Phase 1 is the **identity foundation** (`apps/api` NestJS + Prisma/PostgreSQL + Clerk); no order-creation, product, store-management, gallery, or admin modules are implemented yet — schema capacity (`Store`, `Order`, `GalleryAsset`, `MERCHANT`) exists, behavior does not. Concerns are therefore a mix of current issues and invariants that must hold before later phases build on them. Severity reflects current shipped behavior.

Findings marked **[verified]** were reproduced (empirical test run against a disposable PostgreSQL 17 cluster + NestJS harness, or the real `pnpm test` suite, or reading pinned dependency source); **[inferred]** means read from code/config, not executed.

---

## Tech Debt

**Audit-log accuracy is incomplete.**
- Issue: `AccountLifecycleRepository.finalizeAnonymization` appends `CAPABILITY_REVOKED` (`detail='ADMIN'`) **unconditionally**, without checking `userCapability.deleteMany` count; a `CUSTOMER`-only user gets an audit event claiming `ADMIN` was revoked. Contrast `acceptClosure`, which gates the event on `revokedCapabilities.count > 0`.
- Issue: `IdentityRepository.grantCapability` / `revokeCapability` (`IdentityService.grantCapability` / `revokeCapability`, "explicit local admin/capability operations for later administrative use") write **no** `lifecycle_events` row, although `LifecycleEventType.CAPABILITY_GRANTED` / `CAPABILITY_REVOKED` exist for exactly this.
- Issue: `LifecycleEventType.CAPABILITY_GRANTED`, `OBLIGATIONS_RESOLVED`, `PROVIDER_REVOCATION_ATTEMPTED` are never emitted anywhere. Dead enum values.
- Files: `apps/api/src/identity/account-lifecycle.repository.ts`, `apps/api/src/identity/identity.repository.ts`, `apps/api/src/identity/identity.service.ts`, `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/0001_identity_foundation/migration.sql`
- Impact: append-only audit trail (a core control) under-records capability changes; `CAPABILITY_REVOKED` event can be a false statement; later admin tooling relying on these events will be wrong.
- Fix approach: gate `CAPABILITY_REVOKED` on `deleteMany` count; emit `CAPABILITY_GRANTED`/`CAPABILITY_REVOKED` inside the same transaction as grant/revoke; drop or implement unused enum values. **[verified for unconditional event; inferred for grant/revoke]**

**Lifecycle state model drift between docs, schema, and code.**
- `docs/identity/account-deletion.md` "Lifecycle states" diagrams show `ACTIVE → CLOSURE_REQUESTED → CLOSURE_ACCEPTED → ANONYMIZED` (user) and `ACTIVE → CLOSURE_REQUESTED → CLOSED` (store). Code `AccountLifecycleRepository.acceptClosure` transitions user `ACTIVE/CLOSURE_REQUESTED → CLOSURE_ACCEPTED` directly and store `ACTIVE/CLOSURE_REQUESTED → CLOSED` directly; **nothing ever writes `CLOSURE_REQUESTED`** (user or store). A `CLOSURE_REQUESTED` lifecycle event is appended without persisting that DB state.
- `docs/identity/account-deletion.md` "Retry and conflict responses" lists caller state `ACTIVE / CLOSURE_REQUESTED`, but `CLOSURE_REQUESTED` users are only reachable if set externally; app code only checks `lifecycleStatus === 'ANONYMIZED'` in `IdentityService`.
- `docs/identity/account-deletion.md` says provider revocation `FAILED` "will be retried"/"is retried"; no retry mechanism exists (see Known Bugs).
- Files: `apps/api/src/identity/account-lifecycle.repository.ts`, `apps/api/prisma/schema.prisma`, `docs/identity/account-deletion.md`, `docs/identity/clerk-integration.md`, `docs/architecture/phase-01-journeys.md`
- Impact: readers plan against a state machine that isn't what runs; `CLOSURE_REQUESTED` enum values are dead; audit `CLOSURE_REQUESTED` event can imply a persisted state that doesn't exist.
- Fix approach: either persist intermediate states + emit events, or simplify docs/schema to match; reconcile docs in the same change. **[inferred]**

**No database-level invariant enforcement.**
- `lifecycle_status` transitions are enforced only in application code (`updateMany where lifecycleStatus in (...)`, unconditional `user.update`); there are **no CHECK constraints**. Nothing prevents `ANONYMIZED` with non-null `email`/`display_name`/`clerk_subject`, or `ANONYMIZED → ACTIVE`, or an `ANONYMIZED` user keeping `ADMIN`, in a bug, migration, or manual write.
- `identity_tombstones` is **not** protected: the append-only trigger (`reject_lifecycle_event_mutation`) exists only on `lifecycle_events`. Anything with DB write access can `UPDATE identity_tombstones SET subject_digest=…`, `DELETE FROM identity_tombstones`, or `TRUNCATE`, re-opening a deleted subject, contradicting "permanent keyed tombstone… authoritative… irreversible". Append-only `lifecycle_events` blocks `UPDATE`/`DELETE` but not `TRUNCATE` and isn't role-scoped.
- `CODING_CONVENTIONS.md` says "Put invariants in the database… Application checks alone do not survive concurrent requests."
- Files: `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/0001_identity_foundation/migration.sql`, `apps/api/src/identity/account-lifecycle.repository.ts`, `apps/api/src/identity/identity.repository.ts`
- Fix approach: `CHECK` on `lifecycle_status`, `CHECK (lifecycle_status <> 'ANONYMIZED' OR (email IS NULL AND display_name IS NULL AND clerk_subject IS NULL))`, a `BEFORE DELETE`/`BEFORE TRUNCATE`-guard + `BEFORE UPDATE OF subject_digest` trigger on `identity_tombstones` (keep `UPDATE` for provider-outcome bookkeeping), `BEFORE TRUNCATE` guard on `lifecycle_events`. **[inferred; unconditional updates verified]**

**`@nestjs/config` declared but unused.** `@nestjs/config@12.1.1` is a runtime dependency (`apps/api/package.json`) but nothing imports it; configuration is the hand-rolled `apps/api/src/common/config/env.validation.ts`. Conventions say remove unused dependencies in the same change. `@nestjs/swagger`/`@nestjs/platform-express` are used. **[verified]**

**`refreshProfile` re-writes local profile copies on every authenticated request.** `IdentityService.resolveVerifiedIdentity` runs `refreshProfile` (`updateMany`, conditional on change) then re-reads; no transaction, no cache. See Performance. **[verified shape; perf inferred]**

---

## Known Bugs

**`ClerkAuthGuard` collapses every identity-resolution failure into `401 Unauthenticated`.**
- `ClerkAuthGuard.canActivate` wraps `resolver.resolveVerifiedIdentity(...)` in `catch { throw new UnauthorizedException(RESOLUTION_FAILED) }`. That catches not only `UnauthorizedException(AUTHENTICATION_FAILED)` (tombstone / `ANONYMIZED` / concurrency), which it **re-labels** `RESOLUTION_FAILED`, but also **any database error** (`PrismaClientKnownRequestError` other than `P2002`, `PrismaClientUnknownRequestError`, `PrismaClientRustPanicError`, pool `connectionTimeoutMillis` timeouts), a `P2002` that `IdentityService` didn't convert, `value too long` violations (see below), etc.
- `ClerkTokenVerifierService.verify`'s `validateEnv()`/constructor are not in this catch, and `verifyToken` errors are already converted to `UnauthorizedException`; `ForbiddenException(PROFILE_INCOMPLETE)` propagates. But everything the local-user resolver throws becomes `401`.
- The class doc says "identity-resolution failures fail closed as 401" (fail-**closed** is safe), but `ApiExceptionFilter`'s `503 SERVICE_UNAVAILABLE` mapping can never trigger for identity resolution, and `CODING_CONVENTIONS.md` requires `401 unauthenticated…5xx genuine faults`. Availability/incident tooling can't distinguish "bad token" from "database down".
- Files: `apps/api/src/common/auth/clerk-auth.guard.ts`, `apps/api/src/identity/identity.service.ts`, `apps/api/src/common/errors/api-exception.filter.ts`
- Fix approach: `catch` only `UnauthorizedException` (and the documented P2002→already-resolved fallback); rethrow everything else so `ApiExceptionFilter` maps it to `500/503`; preserve `UnauthorizedException` message rather than remapping. **[verified]**

**`finalizeAnonymization` does not close owned stores on the no-obligation (204) path.**
- `hasOutstandingObligations` counts only **in-flight orders** (`IN_FLIGHT_ORDER_STATUSES` = `PENDING_PAYMENT/PAID/SHIPPED`, buyer or store owner). A **merchant with an `ACTIVE` store but zero in-flight orders** has no "outstanding obligations" → `deleteAccount` goes straight to `finalizeAnonymization`.
- `acceptClosure` (the only place that `store.updateMany … status: 'CLOSED'`) is called **only** when obligations exist. `finalizeAnonymization`'s transaction clears user PII, removes `ADMIN`, writes the tombstone — **it does not touch `stores`.**
- Empirically: merchant + `ACTIVE` store + no orders → `finalizeAnonymization` → `user.lifecycleStatus='ANONYMIZED'`, `store.status='ACTIVE'`. `hasOutstandingObligations=false`.
- Documented contract says `CLOSED stops new sales` and retained merchants/orders stay consistent; `docs/identity/account-deletion.md` says owned stores transition to `CLOSED`. The e2e test `account-lifecycle.e2e-spec.ts` only exercises the obligation→closure path. In Phase 1 no order-creation route exists yet, but once commerce is added a `CLOSED`-only check would let sales continue for an anonymized merchant.
- Files: `apps/api/src/identity/account-lifecycle.repository.ts`, `apps/api/src/identity/account-lifecycle.service.ts`, `apps/api/src/identity/account-lifecycle.types.ts`, `docs/identity/account-deletion.md`
- Fix approach: in `finalizeAnonymization`, `tx.store.updateMany({ where: { ownerUserId: userId, status: { in: ['ACTIVE','CLOSURE_REQUESTED'] } }, data: { status: 'CLOSED' } })`, and define obligations to include active stores if that's the contract; add a test. **[verified]**

**`finalizeAnonymization` does not re-check outstanding obligations inside its transaction.**
- `deleteAccount` checks `hasOutstandingObligations(userId)` **outside** any transaction; the no-obligation→finalize path then calls `finalizeAnonymization`. (The obligation→closure path `acceptClosure` correctly re-checks inside `$transaction`.) A concurrent in-flight order insertion (or status change to `PENDING_PAYMENT/PAID/SHIPPED`) between check and commit yields **anonymization with outstanding obligations**, violating D-08 / "anonymize only once obligations resolve." `finalizeAnonymization` also doesn't `SELECT … FOR UPDATE` the user or re-validate `lifecycleStatus`.
- Phase 1 has no app order-creation module, but `orders` is a real table and can be written concurrently (e2e inserts; later phases).
- Files: `apps/api/src/identity/account-lifecycle.service.ts`, `apps/api/src/identity/account-lifecycle.repository.ts`
- Fix approach: re-check `tx.order.count(...IN_FLIGHT...)` inside `finalizeAnonymization`'s transaction and roll back if >0; lock the user row; make order-creation check closure state. **[inferred from code; contrasted with `acceptClosure`]**

**Concurrent duplicate `DELETE /users/me` can corrupt `identity_tombstones.providerRevocationOutcome` (WR-02 not fully enforced).**
- `AccountLifecycleService.finalize()` uses the tombstone-uniqueness `P2002` race to pick a winner. The loser reads `tombstoneFor(subjectDigest)`; if not yet `REVOKED` it **calls `revoker.revoke(...)` itself**. Winner and loser can call Clerk `deleteUser` concurrently.
- `AccountLifecycleRepository.recordProviderOutcome` uses `updateMany where { subjectDigest, providerRevocationOutcome: 'PENDING' }`. The code comment says "A losing concurrent deletion must not overwrite the winner's `REVOKED` with its own `FAILED`" — but `updateMany where PENDING` **ordering can't enforce that**: if the loser's `FAILED` update commits while still `PENDING`, the winner's subsequent `REVOKED` update affects **0 rows**; final tombstone = `FAILED` (+ `PROVIDER_REVOCATION_FAILED` event) although the provider account was deleted; winner still returns `204`.
- `recordProviderOutcome` emits an audit event only when its conditional update succeeds, but the *order* isn't serialized. Also `record(...REVOKED...)` runs inside `revoke()`; if it throws after provider success, `revoke` rejects (500) with tombstone `PENDING`.
- Empirically at DB level: `updateMany→FAILED` then `updateMany→REVOKED(where PENDING)` → `{loser:1, winner:0}`, final `FAILED`. App-level concurrency path inferred from `finalize()`.
- Files: `apps/api/src/identity/account-lifecycle.service.ts`, `apps/api/src/identity/account-lifecycle.repository.ts`, `apps/api/src/identity/clerk-account-revocation.service.ts`
- Fix approach: serialize per-subject revocation (`SELECT … FOR UPDATE`, `pg_advisory_xact_lock`, or unique-claim row); skip provider call when tombstone isn't `PENDING`; don't call provider twice for one subject; `REVOKED` must not be downgradeable (`where providerRevocationOutcome='PENDING'` is insufficient); make `recordProviderOutcome` failures not corrupt a successful provider revocation. **[partially verified]**

**Provider revocation has no durable retry / no operational re-attempt; `FAILED`/`PENDING` tombstones are terminal in practice.**
- `ClerkAccountRevocationService` retries `deleteUser` 3× (`MAX_REVOCATION_ATTEMPTS=3`, no backoff, no timeout) then records `FAILED`, returns `PROVIDER_REVOCATION_FAILED` → HTTP `409`. Once `finalizeAnonymization` has committed, `clerkSubject=null`, `lifecycleStatus='ANONYMIZED'`, tombstone present → `ClerkAuthGuard`/`IdentityService` deny **every subsequent request**; `DELETE /users/me` can't be retried; **no sweeper/scheduled retry** exists; `recordProviderOutcome` is only called from `revoke`. If provider `deleteUser` failed, the Clerk account **remains live provider-side** while local access is permanently denied. `tombstone.providerRevocationOutcome` `FAILED`/`PENDING` can only be reconciled manually.
- Non-retryable errors are retried anyway: `classifyProviderError` maps `401/403→PROVIDER_AUTH_CONFIG`, `404→PROVIDER_USER_NOT_FOUND`, `429→PROVIDER_RATE_LIMITED`, `5xx→PROVIDER_SERVER_ERROR`, else `PROVIDER_NETWORK_OR_UNKNOWN`; the loop retries all. A `404` (provider user already gone) is recorded `FAILED` even though provider revocation is effectively achieved. No retry backoff.
- Docs claim `409 … local access stays denied and is retried`, `PROVIDER_REVOCATION_FAILED … provider retry is operational`, `Any provider error is retryable…`, and `PROVIDER_REVOCATION_ATTEMPTED`. Identity-controller doc: "Provider revocation failed; local access stays denied and is retried." Nothing implements it.
- Files: `apps/api/src/identity/clerk-account-revocation.service.ts`, `apps/api/src/identity/account-lifecycle.service.ts`, `apps/api/src/identity/account-lifecycle.repository.ts`, `apps/api/src/identity/identity.controller.ts`, `apps/api/src/identity/account-lifecycle.types.ts`, `docs/identity/account-deletion.md`, `apps/api/prisma/schema.prisma`
- Fix approach: durable retry (scheduler / job / admin endpoint operating on `PENDING`/`FAILED` tombstones); don't count `PROVIDER_USER_NOT_FOUND` as failure; backoff; timeout; emit `PROVIDER_REVOCATION_ATTEMPTED`; make docs match reality. **[verified for retry/no-path; doc contradictions verified]**

**Duplicated and conflicting JSON keys in emitted Pino logs (`requestId`, `outcome`).**
- `pinoHttpOptions.customProps = createRequestLogContext`. `pino-http@11` calls `customProps(req,res)` **twice**: once in `loggingMiddleware` at request start (then `res.statusCode` is still the default `200` → `outcome:'success'`, no `userId`) and again in `onResFinished`, then `logger.child(customPropBindings)` on a logger already having those chindings; the `includes` check compares stringified key/value so `outcome=success` ≠ `outcome=client_error`.
- Real output (from `pnpm test`): `…,"requestId":"X","outcome":"success","requestId":"X","outcome":"success","userId":"…"` and for a `401`: `…,"requestId":"X","outcome":"success","requestId":"X","outcome":"client_error"`. `requestId` duplicated; `outcome` duplicated with **conflicting** values (`success` first, real outcome last; pino-http's `includes` re-check can't dedupe when `userId` is added or outcome differs). JSON.parse takes the last, but raw-log scanners/grep see `success` first; violates `CODING_CONVENTIONS` structured-log contract (`outcome`, `requestId`). The unit test `pino.config.spec.ts` calls `createRequestLogContext` manually + one `child`, never the real `nestjs-pino`/`pino-http` pipeline, so it can't see this. (pino-http `requestIdKey` defaults to `reqId`, not `requestId`; here `requestId` comes from `createRequestLogContext`; no separate `reqId` is emitted; `requestIdFrom` is re-applied by `genReqId`.)
- Files: `apps/api/src/common/logging/pino.config.ts`, `apps/api/src/common/logging/logging.module.ts`, `apps/api/src/common/logging/pino.config.spec.ts`
- Fix approach: don't emit `outcome`/`requestId` via `customProps`; compute `outcome` only at response time; rely on pino-http `requestIdKey` + `genReqId`; set `assignResponse`, or use `customSuccessObject`/`customLogLevel`; add an integration test capturing real emitted JSON. **[verified]**

**`finalizeAnonymization` appends `CAPABILITY_REVOKED:ADMIN` even when no `ADMIN` existed.** See Tech Debt (audit accuracy). Verified: `CUSTOMER`-only user → events `PROFILE_ANONYMIZED`, `CAPABILITY_REVOKED:ADMIN`, `TOMBSTONE_WRITTEN`; `capabilitiesAfter=['CUSTOMER']`. **[verified]**

---

## Security Considerations

**Public Swagger UI + OpenAPI documents bypass deny-by-default authentication.**
- `main.ts` unconditionally calls `setupOpenApi(app)`; `OPENAPI_PATH='api/docs'`. `@nestjs/swagger` `SwaggerModule.setup` registers routes on the underlying adapter; global `app.useGlobalGuards(...)` only applies to Nest route handlers, and these routes are **not** marked `@IsPublic()`.
- Empirically (NestJS 12.5.0 + `@nestjs/swagger@12.1.2`, global `CanActivate` that rejects everything): `GET /x → 401`, but `GET /api/docs → 200`, `GET /api/docs-json → 200`, `GET /api/docs-yaml → 200`, `GET /api/docs/swagger-ui-init.js → 200`. So `/api/docs`, `/api/docs-json`, `/api/docs-yaml`, swagger-ui-init + assets are **unauthenticated** in production.
- Contradicts `main.ts` comment "Deny-by-default: only routes explicitly marked @IsPublic() bypass this", `docs/identity/clerk-integration.md` "only `@IsPublic()` routes bypass it", `docs/architecture/phase-01-journeys.md`. (CORS doesn't restrict non-browser clients; global exception filter doesn't apply.) `OPENAPI_VERSION='0.1.0'`; `serializeOpenApiBaseline` output is gitignored, but the live route serves it. No security headers/auth on the UI. API surface, schemas, DTO field names, error shapes, `BEARER` scheme are disclosed.
- Files: `apps/api/src/main.ts`, `apps/api/src/openapi.ts`, `apps/api/src/common/auth/clerk-auth.guard.ts`, `apps/api/src/common/auth/is-public.decorator.ts`, `docs/identity/clerk-integration.md`, `docs/architecture/phase-01-journeys.md`
- Fix approach: disable in production (`if NODE_ENV==='production' skip`, or only enable behind explicit env), or protect swagger routes, or mark explicitly + document; keep claims in docs honest. **[verified]**

**No HTTP security hardening.** No `helmet`/security headers (`X-Content-Type-Options`, `X-Frame-Options`/`Content-Security-Policy`, `Referrer-Policy`, `Strict-Transport-Security`, `X-Robots-Tag`), no `@nestjs/throttler`/rate limiting, no per-IP/per-user throttling on any route including `DELETE /users/me` and `/health/*`, no explicit body-size limit (relies on Express default `100kb`), no query/statement timeouts, no `trust proxy` config. CORS is otherwise tight (explicit `CLERK_WEB_ORIGIN` allowlist + `isValidWebOrigin`, `credentials:true`, no wildcard; bearer token not cookie → CSRF largely N/A; `X-Request-Id` allowed). **[inferred; no helmet/throttler found]**

**`X-Request-Id` is trusted from the caller for log correlation.** `requestIdFrom` reuses a caller-supplied `x-request-id` if it matches `^[A-Za-z0-9_.:-]+$`, length ≤128; used for `req.id`, `requestId`, response `requestId`, and filter logs. Bounded/sanitized (no log injection of raw input; `SAFE_TOKEN`), but spoofable/duplicate-able → audit correlation not authoritative. Not a vulnerability per se. **[verified]**

**`TOMBSTONE_SECRET` handling.** HMAC-SHA256 keyed permanent tombstone (`subjectDigestFor`, `docs/identity/account-deletion.md`).
- **No key versioning; rotation breaks every tombstone** (documented: rotation requires re-hash key-version migration; **not implemented**). Losing/rotating in place re-opens deleted subjects (local re-provisioning) — docs say so; no guard.
- `validateEnv` weakness checks on `tombstoneSecret.trim()` but returns/uses **untrimmed** `parsed.TOMBSTONE_SECRET`; `MIN_TOMBSTONE_SECRET_LENGTH=16` + a small denylist (`changeme`,`secret`,`test`,…); **no entropy check**; no production-mode rejection.
- **Publicly committed placeholders count as "valid"**: `compose.yaml` `TOMBSTONE_SECRET` default `local_dev_tombstone_secret_change_me`; `apps/api/.env.example` `TOMBSTONE_SECRET=local_dev_tombstone_secret_change_me`; CI `TOMBSTONE_SECRET=ci_tombstone_secret_placeholder`; `scripts/verify-phase-01.sh` `local_verify_tombstone_secret`; test setup `tombstone-test-placeholder`. None are in `WEAK_TOMBSTONE_SECRETS`. Combined with `compose.yaml` `NODE_ENV=production`, `CLERK_SECRET_KEY=sk_test_local_placeholder`, `CLERK_JWT_KEY=local_dev_jwt_key_placeholder`, `CLERK_WEB_ORIGIN=http://localhost:3000`, `ADMIN_EMAILS=owner@example.test`, `DATABASE_URL=postgresql://ecom:ecom_local_dev@postgres…`, `NODE_ENV=production`, and `CMD db:deploy && start:prod`, a `docker compose up` can serve production with a **publicly known tombstone key** + placeholder Clerk + weak DB password. `validateEnv` only checks non-empty/format; `CLERK_SECRET_KEY`/`CLERK_JWT_KEY` aren't format-checked (Clerk JWT key placeholder just fails token verification = fail-closed; **tombstone placeholder would not**). `NODE_ENV` isn't checked by app code. Compose is documented local-dev, but nothing enforces that.
- Files: `apps/api/src/common/config/env.validation.ts`, `apps/api/src/identity/identity.repository.ts`, `compose.yaml`, `apps/api/.env.example`, `.github/workflows/ci.yml`, `scripts/verify-phase-01.sh`, `apps/api/src/test/setup.ts`, `apps/api/Dockerfile`, `docs/identity/account-deletion.md`
- Fix approach: require strong random `TOMBSTONE_SECRET` (length + denylist incl. repo placeholders), reject in `NODE_ENV=production`, trim consistently, require non-default Clerk keys + non-placeholder `ADMIN_EMAILS` + `CLERK_WEB_ORIGIN` https in production, don't ship production `NODE_ENV` with local-dev compose defaults. **[verified placeholders + trim; rest inferred]**

**`ADMIN_EMAILS` `@IsNotEmpty` doesn't guarantee a usable allowlist.** `@IsNotEmpty` accepts `" "`/`","`; `validateEnv` then splits→trims→filters→**empty array**; `isAdminOnFirstCreate` then can never match → no admin bootstrapped. `CLERK_WEB_ORIGIN` has an explicit empty-after-split check; `ADMIN_EMAILS` doesn't. Not a security hole (fails closed, no admin) but a silent misconfiguration. Admin bootstrap otherwise correct: only first-create branch, `emailVerified===true`, normalized email, later refreshes never grant/revoke. `apps/api/src/identity/admin-bootstrap.policy.ts`, `apps/api/src/common/config/env.validation.ts`. **[verified logic]**

**`clerkSubject` nullable + `clerkUserId` non-null mapping.** `toAuthenticatedUser` maps `record.clerkSubject ?? ''`. `ANONYMIZED` users have `clerkSubject=null` and are filtered out before return; `AccountLifecycleService.deleteAccount` guards `user.clerkUserId.length===0`. Typed `AuthenticatedUser.clerkUserId: string`. Safe today; `docs` note `null` means anonymized for `email`/`displayName`. `email`/`displayName` `VARCHAR(320)/(150)`, `clerkSubject VARCHAR(255)`. **[inferred]**

**DB transport security not enforced.** `DATABASE_URL`/`DIRECT_URL` validated only `^postgres(ql)?://`; `sslmode` not required/defaulted; `PrismaPg` pool `max=5`, `connectionTimeoutMillis=5000`, `idleTimeoutMillis=10000`, no `statement_timeout`. `DIRECT_URL` migration CLI separate. `compose.yaml` non-TLS local. `apps/api/src/common/config/env.validation.ts`, `apps/api/src/common/database/prisma.service.ts`, `apps/api/prisma7.config.ts`. **[inferred]**

**Clerk networkless verification limits.** `ClerkTokenVerifierService` uses official `@clerk/backend` `verifyToken` with `jwtKey`, `authorizedParties`, `issuer`, `audience`, no `clockSkew`, **no live revocation check** (documented: copied token stays signature-valid until expiry; mitigated by local tombstone + `ANONYMIZED` + `clerkSubject=null` deny). Required custom JWT claims `primaryEmail`, `displayName`, `emailVerified` (unknown-narrowed; `emailVerified===true` only); missing → `401`/`403 PROFILE_INCOMPLETE`. `CLERK_WEB_ORIGIN` → `authorizedParties`, `isValidWebOrigin`, CORS. `CLERK_ISSUER` `^https?://` (http allowed). `CLERK_AUDIENCE`. `CLERK_SECRET_KEY` only non-empty. Local authz never from Clerk claims. **[verified]**

**What's already well-handled (not concerns, for contrast).** Deny-by-default `ClerkAuthGuard` (single `Authorization: Bearer`, no array/whitespace, no decode-only, `401/403` sanitized, no token/profile logging); `CapabilityGuard` local-only `RequiredCapability`, never body/query/params/clerk; `@CurrentUser`, no target-id; `AccountDeletionRequestDto` `@IsEmpty userId` + `forbidNonWhitelisted` + `forbidUnknownValues`; `ApiValidationPipe` (`whitelist`,`forbidNonWhitelisted`,`forbidUnknownValues`,`transform`); `ApiExceptionFilter` sanitized envelope (stable code, fixed message, `requestId`, safe `SAFE_TOKEN` `details`, stack→server sink only, `pino` redaction + whitelist serializers, no header/cookie/body logging, query stripped); self-only deletion; HMAC tombstone + no raw subject; anonymization in one tx + tombstone; `acceptClosure` recheck + idempotent events; `P2002` first-create race + `isUniqueViolation`; `recordProviderOutcome` conditional `where PENDING`; `PgPool` limits; `onModuleDestroy`; shutdown hooks; `strict: true`, no `any`, no `@ts-expect-error`, `ignoreScripts`, pinned deps + lockfile, pinned CI actions, `contents:read`, no `pull_request_target`, disposable CI DB; append-only `lifecycle_events` trigger. **[read]**

---

## Performance Bottlenecks

**Per-request identity resolution: 4 DB round trips + unconditional write attempt + re-read + no cache.**
`resolveVerifiedIdentity` on **every** authenticated request: `isTombstoned` → `findByClerkSubject` → `refreshProfile` (`updateMany`, conditional on change but always issued) → `findByClerkSubject` (re-read incl. `capabilities`). No transaction, no caching/memoization, no rate limiting. Capabilities fetched each time. `validateEnv()` re-parsed in several constructors; `ClerkTokenVerifierService` holds the verifier. `apps/api/src/identity/identity.service.ts`, `apps/api/src/identity/identity.repository.ts`, `apps/api/src/common/auth/clerk-auth.guard.ts`. **[verified shape; scale inferred]**

**`refreshProfile` check-then-act isn't atomic but is currently safe.** `updateMany where id AND (email <> X OR displayName <> Y)`. Against `finalizeAnonymization` (`email/displayName=null`, `clerkSubject=null`), Postgres `NULL <> X` → `NULL` (not matched) + row-lock **EvalPlanQual re-check** → can't re-populate PII on an `ANONYMIZED` row; `findByClerkSubject` then returns `undefined`→401. Verified empirically + reasoning. Still **not defensive**: no `lifecycleStatus` filter, no transaction, `isTombstoned` read separate from refresh; and no `SELECT FOR UPDATE`. (`identity.service.ts`, `identity.repository.ts`.) **[partially verified]**

**No query timeouts; readiness probe can't cancel.** `HealthService.getReadiness` `Promise.race(prisma.$queryRaw…, deadline 5000)`; on timeout `ServiceUnavailableException` (503), timer `unref`/`clearTimeout`, loser not rejected, but **underlying query isn't cancelled** (no `AbortController`); under DB hang, repeated public `/health/ready` probes can accumulate queries against `pool max=5`. `connectionTimeoutMillis=5000`. No app statement timeout. `apps/api/src/health/health.service.ts`, `apps/api/src/common/database/prisma.service.ts`. **[inferred; no unhandled rejection since `Promise.race` subscribes]**

**`hasOutstandingObligations` + `acceptClosure` both `COUNT` orders.** `hasOutstandingObligations` (outside tx) then `acceptClosure` re-`count` inside tx. No order-creation path in Phase 1; `orders` `@@index([buyerUserId])`, store owner `@@index([ownerUserId])`, but obligation query filters `status IN (...) OR store.ownerUserId=...` — no composite index on `(status, buyer_user_id)`/`(status, store_id)`; conventions say add indexes only with measurement. `apps/api/src/identity/account-lifecycle.repository.ts`, `apps/api/prisma/schema.prisma`. **[inferred]**

**`acceptClosure` store update isn't gated on `userUpdate`.** `store.updateMany` runs regardless of `userUpdate.count`; `ADMIN` `deleteMany` runs regardless; harmless but extra writes. `apps/api/src/identity/account-lifecycle.repository.ts`. **[inferred]**

---

## Fragile Areas

**`AccountLifecycleService.deleteAccount` + `finalize()` concurrency.** `finalize`/`acceptClosure`/`refreshProfile`/`recordProviderOutcome` rely on Postgres uniqueness + `updateMany` conditional writes + careful `P2002` ordering; `deleteAccount` receives a `user` snapshot resolved by `ClerkAuthGuard` earlier in the request (not re-read for `clerkSubject`); `finalize` re-reads `currentStatus` + `tombstoneFor`. No `SELECT FOR UPDATE`. Two concurrent `DELETE /users/me`, or `DELETE` racing `GET /users/me` (`refreshProfile`) / order changes, exercise the hard paths. Partial issues above. `apps/api/src/identity/account-lifecycle.service.ts`, `apps/api/src/identity/identity.service.ts`. **[partially verified]**

**`ClerkAuthGuard` `@IsPublic` + `CapabilityGuard`.** Public routes short-circuit `ClerkAuthGuard` (no `request.user`); `CapabilityGuard` then `if required===undefined return true`, else `UnauthorizedException`. A public route accidentally annotated `@RequireCapability` would be unreachable; a `@IsPublic` controller-level mark inherits. No current instance; public routes = `/health/*`. `apps/api/src/common/auth/clerk-auth.guard.ts`, `apps/api/src/common/authorization/capability.guard.ts`, `apps/api/src/health/health.controller.ts`. **[inferred]**

**`@Body() _body` on `DELETE /users/me`.** `@Res()` used → manual response; Nest still runs `ApiValidationPipe` on `@Body()`. No body → `{}`; `@IsOptional userId`. Works; relies on `forbidUnknownValues`. `apps/api/src/identity/identity.controller.ts`. **[tested]**

**String-length trust.** `nonEmptyString` only checks non-empty; DB `VARCHAR` limits (`email 320`, `displayName 150`, `clerkSubject 255`, `providerRevocationLastErrorCode 128`, `detail 500`, `outcome 64`). Over-long verified Clerk claims → Postgres `value too long` → `resolveVerifiedIdentity` rejects → (currently) `401`, or `500`. `apps/api/src/common/auth/clerk-token-verifier.ts`, `apps/api/prisma/schema.prisma`. **[inferred]**

**`pinoLoggerOptions.level = process.env['LOG_LEVEL'] ?? 'info'`** unvalidated; invalid level → pino constructor throws. `apps/api/src/common/logging/pino.config.ts`. **[inferred]**

**`@updatedAt`, append-only, `ON DELETE RESTRICT`, `ON UPDATE CASCADE`.** `users.id` `gen_random_uuid`; retained references; `User` never deleted app-side; `lifecycle_events.user_id` FK restrict + append-only trigger; append-only can't block `TRUNCATE`. `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/0001_identity_foundation/migration.sql`. **[read]**

---

## Scaling Limits

- **Single `PrismaService`, pool `max=5`, `connectionTimeoutMillis=5000`, `idleTimeoutMillis=10000`; no `statement_timeout`; no query cancellation; readiness shares the pool.** Under load, 5 connections + `connectionTimeoutMillis` is the ceiling; readiness timeout doesn't free a pooled connection. (`apps/api/src/common/database/prisma.service.ts`, `apps/api/src/health/health.service.ts`, `apps/api/src/common/config/env.validation.ts`.)
- **No horizontal-scaling concerns beyond Postgres** (stateless app; but per-request 4-query identity + `refreshProfile` writes + no rate limit + no caching; concurrency relies on Postgres; no `LISTEN/NOTIFY`, no distributed lock; uniqueness + `updateMany` patterns, no `SELECT FOR UPDATE`; no queue). Single migration `0001`.
- **Provider (Clerk) coupling on auth critical path** networkless JWT (no per-request Backend API) but `CLERK_SECRET_KEY` `deleteUser` on deletion + no timeout/backoff; provider failure → `409`, local deny intact, no durable retry. (`apps/api/src/identity/clerk-account-revocation.service.ts`.)
- **No list/pagination concerns yet** (no list endpoints; `CODING_CONVENTIONS` says unbounded lists are a defect for later). `GalleryAsset` ~200 seed planned. 
- **`lifecycle_events` append-only growth** unbounded; no archival. 
- `app.listen(3000)`, no `HOST`, no `cluster`. 

---

## Dependencies at Risk

- **`@nestjs/config@12.1.1` unused** in source (custom `validateEnv`); remove per conventions. (`apps/api/package.json`.) **[verified]**
- **`@nestjs/swagger@12.1.2` swagger routes public** (see Security). 
- **`@nestjs/platform-express`** no `helmet`, no `@nestjs/throttler`. 
- **No known-CVE scan run**; pinned versions + `--frozen-lockfile` + `ignoreScripts` + pinned CI actions are present (`@clerk/backend@3.29.0`, `@nestjs/*@12.x`, `@prisma/*@7.10.1`, `pg@8.23.1`, `pino@10.4.0`, `class-validator@0.15.1`, `class-transformer@0.5.1`, `@nestjs/swagger@12.1.2`, `nestjs-pino@5.3.1`, `pino-http@11.0.0`, `typescript@6.0.3`, `vitest@5.1.0`, Node `24.22.2`, `pnpm@11.5.2`, `postgres:17-alpine`). Cannot assert absence of advisories offline. `DEPENDENCIES.md`. 
- **`@clerk/backend@3.29.0`** `verifyToken` contract relied upon; `CLERK_JWT_KEY`/`CLERK_SECRET_KEY` format not validated; `classifyProviderError` reads `error.status`. 
- **Prisma 7 `@prisma/adapter-pg` + `@prisma/client@7.10.1`, `prisma@7.10.1`, generated client**; `PgPool` structurally typed + `require('pg')` cast in `PrismaService` (no `@types/pg`; conventions say none in Phase-1 inventory); `PrismaClientKnownRequestError` `P2002`. Build requires `db:generate`. `apps/api/src/common/database/prisma.service.ts`. **[read]**
- **`class-transformer@0.5.1` `plainToInstance` + `class-validator@0.15.1`** `forbidUnknownValues`. 

---

## Missing Critical Features

(Phase-1-scoped honestly; many are known deferred, not defects.)

- **No rate limiting / throttling / request-security middleware** (see Security). 
- **No durable provider-revocation retry / no operational reconciliation** for `PROVIDER_REVOCATION_FAILED` / `PENDING`. 
- **No DB-level invariants** (CHECK/triggers) for lifecycle + tombstone + anonymized-PII. 
- **No order-creation / order-status transitions / merchant store management / product / gallery / admin modules** — but concurrency & `CLOSED`-stops-new-sales + `hasOutstandingObligations` correctness must be ensured before Phase 2/3 (see Known Bugs). `OrderStatus`, `MERCHANT`, `acceptClosure` restricted completion anticipate it. 
- **No `@IsPublic`/auth on `/api/docs`.** 
- **No real-time provider revocation check** (networkless; local tombstone mitigates). 
- **No log-out/sign-out server side; no session store; no webhooks** (documented). 
- **No request-body size/timeout/`statement_timeout`, no `helmet`, no `X-Request-Id` echo.** 
- **No key versioning for `TOMBSTONE_SECRET`.** 
- **No `GET /users/me` rate limit; no `@nestjs/throttler`.** 
- `apps/api` only; `CODING_CONVENTIONS`/`master-document` mention web app + shared packages not yet scaffolded. `@nestjs/config` unused. `@hey-api/openapi-ts` + client gen deferred to Phase 4 (`apps/api/src/openapi.ts` `PLANNED_CLIENT_GENERATOR`). 

---

## Test Coverage Gaps

Current suite: `pnpm test` → 18 files / **114 tests passed**; `pnpm run verify:phase-01` gate; real-PostgreSQL integration; append-only trigger tested; concurrency tests for first-create `P2002`, `finalize` tombstone `P2002`, `acceptClosure` recheck + idempotent events, `recordProviderOutcome` real-repo calls, provider `FAILED`, repeated-closure no-dup events; doc-content test `account-deletion`. Strong. Gaps:

- **`pino-http`/`nestjs-pino` integration output not asserted** (duplicate/conflicting `requestId`/`outcome` — Known Bugs). `pino.config.spec.ts` tests `createRequestLogContext` in isolation. 
- **`ClerkAuthGuard` catch-all tested only as `401`, not as `5xx`.** `clerk-auth.guard.spec.ts` `'fails closed when verification or identity resolution fails'` asserts `resolver.resolveVerifiedIdentity` rejecting `Error('database down')` → `401`; no test distinguishes infra fault (`500/503`) vs auth failure, and no test asserts `UnauthorizedException` is not re-labeled `RESOLUTION_FAILED`. 
- **`finalizeAnonymization` store handling not tested**: no test that owned stores close / obligation re-check inside tx; `account-lifecycle.e2e-spec.ts` `merchant` always has in-flight order. 
- **Concurrent duplicate `DELETE /users/me` + `recordProviderOutcome` ordering not tested** (`finalize` `P2002` tested; provider double-call ordering not). 
- **Concurrent `DELETE /users/me` racing `GET /users/me` `refreshProfile`** (PII re-population) not tested (currently safe; not defensive). 
- **`CAPABILITY_REVOKED:ADMIN` when no ADMIN; `grantCapability`/`revokeCapability` audit** not asserted. 
- **Swagger public routes not tested**; `@IsPublic`+`@RequireCapability` combo. 
- **`@IsEmpty userId` + `forbidNonWhitelisted` + `forbidUnknownValues` + no-body** partially tested. 
- **String-length/`value too long`, `@db.VarChar` boundaries** not tested. 
- **`ADMIN_EMAILS` empty-after-split**, `TOMBSTONE_SECRET` trim, placeholder-in-production, `NODE_ENV` not tested. No `apps/api/src/common/config/env.validation.spec.ts`; `apps/api/src/common/database/schema.spec.ts` tests the Prisma schema, not env validation. 
- **CORS `buildCorsOptions` / `parseWebOrigins` / `isValidWebOrigin`** tested via `auth.module.spec` partially. 
- **`getReadiness` timeout non-cancellation / pool pressure** not tested. 
- **`LOG_LEVEL`, `X-Request-Id` spoofing** not security-tested. 
- **Migration append-only `TRUNCATE`** not tested. 
- `dist`/`.generated` gitignored; `dist` present locally. 

---

## Verification Notes

- `pnpm test` (root `vp test run`): **18 files / 114 tests passed** on this checkout (baseline; not a claim about the PR under review).
- Concerns marked **[verified]** reproduced against `apps/api` (NestJS 12.5.0, `@nestjs/swagger@12.1.2`, `pino-http@11.0.0`, `nestjs-pino@5.3.1`, `@prisma/client@7.10.1`) + disposable PostgreSQL 17 (`initdb`/`pg_ctl`, `0001_identity_foundation/migration.sql`) + a throwaway `vitest` harness; harness removed, no repo files changed, no real Clerk/DB secrets read. `.env*` secrets not read; only `apps/api/.env.example`, `compose.yaml`, CI placeholders reviewed.
- No `TODO`/`FIXME`/`HACK`/`XXX` in `apps/api/src` or `apps/api/prisma`; no `console.*` in app source; no `@ts-expect-error`/`@ts-ignore`/`any`; no `$queryRawUnsafe`/`$executeRawUnsafe` in app source (only constant `TRUNCATE` in tests); no `eval`; `process.env` only in `env.validation.ts` + `LOG_LEVEL`; `@nestjs/config` unused; `dist/`,`.generated/`,`graphify-out/` gitignored; `.env*` ignored with `!.env.example`.
- `apps/api/dist`, `apps/api/.generated` exist locally (build artifacts) but are gitignored.

---

*Concerns audit: 2026-12-04*
