# Roadmap: ecom-v1 (Stage 1 — Complete Monolith)

> **Identity note (2026-12-08, updated 2026-12-09):** The confirmed target identity provider is Firebase Authentication, not Clerk. Phase 1's Clerk implementation is kept below as historical record only and is migrated to Firebase by **Phase 1.2 (INSERTED)**. Remaining Clerk references in Phase 1 are historical, not prescriptions. See `docs/architecture/README.md` and `docs/architecture/unresolved-decisions.md`.

## Overview

This roadmap delivers Stage 1 of the marketplace-lite e-commerce application: a complete transaction loop where customers discover and buy merchant products through a safe, backend-enforced checkout, merchants self-onboard and run their stores from an admin-curated image gallery, and platform admins hold minimum central oversight — with authorization, ownership and money handled server-side throughout. Phases follow the mandated subsystem sequence: **backend first** (Phases 1–4, ending in the OpenAPI contract freeze + generated client as the handoff gate), then **frontend** (Phases 5–6, built only against the frozen contract), then **integration/E2E** (Phase 7), then **deployment/release** (Phase 8). Stage 2 (Hardened Monolith) is a separate follow-on milestone and is out of scope here.

**Mapping convention:** each requirement is mapped to the phase that delivers the majority of its substance. Backend-enforced rules (money, inventory, authorization, state machines, idempotency) map to the backend phase that implements and tests them; actor-facing requirements whose remaining substance is presentation (storefront browsing, dashboards, labels) map to the frontend phase. Backend-phase success criteria are verified through the API/integration-test harness (the web UI arrives later); frontend/journey modelling in Phase 1 ensures the API contracts serve their real consumers.

**Test-during-subsystem expectation:** every backend phase delivers its own automated tests (unit, integration, API — including cross-tenant and role-matrix suites from the first merchant resources onward). Browser E2E journey tests are the explicit concern of Phase 7, after both subsystems exist.

## Phases

**Phase Numbering:**
- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

- [x] **Phase 1: Platform Foundation & Identity** - Runnable monorepo + Docker/CI foundation; verified Clerk sessions become local users with server-enforced roles and account lifecycle (completed 2026-11-17; Clerk implementation is historical, migrated by Phase 1.2)
- [x] **Phase 1.2 (INSERTED): Baseline Reconciliation & Firebase Migration** - Merge the docs baseline, audit code conformity, and migrate the Phase 1 Clerk identity subsystem to Firebase Authentication while keeping backend-enforced authorization and account lifecycle (completed 2026-12-09)
- [ ] **Phase 2: Gallery, Stores & Catalogue (Backend)** - Image gallery, merchant self-onboarding, product/inventory management and category governance at the API level
- [ ] **Phase 3: Cart, Checkout, Payments & Orders (Backend)** - The transaction core: persistent carts, backend-authoritative totals, atomic inventory, deterministic mock payment, order lifecycle
- [ ] **Phase 3.1 (INSERTED): In-App Notifications (Backend)** - Principal-scoped persistent inbox, deduplicated server-derived creation, durable fan-out and retention for Customers, Merchants and Admins
- [ ] **Phase 4: Admin Backend & Contract Freeze** - Minimum platform-admin APIs; OpenAPI contract frozen and typed client generated as the backend→frontend handoff gate
- [ ] **Phase 5: Customer Storefront (Frontend)** - Complete customer buying journey in the UI against the frozen contract
- [ ] **Phase 6: Seller & Admin Dashboards (Frontend)** - Merchant dashboard and admin console UIs against the frozen contract
- [ ] **Phase 7: Integration & E2E Journeys** - Playwright journey verification of customer/merchant/admin flows; full suite green in CI
- [ ] **Phase 8: Deployment & Release** - Zero-spend hosting with persistent data, seeded demo, deployed smoke test, docs and reviewer walkthrough

## Phase Details

### Phase 1: Platform Foundation & Identity
**Goal**: A runnable, CI-tested monorepo where a verified Clerk session becomes a local application user with the right role, and every endpoint already enforces validation, authorization and ownership server-side
**Depends on**: Nothing (first phase)
**Requirements**: AUTH-01, AUTH-02, AUTH-03, AUTH-04, AUTH-05, AUTH-06, OPS-01, OPS-03, OPS-05
**Success Criteria** (what must be TRUE):
  1. A fresh clone runs the entire local environment with one Docker Compose command (API + PostgreSQL); the health endpoint responds and every request emits Pino structured logs; a push triggers a green GitHub Actions pipeline (lint/typecheck/test).
  2. A visitor can register through Clerk with email and a required display name, and their first verified sign-in provisions a local application user with no webhook endpoint involved.
  3. A user remains signed in across browser sessions and can sign out; a verified email matching the admin env-configured list is granted the platform-admin role on first sign-in.
  4. A user can delete their account; personal profile data is anonymized while order records are retained with an anonymized buyer reference.
  5. Every API endpoint rejects unauthenticated/invalid requests and denies access to other users' resources — enforced server-side and proven by cross-user and role-matrix tests.
**Plans**: 9 plans

Plans:
- [x] 01-01-PLAN.md — Verify the SUS Vitest dependency before any install
- [x] 01-02-PLAN.md — Create the pinned pnpm/Vite+ workspace, NestJS API, and test harness
- [x] 01-03-PLAN.md — Resolve account-deletion, merchant-closure, tombstone, and Clerk-revocation policy
- [x] 01-04-PLAN.md — Establish the Prisma schema, migration, and database runtime foundation
- [x] 01-05-PLAN.md — Add global validation, Pino logging, health probes, and Docker Compose
- [x] 01-06-PLAN.md — Verify Clerk sessions and provision race-safe local users with capabilities
- [x] 01-07-PLAN.md — Enforce capabilities/ownership and define the Clerk profile/session contract
- [x] 01-08-PLAN.md — Implement owner-approved account deletion, merchant closure, and provider revocation
- [x] 01-09-PLAN.md — Add CI, phase acceptance tests, journey contracts, and clean-snapshot verification

Notes:
- Toolchain decision: pnpm workspaces + Node pinned via `.nvmrc` + `engines` + Corepack `packageManager`; Docker images pin the same Node version (see PROJECT.md Key Decisions). Verify exact Node version against NestJS 12's ≥22.12 requirement at planning; pin exact package versions per STACK.md (Prisma 7.10.1, TS 6.x, @hey-api/openapi-ts 0.99.0).
- Package-manager pin (verified in this environment on 2026-11-16): `packageManager` = `pnpm@11.5.2`, provisioned by Corepack 0.36.0. `research/STACK.md`'s "pnpm 12 workspaces" line is research-level prose, not an owner-locked version — PROJECT.md locks only "pnpm workspaces + Corepack `packageManager`". A different pnpm major is an owner change and is escalated at execution time, never adopted silently.
- Per-phase validation contract: `.planning/phases/01-platform-foundation-identity/01-VALIDATION.md` (framework, sampling rate, per-task verify map, Wave 0 gaps, manual-only checks).
- Backend phases verify Clerk-facing criteria through the API integration harness (Clerk test sessions); the web app wires the Clerk UI in Phase 5.
- **Journey modelling (mandated):** this phase documents the customer, merchant and admin journeys and maps them to planned API endpoints, so all later contracts serve their real consumers. The highest-risk phase-specific research areas per SUMMARY.md: Clerk×NestJS guard design (no official SDK — re-verify at planning), Prisma 7.10.1 pinning + pooled/direct URL setup, TS 6.x pin.
- Gallery seed data design starts here only as schema capacity; the gallery module itself is Phase 2. Phase 1 scope for this item is exactly one foundation table (`gallery_assets`) able to hold the later ~200 curated free-stock image records with source URL, name, category, tags, and a soft-deactivation marker (Plan 01-04), plus a scope statement in the journey contract (Plan 01-09). No gallery module, gallery API, admin gallery CRUD, ~200-image seed pipeline, merchant picker, or product-image behaviour is built in Phase 1.
- Clerk-facing criteria are proven through the API integration harness and the documented Clerk configuration contract. Browser sign-up/sign-in/session-persistence/sign-out are **not** browser-verified in Phase 1 — the browser UI is Phase 5 — and are recorded as manual-only checks in `01-VALIDATION.md`.
- **Superseded identity note (2026-12-08, updated 2026-12-09):** the forward-looking Clerk statements in the notes above (backend verification through Clerk test sessions, Clerk UI wiring in Phase 5, Clerk×NestJS guard design) are superseded. Firebase Authentication is the target provider; Phase 1's Clerk delivery remains historical evidence only and is migrated by **Phase 1.2** below. Future backend phases verify Firebase ID-token criteria through the API integration harness, and the web app wires Firebase client sign-in in Phase 5.

### Phase 1.2 (INSERTED): Baseline Reconciliation & Firebase Migration

**Goal**: Establish a clean, owner-approved baseline and migrate the identity subsystem to Firebase Authentication. **Gate 0** merges this documentation baseline branch. **Workstream A** audits `apps/api` and `apps/web` for conformity with the approved baseline and fixes identity/admin deviations. **Workstream B** migrates identity to Firebase (AUTH-01..06) while keeping the NestJS backend as the authorization authority and preserving the Phase 1 security guarantees (fail-closed provisioning, ownership enforcement, separate admin authority, account lifecycle).

**Depends on**: Phase 1 (existing identity module, guards, Prisma schema and test harness)

**Requirements**: AUTH-01, AUTH-02, AUTH-03, AUTH-04, AUTH-05, AUTH-06

**Success Criteria** (what must be TRUE):
  1. **Gate 0:** the documentation baseline branch is merged (owner-approved) before implementation work begins.
  2. **Workstream A:** a code-conformity audit of `apps/api` and `apps/web` against the approved architecture baseline is complete; identity/admin deviations are fixed in this phase, and unrelated deviations (for example gallery soft-deactivation) are recorded as out of scope for their own phases.
  3. The API verifies Firebase ID tokens with the Firebase Admin SDK and the web client uses the Firebase web SDK; no Clerk dependency remains in runtime code, configuration or tests.
  4. The Prisma identity model uses `firebase_uid` as the only external identity key; the old HMAC tombstone/tombstone-secret model is removed in favour of a temporary pending-deletion record; existing identity rows are migrated.
  5. Explicit, fail-closed provisioning creates local identities only from a verified Firebase identity (no auto-provision on `GET /me`, no webhooks); a pending-deletion identity cannot be re-provisioned.
  6. Administrators are separate Firebase user records authorized by a local `AdminAccount` (no email allowlist, no claims authority); admin sign-in is passwordless email-link with last-admin protection and a documented single-admin recovery runbook.
  7. Account deletion denies local access first, retains a pending-deletion record and provider UID only until Firebase deletion is confirmed, attempts provider cleanup after the local commit with durable retry, and never restores access on provider failure; orphan Firebase identities are not automatically deleted.
  8. Hybrid session revocation is enforced: local account-state checks on every protected request, Firebase revocation checks on admin routes and sensitive operations, fail closed when a required privileged check is unavailable.
  9. API integration and role-matrix tests prove customer, merchant and admin authentication/authorization under Firebase, including cross-tenant denial; the OpenAPI contract and generated client reflect the new auth surface.

**Plans**: 11 plans (8 original + 3 gap-closure plans 09–11 from VERIFICATION.md; sequential per D-04 — one PR per plan, <1,000 lines each; Gate 0 satisfied per D-01, no web client per D-03/Phase 5)

Plans:
- [x] 01.2-01-PLAN.md — Workstream A conformity report (A1–A13, baseline 410430a) + blocking owner approval of firebase-admin@14.5.1 / firebase-tools exact pins (D-15, D-19)
- [x] 01.2-02-PLAN.md — Install approved pins; Prisma `0002` migration (firebase_uid, AdminAccount, PendingDeletion, D-10 trigger, drop Clerk/tombstone) + db:test proof; FIREBASE_TOKEN_VERIFIER seam + env swap (D-17, D-10, D-16)
- [x] 01.2-03-PLAN.md — Read-only guard (no auto-provisioning), locked 401/403 codes, explicit POST /users/me/provision (D-06, D-07, AUTH-01/04)
- [x] 01.2-04-PLAN.md — AdminAccount bootstrap-only env seed, AdminAuthGuard principal separation, last-admin guard; fixture routes only (D-11, D-12, AUTH-05)
- [x] 01.2-05-PLAN.md — Local-first deletion (204/202), orphan placeholder, durable 60s pending-deletion sweep (D-05, D-13, AUTH-06)
- [x] 01.2-06-PLAN.md — Firebase Auth emulator spec (real Admin SDK) in verify gate; purge Clerk from runtime/config/Compose/CI/tests (D-14, D-16)
- [x] 01.2-07-PLAN.md — OpenAPI Firebase contract + deterministic baseline; role-matrix/acceptance completion (D-20, AUTH-01..06)
- [x] 01.2-08-PLAN.md — Docs slice: identity/ops docs to Firebase, Clerk historical, ADR-002 bootstrap addendum, GIT_WORKFLOW 1.2 exception (D-21, D-04)
- [x] 01.2-09-PLAN.md — Gap closure (HIGH-01 + MEDIUM-04): Compose boots (NODE_ENV=development), fail-closed env validation, Compose-boot smoke in verify gate
- [x] 01.2-10-PLAN.md — Gap closure (HIGH-02 + MEDIUM-01/02/05): remove ordinary ADMIN capability everywhere (migration 0003), advisory-lock bootstrap/last-admin, AppConfig bootstrap email
- [x] 01.2-11-PLAN.md — Gap closure (HIGH-03 + MEDIUM-03 + SC2/A3): admin-UID DELETE 403, P2002-retry orphan deletion, CONFORMITY A3 discharge note

Notes:
- **Gate 0.** The documentation baseline branch (`experiment/gsd-reconciliation-2026-12-09`) is merged before any Workstream work starts.
- **Workstream A scope.** Audit only against the approved architecture baseline. Fix identity/admin deviations (for example the Clerk-era identity shape or admin allowlist/claims). Gallery soft-deactivation and other non-identity deviations are out of scope here and belong to their own phases.
- **Workstream B scope.** The Firebase migration of AUTH-01..06: admin email-link authentication, Prisma schema and data migration, hybrid revocation, the pending-deletion lifecycle, tests and the OpenAPI/client.
- **Local Firebase.** Local development and Compose use the Firebase Authentication emulator (see [`docs/operations/local-development.md`](../operations/local-development.md)).
- **Existing Clerk usage is replaced, not rewritten as history.** Phase 1 added `@clerk/backend`, a Clerk guard and a Clerk test-session harness; Phase 1's completed plans and records stay visible as historical evidence, while Phase 1.2 removes Clerk from runtime code, configuration and tests.
- **Prisma identity fields and tombstone model.** `users.clerk_subject`, the `IdentityTombstone` model, `TOMBSTONE_SECRET` and the old HMAC permanent-tombstone design are replaced. The owner resolved (2026-12-08, U-18) that there is **no permanent HMAC tombstone**: a temporary pending-deletion record and the provider UID are retained only until Firebase deletion is confirmed, then the UID is cleared, with no email-based reconnection. The earlier `staged-closure` and `keyed-permanent-tombstone-local-first` resolutions remain visible history in PROJECT.md but are superseded for identity.
- **Providers and clients.** Use the Firebase Admin SDK in the API (`verifyIdToken`, `checkRevoked` where required, user management/deletion) and the Firebase web client in `apps/web`.
- **Schema migration.** Add `firebase_uid` as the unique external identity key, remove the tombstone model and secret, add the pending-deletion record, and migrate any existing rows (map or retire Clerk subjects deliberately; do not silently drop identity data).
- **Hybrid session-revocation policy (U-12).** Local account-state checks on every protected request; Firebase revocation checks on admin routes and sensitive operations; fail closed when a required privileged check is unavailable.
- **Admin authentication.** Passwordless email-link sign-in with a separate `AdminAccount` row and last-admin protection (U-02, ADR-002). Admin authority is local, never an allowlist or a claim.
- **Identity lifecycle.** Explicit, fail-closed provisioning; local denial while provider deletion is pending; durable provider-deletion retry; **no automatic orphan-identity deletion** (M7) and an authenticated deletion path for identities that never provisioned.
- **Customer and admin auth.** Cover both ordinary customer/merchant identity and the isolated administrator principal; an ordinary identity is never an `AdminAccount`.
- **Data migration.** Migrate existing local users, capabilities and lifecycle records; verify counts and preserve order/integrity references before dropping Clerk fields.
- **Env/config changes.** Remove Clerk keys and `TOMBSTONE_SECRET`; add Firebase project configuration, Admin SDK service account (secret-managed), and web client configuration; update `.env.example`, Docker Compose, CI and docs.
- **API integration and role-matrix tests.** Exercise valid/invalid/expired/revoked tokens, unverified email, pending deletion, closed/suspended contexts, admin vs ordinary tokens in both directions, and cross-tenant denial.
- **OpenAPI/client impact.** Update the code-first OpenAPI document and regenerate the typed client; the auth scheme changes from the Clerk-era contract to Firebase bearer ID tokens.
- **Docs updates.** Reconcile `docs/identity/*`, `docs/architecture/*` references and the Phase 1 validation notes; Clerk-era statements become historical.

### Phase 01.1: Account lifecycle: durable provider revocation and truthful closure states (ABANDONED)

**Status:** ABANDONED by owner decision 2026-12-06 — historical record only; excluded from the active execution sequence. Planning files are retained on disk as historical records; no plan below is to be executed.

**Goal:** Harden the already-built, locked Phase-1 identity lifecycle so what the system claims matches what it actually does, with no re-opened owner decision, no invented lifecycle state, no invented legal retention, no new product capability, and no irreversible change. Two facets: (1) **durable provider revocation** — Clerk `users.deleteUser(sub)` revocation after/alongside the local commit is made durable via a no-new-dependency scheduled background sweep with automatic indefinite retry (increasing waits + jitter, capped max wait, no hard cap), fail-closed, truthfully recorded, idempotent + concurrency-safe, local keyed tombstone authoritative (provider failure never rolls back or restores); (2) **truthful closure states** — persisted `CLOSURE_REQUESTED`/`CLOSURE_ACCEPTED`→`ANONYMIZED` person + `CLOSURE_REQUESTED`→`CLOSED` store, anonymization only when no outstanding obligations; direct `ACTIVE->ANONYMIZED` no-obligation preserved + staged `CLOSURE_REQUESTED->CLOSURE_ACCEPTED->ANONYMIZED` with obligation re-check inside the same transaction + no early anonymization + no stranding, `OBLIGATIONS_RESOLVED` + `PROVIDER_REVOCATION_ATTEMPTED` truthful append-only events, no synthetic events, truthful `204/202/409/401` + repeat `401`, no unreachable repeat, owned stores closed, `CAPABILITY_REVOKED` only when removed. Plus (3) canonical **architecture records** (ADRs in `docs/architecture-records/`, no GSD↔docs duplication, codebase remapped) and (4) **`TOMBSTONE_SECRET` hardening** (committed-placeholder rejection + `NODE_ENV=production` + trimmed + no production-with-local-dev-defaults; CONCERNS + user instruction). Canonical Phase-1.1 decisions in `01.1-CONTEXT.md`; requirements TBD (not invented); no new requirement; no adjacent hardening; no reopen; no Phase-3 order wiring (only callable seam + `OBLIGATIONS_RESOLVED`).
**Requirements**: TBD
**Depends on:** Phase 1
**Plans:** 5 plans

**Wave 1** *(parallel; no shared files)*
- [ABANDONED] 01.1-01-PLAN.md — `TOMBSTONE_SECRET` hardening (trim; repo-placeholder denylist; `NODE_ENV=production`; compose/`.env.example`/CI/verify/test fixtures; `env.validation.spec.ts`) [CONCERNS + user instruction]
- [ABANDONED] 01.1-02-PLAN.md — `checkpoint:decision`: surface locked conflicts C-1 raw `sub` durable retention vs no-raw; C-2/C-3 store `CLOSED`; no-new-dep sweep; no-raw-PII; not silently resolved

**Wave 2** *(blocked on Wave 1 / checkpoint)*
- [ABANDONED] 01.1-03-PLAN.md — truthful closure states + truthful append-only audit + obligation re-check inside tx + no early anonymization + owned stores closed + `CAPABILITY_REVOKED` gating + `OBLIGATIONS_RESOLVED` + `finalizeClosureIfUnblocked` seam + remove unreachable repeat + truthful `204/202/409/401` + repeat `401` + reconciled Swagger/DTO (D-CL/D-AU/D-FT; known bugs) `depends_on 01.1-02`

**Wave 3** *(blocked on Wave 1–2)*
- [ABANDONED] 01.1-04-PLAN.md — durable provider revocation: no-new-dep scheduled shared sweep; indefinite capped-jitter retry; user-not-found retryable; sanitized `PROVIDER_REVOCATION_ATTEMPTED`+terminal events; `REVOKED` terminal; concurrency no-double; additive `0002` migration; drives closure finalization; `depends_on 01.1-02, 01.1-03`

**Wave 4** *(blocked on Wave 3)*
- [ABANDONED] 01.1-05-PLAN.md — canonical ADRs `docs/architecture-records/` + remap + no-duplication; truthful `account-deletion.md`/`clerk-integration.md`; correct stale `01-REVIEW` IN-01/IN-02/IN-03; `01.1-SOURCE-AUDIT.md` (D-AR + D-AU-05) `depends_on 01.1-03, 01.1-04`

**Cross-cutting constraints:** no invented lifecycle state/event/requirement; no invented legal retention; no raw Clerk subject/email/PII in tombstone/audit/profile/logs; no provider raw message/secret; sanitized stable codes; append-only; fail-closed; local keyed tombstone authoritative; no provider webhook added; no reopen; no new capability; no irreversible change; no adjacent hardening; `TOMBSTONE_SECRET` immutable + hardened; **no new package**; additive non-breaking schema only; `@clerk/backend@3.29.0`; Prisma 7.10.1 + PostgreSQL 17; NestJS 12.5.0; Vitest 5.1.0; no `sleep`; nothing in-memory for correctness; nothing event-only; no synthetic events; no `[ASSUMED]`/`[SUS]`/`[SLOP]`. Locked conflicts C-1/C-2/C-3 surfaced (not silently resolved); C-4 `IN-02` deferred; C-5 `WWW-Authenticate` noted. Phase-3 order wiring deferred.

### Phase 2: Gallery, Stores & Catalogue
**Goal**: The supply side works at the API level: the admin-curated image gallery exists and is seeded, merchants self-onboard and manage their own catalogue and inventory from it with server-enforced ownership, categories are admin-governed, and the public catalogue is queryable
**Depends on**: Phase 1
**Requirements**: GALL-01, GALL-02, GALL-03, GALL-04, GALL-05, MERC-01, MERC-02, MERC-03, MERC-04, MERC-05, MERC-08, ADMN-03, ADMN-04
**Success Criteria** (what must be TRUE):
  1. A signed-in user can self-onboard as a merchant with no manual approval and edit their store profile; another merchant's store/products/orders are inaccessible server-side (not-found/denied, never leaked).
  2. A merchant can create, edit, publish and archive products, choosing images only from the admin-curated gallery (arbitrary external URLs are rejected), and manage stock levels for their own products.
  3. An admin can add and edit gallery images using validated free-stock-image URLs with name, category and tags; admin deletion **removes the record** (hard delete — no archive or soft-deactivation), products referencing a deleted image show a "no image found" fallback, and deletion is not blocked by product references; the admin can view and filter the gallery by category, tags and name.
  4. The gallery is seeded with ~200 curated free stock image URLs covering common product types (e.g. shirts, trousers, skirts, smartphones).
  5. The admin manages the category list that gates product creation (one category per product) and can reactively unpublish a merchant product; the public catalogue API exposes published products with text search, category filter, sorting and stock availability.
**Plans**: TBD (est. 4–5 plans: gallery module + validation; seed pipeline for ~200 images; merchant onboarding + store profile; product CRUD/publish/archive/inventory with gallery-scoped images; categories + admin takedown + public catalogue API + cross-tenant test suite)

Notes:
- Gallery backend comes **before** product CRUD inside this phase — products reference gallery records, so the dependency order within the phase is gallery → products.
- Products self-publish (reactive takedown only) per owner decision; no approval queue.
- Delivered here as API scope (consumed by Phase 5's storefront): public catalogue query endpoints (browse, search, filter, sort, availability).
- Cross-tenant fixture suites (merchant A vs merchant B) start in this phase and remain the norm.

### Phase 3: Cart, Checkout, Payments & Orders
**Goal**: The purchase boundary is correct and safe: persistent authenticated carts, backend-authoritative totals, atomic inventory decrement, deterministic mock payment with honest unknown-outcome handling, and a backend-enforced order lifecycle with seller-scoped order operations
**Depends on**: Phase 2 (gallery + stores + catalogue must exist; checkout validates their data)
**Requirements**: CART-01, CART-02, CART-03, CART-04, CHCK-01, CHCK-02, CHCK-03, CHCK-04, CHCK-05, CHCK-06, CHCK-07, ORDR-05, CATL-08
**Success Criteria** (what must be TRUE):
  1. An authenticated customer's cart persists across browser sessions; items can be added, updated and removed; there are no guest carts; adding never reserves stock; the cart reflects current server-side prices and availability.
  2. Checkout derives totals entirely server-side (item totals + ₹40 flat shipping, free at ≥ ₹500, money stored as integer paise) and revalidates availability at the checkout boundary — unpublished or out-of-stock products cannot be purchased.
  3. Oversell is impossible: an atomic conditional stock decrement commits with the order, proven by concurrent-checkout tests (zero oversell under parallel attempts).
  4. The mock gateway reproduces four deterministic scenarios (success; known failure; success-but-response-lost; unavailable); an unknown outcome leaves the order PENDING_PAYMENT — visibly distinct from failure — and reconciles via the payment-inquiry endpoint over the attempt ledger; same-key retries reuse the original attempt (no double charge); confirmed failures mark PAYMENT_FAILED and restock; cancelling a PAID order before shipment records a simulated refund on the ledger.
  5. The order state machine (PENDING_PAYMENT → PAID → SHIPPED → DELIVERED, plus CANCELLED and PAYMENT_FAILED) is backend-enforced with invalid transitions rejected; merchants can view and manage only orders containing their store's items and can mark their orders shipped.
**Plans**: TBD (est. 4–5 plans: cart module; payments port + mock adapter + attempt ledger + inquiry; CheckoutService transaction (totals → decrement → order TX with purchase-time snapshots); order state machine + customer/seller/admin order endpoints + cancellation/refund/restock; race, idempotency and scenario-matrix test suites)

Notes:
- **Highest-risk phase** — the four commerce-correctness pitfalls (client-trusted totals, oversell race, non-idempotent retries, timeout-as-failure) are designed in here, not hardened later. Needs `--research-phase` per research flags.
- The `PaymentsGateway` port is defined so a real provider later is an adapter swap; the mock adapter is modeled as if external (own ledger, latency, inquiry).
- Delivered here as API scope (presented by Phase 5/6 UIs): customer order endpoints, seller order management, admin order views. The UI never displays client-submitted totals as authoritative.

### Phase 3.1 (INSERTED): In-App Notifications (Backend)

**Goal**: Deliver the in-app notification backend: a principal-scoped persistent inbox with reliable, deduplicated, server-derived creation for Customers, Merchants and Administrators, bounded fan-out through the durable job system, and retention/closure purge.

**Depends on**: Phase 3 (order/payment/refund events exist; large fan-out reuses the durable PostgreSQL job mechanism, adding only the `NOTIFICATION_FANOUT` handler)

**Requirements**: NOTIF-01, NOTIF-02, NOTIF-03, NOTIF-05

**Success Criteria** (what must be TRUE):
  1. Notifications are persisted per principal with unread/read state, history, deep links, dismiss, and a principal-scoped API that derives the recipient from the session and never accepts a client-supplied recipient.
  2. Creation is idempotent (unique recipient + dedupe key) with server-derived recipients; small fan-out is written in the business transaction and large fan-out goes through a durable `NOTIFICATION_FANOUT` job.
  3. Meaningful events are covered and correctly addressed: order/payment/refund, store lifecycle, gallery deletion with the affected-product count, and admin operational/dead-letter alerts; no cross-tenant or cross-principal leakage.
  4. Retention/purge runs from the admin-configurable setting (30-day default, 1–365 bounds, persisted in `system_settings` and audited on change) and notifications are deleted when the account context closes; the module adds no email/SMS/push provider and no extra infrastructure.

**Plans**: TBD (est. 3–4 plans: notifications table/module + principal-scoped read API; creation service + dedupe + transactional small fan-out; `NOTIFICATION_FANOUT` job + event-coverage matrix; retention setting + admin settings API + `NOTIFICATION_PURGE` + closure deletion + tests)

Notes:
- **UI is not built here.** The shared inbox UI (NOTIF-04) is presentation scope, delivered in **Phase 5** (customer storefront) and **Phase 6** (merchant dashboard and admin console). This phase delivers the API and the generated-client surface they consume.
- Delivery means the row becomes visible through the read API. There is no real-time push, email, SMS or third-party provider (ADR-018); Firebase authentication emails remain the only email.
- Recipients are always server-derived (`recipient_kind`, `recipient_id`); admin notifications use `AdminAccount` only and never resolve through an ordinary identity.
- Notifications are operational/UI state, not business records: bounded retention (30-day default, admin-configurable 1–365 at runtime, persisted and audited), purge, and deletion on account-context closure; `audit_events` remains the durable record of privileged actions.
- The admin-only retention settings API (`GET`/`PATCH /api/v1/admin/settings`) is delivered here; the admin console UI for it is Phase 6. Inbox routes are `/notifications` on the storefront and merchant surfaces and `/admin/notifications` in the admin console (Phase 5/6 presentation).
- Large fan-out (for example a gallery asset referenced by many merchants, or an all-admin operational alert) is a durable job written in the same transaction as the business change; the worker re-resolves recipients and inserts idempotently.

### Phase 4: Admin Backend & Contract Freeze
**Goal**: Minimum platform administration is available over privileged APIs, and the frozen OpenAPI contract with a generated typed client becomes the backend→frontend handoff gate
**Depends on**: Phase 3.1 (admin endpoints orchestrate the finished domain services; the contract freeze covers every backend phase)
**Requirements**: ADMN-01, ADMN-02, ADMN-05, ADMN-06, OPS-02
**Success Criteria** (what must be TRUE):
  1. An admin can view and manage users and merchants/stores through privileged endpoints.
  2. An admin can view and manage order operations across all stores.
  3. Every admin endpoint requires the backend-enforced platform-admin role — non-admins are denied everywhere (role-matrix tests prove it; nothing is frontend-only).
  4. The complete OpenAPI contract is emitted as the single source of truth, the typed frontend client is generated from it, and the contract is frozen — CI fails on drift — closing the backend→frontend handoff gate.
  5. An admin can read and change the notification-retention setting (default 30 days, bounds 1–365) through an admin-only validated API; every change is audited with the old and new values.
**Plans**: TBD (est. 3–4 plans: admin module (users, merchants, orders) over domain services; admin authorization hardening + role-matrix suite; admin settings (notification retention) API + audit; OpenAPI emission + client generation + drift CI job; backend test-suite completion + journey/contract walkthrough doc against the frozen contract)

Notes:
- Admin is thin orchestration over existing domain services — no parallel business logic.
- This phase's completion is the **handoff gate**: no substantial frontend work starts before the contract is frozen and the client generated.
- The notification endpoints delivered in Phase 3.1 are part of the frozen contract; the generated client covers the inbox API consumed by Phases 5 and 6.

### Phase 5: Customer Storefront
**Goal**: Customers can complete the entire buying journey through the storefront UI, built against the frozen contract and generated client
**Depends on**: Phase 4 (frozen OpenAPI contract + generated client)
**Requirements**: CATL-01, CATL-02, CATL-03, CATL-04, CATL-05, CATL-06, CATL-07, ORDR-01, ORDR-02, ORDR-03, ORDR-04, GALL-08, OPS-09, NOTIF-04
**Success Criteria** (what must be TRUE):
  1. A visitor can browse the public storefront, open product detail pages (description, all selected gallery images, price, merchant, availability), search by text, filter by the admin-managed category list, sort listings, and see current stock status.
  2. The storefront provides terms and privacy static placeholder pages.
  3. After successful payment the customer sees an order confirmation; they can view their order history and order details retaining purchase-time information (items, quantities, unit prices, merchant, totals, shipping) and can cancel any order until it ships.
  4. Products referencing a deleted gallery image render the "no image found" fallback without breaking product pages, carts or orders.
  5. The checkout journey is complete in the UI: cart management, server-derived totals display, idempotent checkout submission, the mock payment path clearly labelled as simulation (collecting no real card data, never presenting simulated outcomes as real processing), and unknown payment outcomes shown distinctly from confirmed failures.
  6. The customer storefront provides the shared in-app notification inbox for the Customer principal: unread badge, list/filter, deep links, mark one/all read and dismiss (NOTIF-04).
**Plans**: TBD (est. 4–5 plans: web app shell + Firebase client wiring + generated client integration; catalogue/browse/PDP/search/filter/sort pages; cart + checkout UI with honest payment states; order confirmation/history/details/cancel; multi-image display + deleted-image fallback + customer notification inbox)
**UI hint**: yes

Notes:
- Builds only against the frozen contract via the generated client — no speculative endpoints; auth header injection follows the contract's bearer transport.
- Firebase client sign-in UI (AUTH-01..03 presentation) is wired here; the identity subsystem was delivered in Phase 1 and migrated to Firebase in Phase 1.2.
- Cart and checkout UI present capabilities whose substance shipped in Phase 3 (CART-*/CHCK-*); this phase makes them observable to the customer.
- The notification inbox consumes the Phase 3.1 API; the customer inbox route is `/notifications`, with presentation shared across surfaces and surface-specific link resolution.

### Phase 6: Seller & Admin Dashboards
**Goal**: Merchants and admins can run their side of the marketplace through dashboard UIs, built against the frozen contract and generated client
**Depends on**: Phase 4 (frozen contract); can proceed in parallel with Phase 5 once the gate passes
**Requirements**: GALL-06, GALL-07, MERC-06, MERC-07, NOTIF-04
**Success Criteria** (what must be TRUE):
  1. A signed-in customer can activate a store from the UI and manage their store profile, products (create/edit/publish/archive) and inventory from the merchant dashboard.
  2. A merchant can pick multiple product images from the admin-curated gallery via a picker filtered by category/tags/name — with no upload option and no arbitrary URL entry — and customers then see all selected images on the product page.
  3. A merchant can view and manage their store's orders from the dashboard — and only those orders — and mark orders shipped, with meaningful errors explaining disallowed actions.
  4. The admin console UI lets an admin manage users, merchants/stores, categories, gallery metadata, order operations and the notification-retention setting; frontend route guards are UX only (the backend remains the security boundary).
  5. The merchant workspace and the admin console each provide the shared in-app notification inbox for their principal (Merchant and Admin respectively), with unread badge, list/filter, deep links, mark one/all read and dismiss, and no cross-principal visibility (NOTIF-04).
**Plans**: TBD (est. 3–4 plans: merchant onboarding + store/product/inventory UI; gallery picker + multi-select flow; seller order management UI; admin console UI + shared notification inbox on both surfaces)
**UI hint**: yes

Notes:
- Gallery CRUD UI consumes the Phase 2 admin gallery API; the picker is merchant-facing per the gallery decision (no uploads, no arbitrary URLs).
- Seller order management UI consumes the Phase 3 seller order endpoints.
- The notification inbox consumes the Phase 3.1 API on both the merchant and admin surfaces; the admin inbox is a separate principal and never reuses an ordinary session. Inbox routes are `/notifications` (merchant workspace) and `/admin/notifications` (admin console); exact sub-routes may be finalised in the Phase 5/6 plans.

### Phase 7: Integration & E2E Journeys
**Goal**: The integrated system's important journeys are proven end-to-end by automated browser tests, with the full suite (unit, integration, API, E2E) green in CI
**Depends on**: Phase 5 and Phase 6 (both subsystems complete)
**Requirements**: OPS-04
**Success Criteria** (what must be TRUE):
  1. Playwright journeys cover the customer purchase loop end-to-end (browse → cart → checkout → confirmation → history) including all four mock-payment scenarios and the unknown-outcome retry path.
  2. Merchant and admin journeys are verified end-to-end: onboard → publish a product with gallery images → receive an order → mark shipped; admin manages users, merchants, categories and orders.
  3. Cross-role and cross-tenant negative journeys pass: merchant A cannot reach merchant B's orders/products through the UI; non-admins cannot use admin surfaces.
  4. The generated client regenerates from the frozen contract in CI with drift detection failing the build, and the full automated suite (Vitest, Supertest, React Testing Library, Playwright) is green in CI.
  5. Notification journeys are covered: a meaningful event creates an in-app notification, the unread badge updates, read/dismiss/deep-link work on all three surfaces, and a principal cannot see another principal's notifications.
**Plans**: TBD (est. 3–4 plans: E2E harness (storage-state auth, per-worker fixtures); customer journey specs incl. payment scenario matrix; merchant/admin journey specs + negative cross-tenant specs + notification journeys; CI suite integration + drift job)

Notes:
- Backend phases each delivered their own tests; this phase adds the cross-subsystem journey layer — no new backend features here except fixes the journeys expose.
- Notification journey coverage spans the customer, merchant and admin inboxes and the correct-recipient isolation between them.

### Phase 8: Deployment & Release
**Goal**: The system is deployed under the zero-spend constraint with persistent data, a deployed smoke test, seeded demo content, documentation and a reviewer-friendly walkthrough
**Depends on**: Phase 7 (the integrated system is proven before it ships)
**Requirements**: OPS-06, OPS-07, OPS-08
**Success Criteria** (what must be TRUE):
  1. The app is deployed — frontend on Vercel (provider hostname), backend on Render Free with Neon PostgreSQL (owner-approved, ADR-013) under the zero-spend constraint, with the local Docker Compose demo fallback intact, and a deployed smoke test of the Firebase ID-token bearer handoff passes.
  2. Seed/demo data loads the complete demo (including the ~200-image gallery seed) and a reviewer-friendly walkthrough guides the important application journeys.
  3. A Starlight documentation site covers setup, architecture, API behaviour and key decisions.
  4. A complete purchase journey works against the deployed environment with backend-enforced correctness intact (totals, inventory, ownership), documented with provider limits/cold-start/spend-boundary notes.
**Plans**: TBD (est. 3–4 plans: deploy pipeline (Vercel + Neon + Render Free per ADR-013); deployed smoke test + DEPLOYMENT.md limits table; seed-as-runbook + reviewer walkthrough; Starlight docs site)

Notes:
- **Resolved (owner, 2026-12-08):** backend host is **Render Free** with **Neon** PostgreSQL and **cron-job.org** as the wake-up scheduler (ADR-013). Re-verify free-tier limits before deployment. The earlier Cloud Run/card-on-file escalation is closed; `DEPLOYMENT.md` remains provider-specific but must record the approved providers and their limits.
- Neon CU-hour math (scale-to-zero, no keep-alive pings) and lazy inquiry-based payment reconciliation design belong here.
- Backups and disaster recovery are explicitly out of scope: data loss is an accepted risk; Neon's 6 h PITR plus one manual snapshot are the only residual protection (ADR-013).

## Progress

**Execution Order:**
1 → 1.2 → 2 → 3 → 3.1 → 4 → 5 (∥ 6) → 7 → 8
(Phase 01.1 is abandoned and excluded.)

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Platform Foundation & Identity | 9/9 | Complete   | 2026-11-17 |
| 1.2. Baseline Reconciliation & Firebase Migration (INSERTED) | 11/11 | Complete   | 2026-12-09 |
| 2. Gallery, Stores & Catalogue | 0/TBD | Not started | - |
| 3. Cart, Checkout, Payments & Orders | 0/TBD | Not started | - |
| 3.1. In-App Notifications (Backend) (INSERTED) | 0/TBD | Not started | - |
| 4. Admin Backend & Contract Freeze | 0/TBD | Not started | - |
| 5. Customer Storefront | 0/TBD | Not started | - |
| 6. Seller & Admin Dashboards | 0/TBD | Not started | - |
| 7. Integration & E2E Journeys | 0/TBD | Not started | - |
| 8. Deployment & Release | 0/TBD | Not started | - |

---

*Roadmap created: 2026-11-16 (Stage 1 only; Stage 2 = separate follow-on milestone)*
*Last updated: 2026-12-09 — inserted Phase 1.2 (Firebase migration) and Phase 3.1 (in-app notifications); replaced active Clerk prescriptions; gallery deletion; Render Free resolved.*
