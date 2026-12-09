# ecom-v1 Architecture Baseline

**Status:** owner-approved architecture baseline (owner, 2026-12-08). Items still labelled **[PROPOSED]** are open design details; **[UNRESOLVED]** owner decisions are tracked in [`unresolved-decisions.md`](unresolved-decisions.md). No Phase 1 conformity audit or implementation plan is part of this baseline; the audit is Workstream A of Phase 1.2.
**Date:** 2026-12-05 (owner-approved 2026-12-08)
**Scope:** architecture discovery for the complete marketplace-lite application. No application code, schema, migration, dependency or deployment change is part of this baseline.

## How to read this baseline

Every material statement is labelled:

- **[CONFIRMED]** — an owner decision in the task brief or an accepted project requirement. Do not reopen it.
- **[PROPOSED]** — a technical recommendation in this baseline. It needs owner approval before it becomes binding.
- **[UNRESOLVED]** — a genuine owner decision or missing input; see [`unresolved-decisions.md`](unresolved-decisions.md).

The repository is the source of truth for what exists. This baseline describes the **target** architecture, not the current Phase 1 implementation. Where the two differ, the difference is recorded, not silently copied.

## Source-of-truth order

1. Confirmed decisions in the architecture task brief.
2. Accepted ecom-v1 decisions and requirements in this repository.
3. Mandatory ecom-v0 Stage 1 and Stage 2 requirements.
4. Verified current implementation behaviour (evidence, not proof of correctness).
5. Historical or deprecated material.

`master-document.md` and `.planning/PROJECT.md` remain useful product context. Older Clerk-era statements are superseded by the confirmed Firebase decision. Phase 1.1 is deprecated and is not an input.

## Confirmed direction

- **[CONFIRMED]** Firebase Authentication is the identity provider, starting with email/password. Neon PostgreSQL is the sole primary application database for deployed data; Docker PostgreSQL is approved for local development and testing (owner, 2026-12-08). Firestore is not used, and there is no dual-write between application databases.
- **[CONFIRMED]** There is one Firebase project. Administrators have separate Firebase user records and local `AdminAccount` authority; there is no email allowlist and no claims-based authority. Administrator sign-in is passwordless email-link, with no TOTP, MFA, SMS or recovery codes, and last-admin protection applies. Recovery is a fresh email link. For a single-admin arrangement the registered admin mailbox is the authentication boundary; if the sole administrator loses it, recovery requires out-of-band operator access to the Firebase project owner console and the database to provision a replacement admin identity. Where another active administrator exists, that administrator may provision the replacement instead (owner, 2026-12-08; U-02 resolved). Administrators remain a separate privileged category: no public signup, no ordinary-user escalation, no shared credentials, isolated from customer and merchant flows.
- **[CONFIRMED]** One root identity may own a Customer Account, a Merchant Account, or both. These are separate account contexts with separate account IDs, not separate credentials. A closed context is never reused: a new context gets a new ID.
- **[CONFIRMED]** A Merchant Account may own multiple Stores. A Store moves `ACTIVE → PAUSED → CLOSED` only, and `PAUSED → ACTIVE`; there is no direct `ACTIVE → CLOSED`. `CLOSED` is irreversible. A `PAUSED` Store accepts no new orders but its obligations remain resolvable. A Store cannot close while obligations are outstanding. Merchant Account closure requires every Store to be `CLOSED` and no obligations to remain, and performs no automatic cancellation, fulfilment or refund.
- **[CONFIRMED]** Customer Account closure is blocked while outstanding orders exist. It removes the Customer profile and address book but preserves order-owned delivery-address snapshots. Closing a context does not delete the root identity while another context remains. Closing the final context deletes the root Firebase identity. A later registration is a new lifecycle with a new identity and must not be reconnected by email.
- **[CONFIRMED]** Firebase deletion and PostgreSQL cannot be atomic. Local authorization must deny access immediately, even while an already-issued Firebase ID token is still valid. Provisioning is explicit and fail-closed; there is no permanent HMAC tombstone, and the pending-deletion record and provider UID are retained only until Firebase deletion is confirmed, with no email-based reconnection (owner, 2026-12-08). Session revocation is hybrid: local account-state checks on every protected request, Firebase revocation checks on admin routes and sensitive operations, and fail closed when a required privileged check is unavailable (owner, 2026-12-08; U-12 resolved).
- **[CONFIRMED]** Email verification is required before protected account usage; public browsing remains available (owner, 2026-12-08).
- **[CONFIRMED]** The mandatory ecom-v0 Stage 1 (Complete Monolith) and Stage 2 (Hardened Monolith) scope applies. The ecom-v1 requirements in `.planning/REQUIREMENTS.md` apply. Phase 1.1 is abandoned. Stage 2 is traced in `requirements-traceability.md`, not yet implemented.
- **[CONFIRMED]** Payment is a deterministic mock covering success, known failure, success-with-lost-response, and service unavailability. Unknown outcomes must remain visibly distinct from confirmed failures. Retry is capped at six payment attempts or 24 hours, whichever first, then evidence-backed audited manual review with no additional administrator powers; only a proven failure releases inventory, and the evidence standard plus customer/merchant/admin messaging are defined in ADR-010 (owner, 2026-12-08; U-07, U-15 and U-16 resolved).
- **[CONFIRMED]** Shopping is per Store: there is one persistent cart per Customer per Store, and each checkout creates one independent Order per Store with its own payment attempt and fulfilment. There is no combined multi-store checkout and no splitting of a single order. Shipping is charged per Store order: flat ₹40, free at or above a ₹500 (50000 paise) subtotal.
- **[CONFIRMED]** Carts are authenticated-customer-only. Adding to a cart never reserves stock. Checkout is `POST /api/v1/checkout` with `storeId` and an idempotency key in the body, and identity comes only from the session. Checkout revalidates price and availability and prevents oversell with an atomic conditional stock decrement. One placement operation per Customer across all Stores is enforced by a database-backed, atomic, expiring lease; the lease covers only the short-lived placement and an `UNKNOWN` payment does not retain it (owner, 2026-12-08; ADR-009, M6 resolved).
- **[CONFIRMED]** The product model stays simple. Product images come only from an admin-curated gallery of validated external free-stock URLs; merchants do not upload images or supply arbitrary URLs. There is no merchant approval queue. Gallery assets are deleted, not archived: a deleted image URL may leave product references unavailable, the frontend shows a "no image found" fallback, there is no automatic reassignment, and deletion is not prevented merely because products reference the asset (owner, 2026-12-08). A public Image Credits page is required (owner, 2026-12-08; U-17 resolved). A product has at most 8 images, with a selected thumbnail, no carousel, a see-more view, zoom, and a dedicated gallery route.
- **[CONFIRMED]** Money is stored as integer paise. Shipping is a flat ₹40 per Store order, free at or above a ₹500 (50000 paise) subtotal. Totals are backend-derived.
- **[CONFIRMED]** Render Free is the owner-approved backend host. The job scheduler is cron-job.org (authenticated POST with a secret custom header); it is a wake-up trigger, not the processor. There are two daily scheduler requests, the second 2–5 minutes after the first, alongside request-triggered reconciliation. Execution is best effort: both requests may fail and later runs recover, so no guaranteed execution is claimed (owner, 2026-12-08; U-08 and M4 resolved). Durable work stays in the existing backend's PostgreSQL job table.
- **[CONFIRMED]** The frontend UI stack is approved: Vercel Labs UI SDK and shadcn/ui are distinct approved tools, and the Google Chrome Modern Web Guidance skill is approved.
- **[CONFIRMED]** The dependency and supply-chain policy is approved as a starting direction: minimise dependencies, commit a lockfile, require a 7-day release age with security exceptions, forbid unapproved lifecycle scripts, check provenance and vulnerabilities, use isolated installs, and never run unreviewed `npx latest`. Node 24.22.2, npm 12.2.3 and pnpm 11.5.2 are the recorded toolchain versions. A Mermaid renderer must be pinned, security-reviewed and used only in an isolated diagram-generation environment, never as a runtime dependency (owner, 2026-12-08; ADR-016).
- **[CONFIRMED]** Versioning is per component: backend and frontend each follow independent Semantic Versioning, the API contract is versioned in the URL at `/api/v1`, the database schema version is the Prisma migration history, and releases are Git tags. There is no project-wide version counter (owner, 2026-12-08; ADR-017).
- **[CONFIRMED]** In-app notifications are in scope for Customers, Merchants and Administrators: in-app only, with no email, SMS, push or third-party provider (Firebase authentication emails are the only email), server-derived recipients, retry deduplication, and unread/read history with links to the relevant record (owner, 2026-12-08; ADR-018). Retention is a 30-day default, admin-configurable at runtime within 1–365 days, persisted in `system_settings` and audited (owner, 2026-12-09).
- **[CONFIRMED]** Backups and disaster recovery are explicitly out of scope: data loss is an accepted risk for this zero-spend portfolio project. Neon's PITR window and one manual snapshot are residual provider capabilities only, not a backup strategy or guarantee (owner, 2026-12-08; U-14 resolved).
- **[CONFIRMED]** Order delivery is recorded by the system from a carrier delivery event. Merchants cannot self-declare delivery, customers may confirm receipt or report an issue, and administrator corrections require evidence and an audit record (owner, 2026-12-08; U-05 resolved; ADR-019).

## Proposed architecture at a glance

- **[PROPOSED]** A modular monolith: one NestJS API and one Next.js App Router web application, backed by Neon PostgreSQL, Firebase Authentication, an in-process mock payment adapter, and a PostgreSQL-backed durable job table.
- **[CONFIRMED]** One Firebase project. Administrators are ordinary-project Firebase users with separate records and local `AdminAccount` authority. The API verifies the Firebase token, then checks the local admin authority; a customer token cannot authenticate an admin route and vice versa.
- **[PROPOSED]** PostgreSQL is authoritative for application authorization. Every authenticated request verifies the Firebase token, then loads local identity/account state and denies if the identity is deleted, suspended, pending deletion, or lacks the required account context.
- **[PROPOSED]** The API is REST under `/api/v1`, described by a single OpenAPI document and consumed through a generated client. The frontend is a client of that contract, not a second source of business rules.
- **[PROPOSED]** Background work uses a `jobs` table written in the same transaction as the business change. Workers claim with `FOR UPDATE SKIP LOCKED`, hold a lease, and complete idempotently. cron-job.org sends an authenticated POST with a secret custom header to a non-public dispatcher endpoint as a wake-up trigger, not as the processor; request-triggered reconciliation provides low latency. The endpoint acknowledges with `202`/`200`. There is no worker service, queue plugin or background module beyond the existing backend and its PostgreSQL jobs.
- **[PROPOSED]** Checkout uses two transaction boundaries around the external payment call: T1 creates the order, attempt, stock hold, idempotency record and resolve job; the gateway call happens outside any database transaction; T2 applies a guarded terminal transition. A timeout or lost response becomes `UNKNOWN`, never `FAILED`.
- **[CONFIRMED]** Shopping is per Store. Each Store checkout creates one independent Order with its own items, payment attempt and fulfilment; there is no combined checkout across Stores and no splitting of a single order. The merchant sees only its own Store's orders. Shipping is charged per Store order.
- **[CONFIRMED]** Zero-spend deployment: NestJS API on Render Free (Docker, no card), Next.js on Vercel Hobby, Neon Free PostgreSQL, Firebase Spark, cron-job.org scheduling. External images are linked, not stored.

## Domain model summary

```text
Identity 1--0..* CustomerAccount (at most one ACTIVE)
    |                     |
    |                     +--0..* Address
    |                     +--0..* Cart (one per Store; unique customer+store)
    |                     +--0..* Order (one per Store checkout)
    +--0..* MerchantAccount (at most one ACTIVE) 1--0..* Store 1--0..* Product 1--1 Inventory
                                              |
                                              +--0..* ProductImage (max 8) --> GalleryAsset (deleted, not archived)

Cart --> Store (one persistent cart per Customer per Store)
Order --> Store (one independent Order per Store checkout) 1--* OrderItem
Order 1--* PaymentAttempt 1--* PaymentEvent
Order 1--0..* Refund (at most one live/succeeded)
AdminAccount (same Firebase project, separate Firebase user; local authority)
CheckoutPlacementLease / CheckoutOperation (one active placement per Customer across Stores)
Notification (recipient_kind, recipient_id) --> CustomerAccount | MerchantAccount | AdminAccount
```

Key invariants:

- An Identity has at most one `ACTIVE` Customer Account and at most one `ACTIVE` Merchant Account. Closed contexts are retained; a new context gets a new UUID.
- `firebase_uid` is the only external identity key. Email is a mutable profile attribute, never an identity key. Re-registration after deletion is not linked by email.
- Every merchant-owned query is scoped by `merchant_account_id`; every customer-owned query by `customer_account_id`; a foreign resource is a non-disclosing 404.
- There is exactly one persistent Cart per (`customer_account_id`, `store_id`). Orders, order items and payment attempts are retained business records. They use `ON DELETE RESTRICT`; lifecycle operations archive or anonymize, never cascade-delete order history.
- A Store `CLOSED` transition stops new sales, retains products and orders, and leaves the merchant read-only history access (no order completion, refund or new sales). `PAUSED` also stops new orders. A Store cannot close with outstanding seller obligations, and a Merchant Account cannot close until every Store is `CLOSED` and no outstanding seller obligation exists.
- Stock is never negative. Checkout decrements conditionally in one transaction; only a proven failure restocks; an `UNKNOWN` outcome keeps the hold until reconciliation proves failure (owner, 2026-12-08: release only on proven failure, never merely a timeout; U-16 resolved).
- A payment attempt is `INITIATED`, `PENDING`, `SUCCEEDED`, `FAILED` or `UNKNOWN`. `UNKNOWN` is not failure. A retry with the same idempotency key returns the original attempt; a new attempt needs a new key. Inquiry stops at six payment attempts or 24 hours, whichever first, then evidence-backed audited manual review with no additional admin powers; the evidence standard and customer/merchant/admin messaging are defined in ADR-010 (owner, 2026-12-08; U-07 and U-15 resolved).
- Notifications are addressed only to server-derived recipients (`recipient_kind`, `recipient_id`), are deduplicated per recipient and event, and never cross tenant or principal boundaries. They are purged operational state, not business records; audit records remain the durable history.
- Privileged actions are audited with actor, action, resource and a non-PII detail payload. Audit records are append-only.

## Known discrepancies to resolve after approval

| # | Discrepancy | Current evidence | Baseline treatment |
|---|---|---|---|
| D1 | Phase 1 uses Clerk, not Firebase | `apps/api` depends on `@clerk/backend`; schema has `clerk_subject`; `docs/identity/clerk-integration.md` | Follow Firebase for the target. The identity deviation is reconciled in Phase 1.2 (Workstream A audit, Workstream B migration); do not modify code in this docs pass. |
| D2 | Requirements describe a single store per merchant | `MERC-01`/`MERC-02` use "their store"; current `Store.ownerUserId` has no merchant-account layer | Settled: a Merchant Account owns many Stores, and shopping/orders are per Store. Target uses Merchant Account → many Stores. |
| D3 | Requirements grant admin by email allowlist | `AUTH-05`, `ADMIN_EMAILS` bootstrap in Phase 1 docs | Settled: one Firebase project, separate admin Firebase user records and local `AdminAccount` authority; no allowlist and no claims authority. |
| D4 | Current deletion is user-level, not account-context-level | `DELETE /users/me` closes a User; `UserCapability` is additive | Target separates Customer and Merchant contexts and deletes the root identity only when the final context closes; a new context gets a new ID and is not reconnected by email. |
| D5 | Phase 1.1 is planned in GSD state but deprecated by the owner | `.planning/phases/01.1-*`, roadmap | Abandoned. Excluded from this baseline; do not audit or execute it. |
| D6 | Some project docs still call the project greenfield/Clerk-based | `PROJECT.md`, `master-document.md` | Reconciled where noted; `PROJECT.md` and `REQUIREMENTS.md` are being updated to the confirmed decisions. Where old Clerk-era text remains, treat it as historical evidence, not current design. |
| D7 | Current schema has one `Order.storeId` | `apps/api/prisma/schema.prisma` | Target creates one independent Order per Store checkout; the Order is the merchant's fulfilment unit. This is a migration concern for the audit, not implemented here. |

## Document map

| Document | Purpose |
|---|---|
| [`system-architecture.md`](system-architecture.md) | Components, boundaries, trust boundaries, request and job flows |
| [`domain-model.md`](domain-model.md) | Entities, relationships, constraints, transaction boundaries, retention |
| [`flows.md`](flows.md) | Registration, login, store lifecycle, checkout, payment, closure, jobs |
| [`security-reliability.md`](security-reliability.md) | Authorization, threats, idempotency, failure recovery, audit |
| [`operations-cost.md`](operations-cost.md) | Services, free-tier limits, deployment, cost and availability risks |
| [`unresolved-decisions.md`](unresolved-decisions.md) | Genuine owner decisions and missing inputs |
| [`requirements-traceability.md`](requirements-traceability.md) | Requirement-group trace to the target design |
| [`notifications.md`](notifications.md) | Notification model, retention and fan-out matrix; referenced by ADR-018 |
| [`phase-01-journeys.md`](phase-01-journeys.md) | Phase 1 journeys; historical implementation evidence |
| [`decisions/`](decisions/) | Architecture Decision Records |
| [`diagrams/`](diagrams/) | Mermaid sources and generated SVGs |

Decision reference: [`ADR-014`](decisions/ADR-014-product-catalogue-and-media.md) covers product catalogue and media presentation, [`ADR-015`](decisions/ADR-015-frontend-ui-stack.md) the frontend UI stack, [`ADR-016`](decisions/ADR-016-dependency-supply-chain-security.md) dependency and supply-chain security, [`ADR-017`](decisions/ADR-017-versioning-and-releases.md) versioning and releases, [`ADR-018`](decisions/ADR-018-in-app-notifications.md) in-app notifications, and [`ADR-019`](decisions/ADR-019-order-delivery-confirmation.md) order delivery confirmation. Consult [`decisions/`](decisions/) for the current set rather than assuming a fixed list.

## Diagram index

> **SVGs in sync.** The Mermaid renderer policy is approved (pinned,
> security-reviewed, isolated, and not a runtime dependency). All 12 SVGs have
> been regenerated from the current `.mmd` sources, so every rendered link below
> matches its source. Re-render whenever a source changes. Rendered with
> `@mermaid-js/mermaid-cli` 12.2.0 (Mermaid 12.2.x) in an isolated local
> environment, never as a runtime dependency.

| Diagram | Source | Rendered |
|---|---|---|
| System context | [`diagrams/system-context.mmd`](diagrams/system-context.mmd) | [`SVG`](diagrams/system-context.svg) |
| Containers | [`diagrams/container-architecture.mmd`](diagrams/container-architecture.mmd) | [`SVG`](diagrams/container-architecture.svg) |
| Entity relationships | [`diagrams/erd.mmd`](diagrams/erd.mmd) | [`SVG`](diagrams/erd.svg) |
| Identity lifecycle | [`diagrams/identity-lifecycle.mmd`](diagrams/identity-lifecycle.mmd) | [`SVG`](diagrams/identity-lifecycle.svg) |
| Store lifecycle | [`diagrams/store-lifecycle.mmd`](diagrams/store-lifecycle.mmd) | [`SVG`](diagrams/store-lifecycle.svg) |
| Order states | [`diagrams/order-state.mmd`](diagrams/order-state.mmd) | [`SVG`](diagrams/order-state.svg) |
| Payment attempt states | [`diagrams/payment-attempt-state.mmd`](diagrams/payment-attempt-state.mmd) | [`SVG`](diagrams/payment-attempt-state.svg) |
| Registration and login | [`diagrams/flow-registration-login.mmd`](diagrams/flow-registration-login.mmd) | [`SVG`](diagrams/flow-registration-login.svg) |
| Checkout success | [`diagrams/flow-checkout-success.mmd`](diagrams/flow-checkout-success.mmd) | [`SVG`](diagrams/flow-checkout-success.svg) |
| Payment unknown | [`diagrams/flow-payment-unknown.mmd`](diagrams/flow-payment-unknown.mmd) | [`SVG`](diagrams/flow-payment-unknown.svg) |
| Account closure | [`diagrams/flow-account-closure.mmd`](diagrams/flow-account-closure.mmd) | [`SVG`](diagrams/flow-account-closure.svg) |
| Background jobs | [`diagrams/flow-background-jobs.mmd`](diagrams/flow-background-jobs.mmd) | [`SVG`](diagrams/flow-background-jobs.svg) |

## External evidence

Free-tier limits and provider behaviour were checked against current official documentation on 2026-12-05. Limits change; re-verify before deployment.

- Firebase Auth: <https://firebase.google.com/docs/auth/limits>, <https://firebase.google.com/docs/auth/admin/verify-id-tokens>, <https://firebase.google.com/docs/auth/admin/manage-users>, <https://firebase.google.com/docs/auth/admin/manage-sessions>
- Firebase multi-tenancy: <https://cloud.google.com/identity-platform/docs/multi-tenancy>
- Identity Platform quotas and pricing: <https://cloud.google.com/identity-platform/quotas>, <https://cloud.google.com/identity-platform/pricing>
- Neon plans: <https://neon.com/docs/introduction/plans>
- Neon connection pooling: <https://neon.com/docs/connect/connection-pooling>
- PostgreSQL `SELECT` locking: <https://www.postgresql.org/docs/current/sql-select.html>
- PostgreSQL transaction isolation: <https://www.postgresql.org/docs/current/transaction-iso.html>
- Transactional outbox: <https://microservices.io/patterns/data/transactional-outbox.html>
- Stripe idempotency and error handling: <https://docs.stripe.com/api/idempotent_requests>, <https://docs.stripe.com/error-handling>
- AWS exponential backoff and jitter: <https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/>
- Render free tier: <https://render.com/docs/free>
- cron-job.org documentation: <https://docs.cron-job.org/>
- GitHub Actions schedule: <https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule>
