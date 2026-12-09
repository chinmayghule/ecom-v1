---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: executing
stopped_at: Completed 01.2-11-PLAN.md
last_updated: "2026-12-09T09:45:45.971Z"
last_activity: 2026-12-09
progress:
  total_phases: 9
  completed_phases: 1
  total_plans: 14
  completed_plans: 9
  percent: 11
---

# Project State

> **Identity note (2026-12-08, updated 2026-12-09):** The confirmed target identity provider is Firebase Authentication, not Clerk. Clerk references below are historical Phase 1 records; the identity subsystem is migrated by **Phase 1.2**. Superseded decisions are marked rather than deleted. See `docs/architecture/README.md` and `docs/architecture/unresolved-decisions.md`.

## Project Reference

See: .planning/PROJECT.md (updated 2026-12-09)

**Core value:** A customer can buy a merchant's product through a safe, backend-enforced checkout (authoritative totals, validated inventory, deterministic mock payment with honest unknown-outcome handling), and the order is correctly visible and actionable to the right merchant — with ownership and authorization enforced server-side throughout.
**Current focus:** Phase 01.2 — baseline-reconciliation-firebase-migration

## Current Position

Phase: 01.2 (baseline-reconciliation-firebase-migration) — EXECUTING
Plan: 11 of 11 complete (gap closure Plans 09–11 after gaps_found verification)
Status: Gap closure complete — 01.2-11 complete (HIGH-03 + MEDIUM-03, A3 discharged in record); pending re-verification
Last activity: 2026-12-09

Progress: [██████░░░░] 64%

## Performance Metrics

**Velocity:**

- Total plans completed: 0
- Average duration: —
- Total execution time: —

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| - | - | - | - |

*Updated after each plan completion*
| Phase 01 P01 | 3min | 3 tasks | 1 files |
| Phase 01 P03 | 3min | 3 tasks | 3 files |
| Phase 01 P02 | 6min | 3 tasks | 14 files |
| Phase 01 P04 | 13min | 2 tasks | 10 files |
| Phase 01 P05 | 10min | 3 tasks | 25 files |
| Phase 01 P06 | 9min | 3 tasks | 17 files |
| Phase 01 P07 | 9min | 3 tasks | 18 files |
| Phase 01 P08 | 12min | 3 tasks | 12 files |
| Phase 01 P09 | 15min | 3 tasks | 12 files |
| Phase 01.2 P01 | ~10min | 2 tasks | 3 files |
| Phase 01.2 P02 | 35min | 2 tasks | 33 files |
| Phase 01.2 P03 | ~5min | 2 tasks | 15 files |
| Phase 01.2 P04 | ~35min | 2 tasks | 11 files |
| Phase 01.2 P05 | ~25min | 2 tasks | 15 files |
| Phase 01.2 P06 | 35min | 2 tasks | 28 files |
| Phase 01.2 P07 | ~7min | 2 tasks | 3 files |
| Phase 01.2 P08 | ~10min | 2 tasks | 8 files |
| Phase 01.2 P09 | ~25min | 2 tasks | 13 files |
| Phase 01.2 P10 | ~10min | 2 tasks | 20 files |
| Phase 01.2 P11 | ~15min | 3 tasks | 5 files |

## Accumulated Context

### Roadmap Evolution

- Phase 01.1 inserted after Phase 1: Account lifecycle: durable provider revocation and truthful closure states (URGENT) — ABANDONED by owner decision 2026-12-06; excluded from active execution; its planning files are retained on disk as historical records only
- Phase 1.2 inserted after Phase 1 (before Phase 2), 2026-12-09: **Baseline Reconciliation & Firebase Migration** — Gate 0 merges the docs baseline; Workstream A audits `apps/api`/`apps/web` conformity (identity/admin fixes only); Workstream B migrates the Phase 1 Clerk identity subsystem to Firebase (AUTH-01..06); Phase 1 Clerk delivery stays historical
- Phase 3.1 inserted after Phase 3 (before Phase 4 contract freeze), 2026-12-09: **In-App Notifications (Backend)** — NOTIF-01..03 and NOTIF-05; NOTIF-04 inbox presentation is Phase 5 (customer) and Phase 6 (merchant/admin)

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- **Superseded 2026-12-08 (Firebase baseline):** the 2026-11-17 Phase 1 `staged-closure` and `keyed-permanent-tombstone-local-first` resolutions below, and the Phase 1 Clerk/HMAC-tombstone design lines, are historical. Current identity has **no permanent HMAC tombstone**, only a temporary pending-deletion record, with context-level closure (ADR-001, ADR-004, ADR-012). The lines are kept for traceability, not as current policy.
- **Resolved 2026-12-09:** store-closure verification (U-19: exact Store name + consequence checkboxes + recent Firebase re-authentication, server-validated and audited, no email OTP); background-jobs organisation (U-20: one Jobs module, handlers in domain modules, no separate worker); notification retention (30-day default, admin-configurable 1–365, persisted/audited, purge on `created_at`); single-admin bootstrap/recovery runbook (no second-admin assumption).
- [Owner workflow preference, 2026-11-17]: Do **not** create/run per-phase UAT during Stage 1 implementation. Generate the UAT file for each phase only after implementation of all Stage 1 phases is complete; the owner will then test them all in one dedicated session. A verify-work invocation before that trigger should be stopped, not executed. Existing `01-HUMAN-UAT.md` stays as the human-only record and is not resumed in the meantime.
- Roadmap: mandated subsystem sequencing (backend → frontend → integration → deployment), originally 8 phases; Phase 1.2 and Phase 3.1 were inserted on 2026-12-09; OpenAPI contract freeze at end of Phase 4 is the backend→frontend handoff gate
- Roadmap: user-journey requirements map to the phase delivering the majority of their substance (backend rules → backend phase; presentation → frontend phase); backend criteria verify via API/integration harness
- Roadmap: each backend phase delivers its own tests (unit/integration/API); browser E2E journeys are Phase 7's concern
- [Phase 01]: pnpm pinned to exactly pnpm@11.5.2 via Corepack 0.36.0; STACK.md 'pnpm 12' discrepancy recorded, not silently resolved — Verified in-environment 2026-11-16/17; a different pnpm major is an owner escalation, never an execution-time change (T-01-04).
- [Phase 01]: vitest@5.1.0 approved by owner after npmjs/GitHub/official-docs verification (2026-11-17); historical SUS flag retained — Blocking legitimacy gate was never auto-approved; install must stay pinned to 5.1.0 and be re-checked against registry metadata (T-01-02, T-01-SC).
- [Phase 01]: Owner selected staged-closure (2026-11-17) for merchant-obligation deletion: stop new sales, retain store/merchant/order records, restricted completion/refund only, anonymize when outstanding obligations resolved subject to legal retention; signed-in owner may request closure; exact states/authority/retention delegated to Plans 04/08 — Preserves D-07/D-08/D-09; no legal duration or state name invented
- [Phase 01]: Owner selected keyed-permanent-tombstone-local-first (2026-11-17): permanent keyed pseudonymous tombstone with no raw PII, local tombstone authoritative in same transaction as anonymization, Clerk revocation after/alongside with retry, fail closed on provider failure — Owner delegated choice as standard industry practice; no legal retention duration invented
- [Phase 01]: pnpm pinned to exactly 11.5.2 via Corepack with frozen-lockfile installs and dependency lifecycle scripts disabled (ignoreScripts) — supply-chain safety T-02-02/T-02-05; reproducible clean-clone install
- [Phase 01]: single Phase 1 test layout with a passing Vitest/Supertest baseline and no separate apps/api/test tree — one shared harness seam for all later backend plans
- [Phase 01]: Prisma 7.10.1 selected under D-10/D-11 bounded comparison; MikroORM met criteria but had no project-critical advantage, so no alternative ORM installed — Smaller Nest integration surface and conditional-update primitive; no dependency substitution
- [Phase 01]: CLI auto-discovers prisma7.config.ts in pinned 7.10.1; DIRECT_URL for migrations, pooled DATABASE_URL for runtime; no Prisma 6 directUrl field
- [Phase 01]: Lifecycle states designed in 01-04: users ACTIVE->CLOSURE_REQUESTED->CLOSURE_ACCEPTED->ANONYMIZED; stores ACTIVE->CLOSURE_REQUESTED->CLOSED; keyed HMAC tombstone only, no raw Clerk subject or invented retention period
- [Phase 01]: One global validation pipe and sanitized exception filter own the API request boundary; 5xx detail stays only in the server log — Structural correctness and no SQL/stack/provider leakage (T-05-01/02)
- [Phase 01]: Pino request logs use a whitelist serializer (requestId, userId when present, outcome, method, path-without-query, route) with redaction as defence in depth — No bearer tokens, cookies, secrets, bodies or profile values may enter logs
- [Phase 01]: apps/api/src/openapi.ts is the sole code-first OpenAPI assembler; Plan 07 extends it rather than adding a second document source — OpenAPI is the single contract source
- [Phase 01]: Readiness runs a bounded real Prisma query and fails closed with non-2xx SERVICE_UNAVAILABLE on rejection, timeout or malformed result; liveness stays process-only — Truthful dependency state without leaking connection details
- [Phase 01]: Pinned prisma CLI 7.10.1 is a runtime dependency so the container applies migrations via the single db:deploy entrypoint after dev deps are pruned — Migration-before-serving with one shared entrypoint and no second command
- [Phase 01]: Clerk verification uses the official @clerk/backend verifyToken with a networkless PEM key and explicit authorized parties; bearer-only transport, 401 auth failure vs 403 incomplete profile — No official NestJS Clerk SDK; claims must be networkless and authorized-party checked
- [Phase 01]: Race-safe local provisioning on unique Clerk subject; admin granted only on first create from a verified allowlisted email and never on later profile refresh — D-02/D-04: immutable external key and explicit capability changes only
- [Phase 01]: Global guard denies by default, bypasses only explicit IS_PUBLIC routes, and denies keyed-tombstoned subjects before any profile is read — D-06 and owner tombstone resolution: local state is authoritative
- [Phase 01]: Capability guard reads only Reflector metadata and the guard-resolved local user; customer is implicit baseline, only MERCHANT/ADMIN can be required, and a client cannot supply a role/owner field — T-07-01/T-07-05: frontend checks are never a security boundary
- [Phase 01]: GET /users/me returns only id/email/displayName/capabilities from a thin controller; null profile fields mean anonymized, and the Clerk subject/tombstone/audit never leave the boundary — T-07-04: minimal server-derived contract
- [Phase 01]: Private-resource fixtures put the resource id AND current local user id in one database predicate; foreign rows are non-disclosing 404, never fetched then rejected — T-07-02/D-06: ownership enforced in SQL
- [Phase 01]: openapi.ts remains the sole OpenAPI assembler with a deterministic gitignored baseline; @hey-api/openapi-ts 0.99.0 is recorded as the Phase 4 generator choice, not installed here — OpenAPI single source, Phase 1 document unfrozen
- [Phase 01]: Staged-closure states stay authenticated for restricted completion while only ANONYMIZED identities are denied locally — Owner resolution requires completion/refund access until obligations resolve; the keyed tombstone is checked before provisioning
- [Phase 01]: CI and local converge on one pnpm run verify:phase-01 gate; generate the Prisma client and run strict typecheck explicitly because pnpm install scripts are disabled — Clean committed snapshot must build and pass without local-only generated artifacts; vp check provides lint only
- [Phase 01]: Vite+ format debt is recorded in deferred-items.md, not mass-reformatted; the enforced check runs lint with strict typecheck as an explicit API step — Pre-existing formatting differences are out of scope for the integration-proof plan and touch owner-managed files
- [Phase ?]: [01.2-01] firebase-admin@14.5.1 + firebase-tools@15.37.0 exact pins owner-approved 2026-12-09 per ADR-016 age rule; nothing installed in Plan 01
- [Phase ?]: [01.2-02] Migration 0002 + FIREBASE_TOKEN_VERIFIER seam landed; interim legacy bridge until Plans 03/05/06
- [Phase ?]: [01.2-03] Explicit provisioning live: guard read-only (403 provisioning_required/email_not_verified), POST /users/me/provision 201 first/200 repeat race-safe behind checkRevoked+getUser; verify:phase-01 not green until Plans 05/06 rewrite lifecycle/acceptance suites (15 known interim failures)
- [Phase ?]: 01.2-04: BOOTSTRAP_ADMIN_EMAIL first-boot-only (count>0 early return); AdminAccount row sole admin authority; AdminAuthGuard attaches adminAccount only, checkRevoked fail-closed 503
- [Phase 01.2]: 01.2-05 local-first deletion: checkRevoked+getUser at service entry before tx (401 revoked / 503 unavailable); one post-commit sync attempt decides 204 ANONYMIZED vs 202 DELETION_PENDING; provider failure never rolls back
- [Phase 01.2]: 01.2-05 deletion sweep in-process (60s unref interval, single-flight, bootstrap drain, capped backoff+jitter, lease claim); handler local userId only; adapter+sweep in AuthModule; lifecycle 6 interim failures resolved, 9 acceptance remain for 06/07
- [Phase ?]: 01.2-06: emulator spec proves real Admin SDK (4/4 via emulators:exec); Clerk fully purged from runtime/config/tests, grep gate zero; acceptance behavioral rewrite remains Plan 07 (5 failures)
- [Phase ?]: 01.2-07: Firebase OpenAPI contract + acceptance role-matrix green
- [Phase ?]: 01.2-08: docs reconciled to shipped Firebase (Clerk historical, ADR-002 bootstrap-note addendum only, D-04 sequential exception recorded in GIT_WORKFLOW)
- [Phase 01.2]: 01.2-09 (gap closure HIGH-01 + MEDIUM-04): Compose ships NODE_ENV=development + emulator host (D-16); validateEnv normalized NODE_ENV comparison, service-account shape/project_id check, credential-required rule; verify gate boots Compose to /health/live
- [Phase 01.2]: 01.2-10 (gap closure HIGH-02 + MEDIUM-01/02/05): ordinary ADMIN capability retired at type/guard/DTO/data layers (migration 0003 deletes ADMIN rows + enum value); AdminAccount is the sole admin authority; one pg_advisory_xact_lock serializes bootstrap/last-admin mutations; bootstrap email only from injected validated AppConfig (D-11 inert semantics unchanged)
- [Phase 01.2]: 01.2-11 (gap closure HIGH-03 + MEDIUM-03): admin UID on DELETE /users/me gets deliberate 403 FORBIDDEN before any transaction/provider call (admins use Phase 6 flow, D-12); beginDeletion uses bounded 3-attempt whole-transaction P2002 retry (catch outside tx) resolving concurrent orphan deletions idempotently with exactly one transition event; CONFORMITY A3 recorded DISCHARGED via Plan 01.2-10

### Pending Todos

None yet.

### Blockers/Concerns

- **Backend host + card-on-file (RESOLVED 2026-12-08):** Render Free is the owner-approved backend host with Neon PostgreSQL and cron-job.org as the wake-up scheduler (ADR-013). The earlier Cloud Run/card-on-file escalation is closed; do not re-escalate.
- **Owner product decisions (RESOLVED):** in-app notifications are Stage 1 (NOTIF-01..05); email notifications remain v2 (NOTF-01..03); refund semantics for cancel-after-payment are reflected in Phase 3 criteria (ADR-010/019); reviews/ratings deferral is recorded in REQUIREMENTS.md Out of Scope.
- **Clerk×NestJS (SUPERSEDED 2026-12-08):** the Phase 1 thin guard around the official `@clerk/backend` verifier is historical; Phase 1.2 migrates token verification to the Firebase Admin SDK (ADR-001).
- **Version pins (from research):** Prisma exactly 7.10.1 and TypeScript 6.x selected; future client generator is `@hey-api/openapi-ts` exactly 0.99.0 (installed/generated in Phase 4, not Phase 1).
- **Package manager pin (verified 2026-11-16 in this environment):** `packageManager` = `pnpm@11.5.2`, provisioned by Corepack 0.36.0. `research/STACK.md` says "pnpm 12 workspaces" but PROJECT.md locks only "pnpm workspaces + Corepack `packageManager`" (no version), so the verified 11.5.2 pin is recorded in `DEPENDENCIES.md`; switching pnpm majors is an owner change and must be escalated, not adopted at execution time.
- **Research flags:** Phase 1 research is complete in `01-RESEARCH.md`; Phase 3 still needs focused commerce-correctness research; Phase 1.2 should re-verify Firebase Admin SDK + Firebase web client integration and Prisma migration details.
- **Research open questions (historical):** the 8 items in `01-RESEARCH.md` § Open Questions were annotated and then superseded by the owner resolutions of 2026-12-08; treat the section as history.
- **Phase 1 validation contract (historical):** `.planning/phases/01-platform-foundation-identity/01-VALIDATION.md` records the test framework, sampling rate, per-task verify map, Wave 0 gaps, and manual-only checks from Phase 1.
- **Phase 1 execution gates (historical):** the Plan 01-01 Vitest verdict and the Plan 01-03 owner decisions were resolved; Phase 1 completed 2026-11-17.

## Deferred Items

| Category | Item | Status | Deferred At |
|----------|------|--------|-------------|
| Milestone | Stage 2 (Hardened Monolith) — load testing/hardening | Separate follow-on milestone | 2026-11-16 |
| v2 | Email/push notification delivery and preferences (NOTF-01..03), fuzzy search (DISC-01), guest checkout (DISC-02) | Tracked in REQUIREMENTS.md v2 section; in-app notifications (NOTIF-01..05) are Stage 1, not deferred | 2026-11-16 |

## Session Continuity

Last session: 2026-12-09T09:45:45.936Z
Stopped at: Completed 01.2-11-PLAN.md
Resume file: None
