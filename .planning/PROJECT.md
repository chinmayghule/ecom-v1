# ecom-v1

## What This Is

A portfolio-scale, marketplace-lite e-commerce application where independent merchants offer products through a shared storefront. Customers discover products, maintain a persistent cart and complete a simulated-purchase journey; merchants self-onboard and run their own store, catalogue, inventory and seller-facing orders; platform administrators perform the minimum central oversight. It exists to demonstrate end-to-end engineering quality — design, build, test, deploy, operate and explain — not to become an enterprise marketplace.

## Core Value

A customer can discover a merchant's product, buy it through a safe, backend-enforced checkout (authoritative totals, validated inventory, deterministic mock payment with honest unknown-outcome handling), and the resulting order is correctly visible and actionable to the right merchant — with ownership and authorization enforced server-side throughout.

## Requirements

### Validated

(None yet — ship to validate)

### Active

- [ ] Customer registration/sign-in via Firebase Authentication with required display name (target provider; the Phase 1 implementation used Clerk as evidence only)
- [ ] Public storefront, catalogue, product details and basic discovery (search, sort, filter)
- [ ] Authenticated persistent customer cart (no guest carts, no merge)
- [ ] Checkout with backend-derived totals (items + ₹40 flat shipping, free ≥ ₹500) and deterministic mock payment
- [ ] Customer order confirmation, history and details
- [ ] Self-service merchant onboarding, store profile and basic store management
- [ ] Merchant product CRUD: create, edit, publish, archive; images chosen from the admin-curated gallery
- [ ] Admin-curated image gallery: admin-only CRUD of validated free stock image URLs with category/tags metadata; merchants select (multiple) images; ~200 seeded; entries are **deleted** (not archived/soft-deactivated) — a deleted URL may leave product references unavailable, the frontend shows a "no image found" fallback, there is no automatic reassignment and deletion is not blocked by product references
- [ ] In-app notifications for Customers, Merchants and Admins: in-app only (no email/SMS/push provider), with unread/read state, history, deep links, dedupe and correct recipients
- [ ] Checkout placement concurrency: one placement operation per Customer across Stores, enforced by a database-backed expiring lease
- [ ] Independent backend/frontend SemVer with `/api/v1` URL versioning and Git release tags
- [ ] Best-effort background scheduler with an admin background-processes dashboard
- [ ] Merchant basic inventory management for own products
- [ ] Seller-facing order management with backend-enforced permissions and allowed actions
- [ ] Minimum platform-admin capability: oversight of users, merchants, category configuration and order operations
- [ ] Server-side validation, resource-ownership enforcement and data-integrity protections
- [ ] Automated tests for business rules, API behaviour and end-to-end journeys
- [ ] Docker/Docker Compose local development; repeatable CI/CD (GitHub Actions)
- [ ] Pino structured logging, health visibility, OpenAPI contract + generated client
- [ ] Starlight documentation site; seed/demo data with reviewer-friendly journey walkthrough

### Out of Scope

- Stage 2–5 work (load testing/hardening, microservices, mobile, advanced ops) — separate milestones; Stage 2 planned after Stage 1 ships
- Fuzzy search — deferred, not abandoned (basic search only in v1)
- Guest carts and cart merging — excluded by master document
- Real payment processing or any real card data — forbidden; mock payment must never represent simulated outcomes as real processing
- Product variants / configurable products — keep product model simple
- Merchant image uploads or dedicated image storage — validated external URLs only
- Manual merchant approval queue — onboarding is self-service
- Enterprise admin/moderation/trust-and-safety platform — minimum admin capability only
- Storybook — deferred, not a Stage 1 requirement
- Better Stack hosted observability — conditional only; include solely if a verified zero-spend cap is possible, otherwise local Pino observability

## Context

- Greenfield: repository is deliberately unscaffolded (docs only). No apps, packages, manifests or CI exist yet.
- `master-document.md` and this file capture project context at different levels of detail. Both can become stale; if they disagree or conflict with verified behaviour, consult the owner and update the affected records rather than assuming one automatically wins.
- `ecom-v0` (github.com/chinmayghule/ecom-v0) is historical context only — do not copy its stack (pnpm/Biome/Lefthook/NestJS 11/TypeORM).
- Stage terminology: **Stage** = long-term deliverable in the master document (this project's Stage 1 = "Complete Monolith"); **GSD phase** = implementation-sized unit in `.planning/`. Never conflate the numbering.
- Implementation sequencing is mandated: **backend → frontend → integration → deployment** (revised 2026-11-16 by owner decision). Backend planning must still model customer and merchant journeys so API contracts serve their real consumers.
- Discovery decisions (Section 7 of master document) were resolved with the owner on 2026-11-16 — see Key Decisions.
- Three user groups with distinct journeys: customers, self-service merchants, minimum platform admins. A person may be a customer first and later activate merchant capabilities; admin privileges are separate.

## Constraints

- **Tech stack**: TypeScript; Next.js 16 + React frontend; NestJS 12 backend; PostgreSQL; monorepo with web, API and only justified shared packages — accepted direction, verify versions during research, do not silently override
- **Identity**: Firebase Authentication is the target identity provider (the Phase 1 implementation used Clerk as evidence only); no custom passwords, JWT issuance or refresh-token systems; application-owned authorization in the NestJS backend (frontend guards are not a security boundary)
- **API contract**: OpenAPI as source of truth with generated client code where appropriate
- **Toolchain**: Vite+ as unified toolchain (format/lint/test orchestration/git hooks); no overlapping tools without concrete reason; does not replace Next.js/NestJS build systems
- **Testing**: Vitest, Supertest, React Testing Library, Playwright (current preferred directions, verify fit)
- **Hosting**: Frontend on Vercel (provider hostname, no custom domain); backend + hosted PostgreSQL provider not yet selected — must satisfy zero-spend; maintain local/demo fallback
- **Budget**: Zero-spend — no paid subscriptions, domains, unavoidable charges or auto-overages without explicit owner approval; verify provider terms before adoption
- **Data protection**: Backups, offsite storage, retention policies and disaster recovery are explicitly out of scope; data loss is an accepted risk for this zero-spend portfolio project with no production data (owner 2026-12-08). Neon's 6 h PITR plus one manual snapshot are the only residual protection.
- **Observability**: Pino structured logs mandatory; Better Stack only within verified free-tier zero-spend boundary
- **Architecture**: Practical modular monolith first; no microservices, brokers, Kubernetes or extra deployment layers without a justified optional-stage objective
- **Correctness**: Backend authority for authz, ownership and purchase totals; safe failure behaviour (timeout ≠ payment failure); no speculative scale; no silent scope expansion

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Roadmap covers Stage 1 only; Stage 2 = follow-on milestone | Keep phases certain; Stage 2 is measurement on a working system | — Pending |
| Admin bootstrap via env-configured email list | Clerk has no app roles; backend grants admin on first sign-in of matching verified email; simple, auditable | — **Superseded 2026-12-08** by the Firebase architecture baseline; see note below |
| Local user provisioned on first sign-in from verified Clerk session | No public webhook endpoint needed; deletion anonymizes profile, keeps orders for integrity | — **Superseded 2026-12-08** by the Firebase architecture baseline; see note below |
| Admin-managed category list; one category per product | Simple filtering, no merchant-invented taxonomies | — Pending |
| Products self-publish (reactive takedown only) | No approval queue in initial experience per master document | — Pending |
| No inventory reservation; stock validated at checkout; atomic conditional decrement prevents oversell | Master doc: cart never reserves; simplest correct inventory behaviour | — Pending |
| Order lifecycle: PENDING_PAYMENT → PAID → SHIPPED → DELIVERED, plus CANCELLED and PAYMENT_FAILED; customer/admin cancel until shipped; merchant marks shipped | Minimum correct, demonstrable lifecycle | — Pending |
| Shipping: flat ₹40 per order, free at ≥ ₹500; currency INR, money stored as integer paise | Owner-specified; backend derives totals | — Pending |
| Mock-payment unknown outcome: idempotency key + inquiry endpoint over attempt ledger; same-key retry reuses original attempt | Distinguishes unknown from failed; repeatable scenarios | — Pending |
| Account deletion anonymizes personal data; orders retained with anonymized buyer reference | Merchant/admin order history stays consistent | — Pending |
| Image gallery module (added 2026-11-16, refines master doc "validated external image URLs"): admin-only CRUD of curated free stock image URLs (~200 seeded, name/category/tags metadata); merchants pick (multiple) product images from the gallery — no uploads, no arbitrary URLs; admin delete **removes the entry** (no archive/soft-deactivate) | Centralizes validation, prevents arbitrary merchant URLs, handles image-deletion edge case | **Updated 2026-12-08:** a deleted URL may leave product references unavailable; the frontend shows a "no image found" fallback; there is no automatic reassignment and deletion is not blocked by product references (see ADR-008) |
| Node/pnpm isolation: pnpm workspaces as package manager; Node version pinned via `.nvmrc` + `engines` + Corepack `packageManager` field; Docker images pin the same Node version; no bun as runtime | Mature monorepo default for Next.js + NestJS; version isolation across local/CI/Docker; bun adds ecosystem friction for no needed benefit | — Pending |
| Account-deletion lifecycle for a user who owns a store or has outstanding obligations (owner resolution 2026-11-17) | Owner escalation of D-07..D-09: destructive deletion would strand in-flight orders/refunds and break retained-order/audit integrity | **Owner resolution (2026-11-17): `staged-closure`** — stop new sales when closure is accepted; retain store, merchant and order records; permit only restricted completion/refund actions; anonymize personal data only when outstanding obligations are resolved (D-08), subject to legally required retention. The signed-in account owner may request closure. Exact state names, closure authorization/reopen rules and retention periods are explicitly delegated to Plans 01-04/01-08; no legal duration or state name is invented. |
| Tombstone form/retention and Clerk provider-revocation boundary (owner resolution 2026-11-17) | Networkless Clerk token verification cannot prove live session state and a copied bearer token can stay valid until expiry; the owner explicitly delegated the choice as standard industry practice | **Owner resolution (2026-11-17): `keyed-permanent-tombstone-local-first`** — a permanent/indefinite keyed pseudonymous deny marker (e.g. HMAC of the Clerk external subject with a server-side secret); no raw Clerk subject, email or other raw identifier retained; irreversible and unreadable to identify the person. The local tombstone is written in the same local transaction as anonymization and is authoritative, denying re-provisioning immediately; Clerk provider revocation is attempted after/alongside with retry. **Fail closed:** a failed provider revocation leaves the person locked out locally, is surfaced and retried, and never restores local access. No legal retention duration was supplied or invented. **Superseded 2026-12-08** by the Firebase architecture baseline (no permanent HMAC tombstone; a temporary pending-deletion record only) — see note below. |

**Owner resolution provenance (2026-11-17):** the two rows above are the owner's explicit answers to the Plan 01-03 blocking checkpoints (Task 1 `staged-closure`; Task 2 `keyed-permanent-tombstone-local-first`). D-09 and the 01-CONTEXT.md "Agent discretion" note delegate exact lifecycle states, closure authorization/reopen rules and retention periods to downstream design; no legal retention period or state name was supplied, so none is recorded. D-01 through D-11 remain unchanged. These records bind identity-lifecycle implementation in Plans 01-04/01-06/01-07/01-08 and are not general product policy.

> **Superseded (2026-12-08):** the "Admin bootstrap via env-configured email list", "Local user provisioned on first sign-in from verified Clerk session" and "Tombstone form/retention and Clerk provider-revocation boundary" rows above describe the Clerk era and are not current. The Firebase architecture baseline (`docs/architecture/README.md`) and `docs/architecture/unresolved-decisions.md` supersede them: admin authority is a local `AdminAccount` with a separate Firebase user record; provisioning is explicit and fail-closed (no auto-provision on `GET /me`); and there is no permanent HMAC tombstone, only a temporary pending-deletion record retained until Firebase deletion is confirmed.

### Architecture baseline decisions (owner 2026-12-08)

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Order delivery actor (U-05) | A self-interested party should not control a terminal state; carrier evidence is the primary source | **System/simulated carrier confirms delivery** (authoritative `SHIPPED → DELIVERED`); the merchant cannot self-declare delivery; the customer may confirm receipt or report an issue as separate records that never un-deliver the order; admin corrections require evidence and an audit record (see ADR-019) |
| In-app notification module | Users need order/account events without a paid messaging provider; keeps zero-spend | In-app notifications only for Customers, Merchants and Admins: unread/read state, history, deep links, dedupe and correct recipients. No email/SMS/push or third-party provider (Firebase auth emails excepted). No v1 requirement ID assigned yet. |
| Checkout placement concurrency (M6) | Concurrent placements could double-create orders or double-charge a Customer; a long-held lock would block a Customer whose payment is `UNKNOWN` | `POST /api/v1/checkout` with `storeId` + idempotency key; identity only from the verified session; **one placement operation per Customer across all Stores** via a DB-backed, atomic, expiring lease; released after the order and initial payment attempt are durably recorded or placement definitively fails; an `UNKNOWN` payment does not retain it; persisted operation state prevents duplicates |
| Versioning and releases (ADR-017) | Components deploy separately; one project-wide counter would be meaningless | Independent SemVer for backend (`apps/api`) and frontend (`apps/web`); public API versioned in the URL under `/api/v1`; database version is the Prisma migration head; project releases are annotated Git tags with no root version counter |
| Background scheduler and admin dashboard (ADR-011) | Render Free sleeps and no paid queue or worker is affordable | Best-effort execution (not guaranteed) via durable PostgreSQL jobs and a cron-job.org wake-up (two daily requests, the second 2–5 minutes later) against the existing backend; no separate worker; the admin console has a background-processes dashboard (scheduler status, trigger history, queue health, filterable jobs, redacted detail, audited manual trigger/retry) |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-12-08 — reconciled with the owner-approved architecture baseline (Firebase target, gallery deletion, in-app notifications, checkout placement lease, independent versioning, best-effort background scheduler, delivery confirmation).*
