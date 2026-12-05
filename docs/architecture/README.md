# ecom-v1 Architecture Baseline

**Status:** proposed for owner review. This baseline is not approved, and no Phase 1 conformity audit or implementation planning has started.
**Date:** 2026-12-05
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

- **[CONFIRMED]** Firebase Authentication is the identity provider, starting with email/password. PostgreSQL is the sole primary application database. Firestore is not used, and there is no dual-write between application databases.
- **[CONFIRMED]** One root identity may own a Customer Account, a Merchant Account, or both. These are separate account contexts with separate account IDs, not separate credentials.
- **[CONFIRMED]** A Merchant Account may own multiple Stores. A Store is `ACTIVE`, `PAUSED` or `CLOSED`; `CLOSED` is irreversible. Merchant Account closure requires no `ACTIVE` Store and no outstanding seller obligations, and performs no automatic cancellation, fulfilment or refund.
- **[CONFIRMED]** Customer Account closure is blocked while outstanding orders exist. It removes the Customer profile and address book but preserves order-owned delivery-address snapshots. Closing a context does not delete the root identity while another context remains. Closing the final context deletes the root Firebase identity. A later registration is a new lifecycle with a new identity and must not be reconnected by email.
- **[CONFIRMED]** Firebase deletion and PostgreSQL cannot be atomic. Local authorization must deny access immediately, even while an already-issued Firebase ID token is still valid.
- **[CONFIRMED]** Administrators are a separate privileged category: no public signup, no ordinary-user escalation, no shared credentials, isolated from customer and merchant flows.
- **[CONFIRMED]** The mandatory ecom-v0 Stage 1 (Complete Monolith) and Stage 2 (Hardened Monolith) scope applies. The ecom-v1 requirements in `.planning/REQUIREMENTS.md` apply. Phase 1.1 is abandoned. Stage 2 is traced in `requirements-traceability.md`, not yet implemented.
- **[CONFIRMED]** Payment is a deterministic mock covering success, known failure, success-with-lost-response, and service unavailability. Unknown outcomes must remain visibly distinct from confirmed failures.
- **[CONFIRMED]** Carts are authenticated-customer-only. Adding to a cart never reserves stock. Checkout revalidates price and availability and prevents oversell with an atomic conditional stock decrement.
- **[CONFIRMED]** The product model stays simple. Product images come only from an admin-curated gallery of validated external free-stock URLs; merchants do not upload images or supply arbitrary URLs. There is no merchant approval queue.
- **[CONFIRMED]** Money is stored as integer paise. Shipping is a flat ₹40, free at or above a ₹500 (50000 paise) subtotal. Totals are backend-derived.

## Proposed architecture at a glance

- **[PROPOSED]** A modular monolith: one NestJS API and one Next.js App Router web application, backed by Neon PostgreSQL, Firebase Authentication, an in-process mock payment adapter, and a PostgreSQL-backed durable job table.
- **[PROPOSED]** Two Firebase projects: one for ordinary identities and one for administrators. The API verifies each token against the matching project; an ordinary token cannot authenticate an admin route and vice versa.
- **[PROPOSED]** PostgreSQL is authoritative for application authorization. Every authenticated request verifies the Firebase token, then loads local identity/account state and denies if the identity is deleted, suspended, tombstoned, or lacks the required account context.
- **[PROPOSED]** The API is REST under `/api/v1`, described by a single OpenAPI document and consumed through a generated client. The frontend is a client of that contract, not a second source of business rules.
- **[PROPOSED]** Background work uses a `jobs` table written in the same transaction as the business change. Workers claim with `FOR UPDATE SKIP LOCKED`, hold a lease, and complete idempotently. A Neon Function schedule trigger invokes a Neon Function that sends an HMAC-authenticated heartbeat to a non-public dispatcher endpoint as a safety net; request-triggered reconciliation provides low latency. No always-on worker, in-memory queue, or paid queue is required.
- **[PROPOSED]** Checkout uses two transaction boundaries around the external payment call: T1 creates the order, attempt, stock hold, idempotency record and resolve job; the gateway call happens outside any database transaction; T2 applies a guarded terminal transition. A timeout or lost response becomes `UNKNOWN`, never `FAILED`.
- **[PROPOSED]** One order may contain items from multiple Stores. Each Store gets an `order_store_fulfilment` row; the merchant sees only its own items and fulfilment. Payment is one charge for the order.
- **[PROPOSED, U-08]** Zero-spend deployment: NestJS API on Render Free (Docker, no card), Next.js on Vercel Hobby, Neon Free PostgreSQL, Firebase Spark. External images are linked, not stored. The API host is not approved; `master-document.md` says not to assume Render.

## Domain model summary

```text
Identity 1--0..* CustomerAccount (at most one ACTIVE) 1--0..1 Cart
    |                     |
    |                     +--0..* Address
    |                     +--0..* Order
    +--0..* MerchantAccount (at most one ACTIVE) 1--0..* Store 1--0..* Product 1--1 Inventory
                                              |
                                              +--0..* ProductImage --> GalleryAsset
Order 1--* OrderItem --> Store
Order 1--* OrderStoreFulfilment --> Store
Order 1--* PaymentAttempt 1--* PaymentEvent
Order 1--0..* Refund (at most one live/succeeded)
AdminAccount (separate Firebase project, no Identity link)
```

Key invariants:

- An Identity has at most one `ACTIVE` Customer Account and at most one `ACTIVE` Merchant Account. Closed contexts are retained; a new context gets a new UUID.
- `firebase_uid` is the only external identity key. Email is a mutable profile attribute, never an identity key. Re-registration after deletion is not linked by email.
- Every merchant-owned query is scoped by `merchant_account_id`; every customer-owned query by `customer_account_id`; a foreign resource is a non-disclosing 404.
- Orders, order items, fulfilments and payment attempts are retained business records. They use `ON DELETE RESTRICT`; lifecycle operations archive or anonymize, never cascade-delete order history.
- A Store `CLOSED` transition stops new sales but retains products and orders and allows restricted order completion. A Merchant Account cannot close while an `ACTIVE` Store or an outstanding seller obligation exists.
- Stock is never negative. Checkout decrements conditionally in one transaction; a known failure restocks; an `UNKNOWN` outcome keeps the hold until reconciliation.
- A payment attempt is `INITIATED`, `PENDING`, `SUCCEEDED`, `FAILED` or `UNKNOWN`. `UNKNOWN` is not failure. A retry with the same idempotency key returns the original attempt; a new attempt needs a new key.
- Privileged actions are audited with actor, action, resource and a non-PII detail payload. Audit records are append-only.

## Known discrepancies to resolve after approval

| # | Discrepancy | Current evidence | Baseline treatment |
|---|---|---|---|
| D1 | Phase 1 uses Clerk, not Firebase | `apps/api` depends on `@clerk/backend`; schema has `clerk_subject`; `docs/identity/clerk-integration.md` | Follow Firebase for the target. Record as a Phase 1 conformity deviation; do not modify code now. |
| D2 | Requirements describe a single store per merchant | `MERC-01`/`MERC-02` use "their store"; current `Store.ownerUserId` has no merchant-account layer | Confirmed multi-store decision supersedes the wording. Target uses Merchant Account → many Stores. |
| D3 | Requirements grant admin by email allowlist | `AUTH-05`, `ADMIN_EMAILS` bootstrap in Phase 1 docs | Confirmed isolated-admin decision supersedes. Admin is provisioned in a separate Firebase project; no allowlist escalation. |
| D4 | Current deletion is user-level, not account-context-level | `DELETE /users/me` closes a User; `UserCapability` is additive | Target separates Customer and Merchant contexts and deletes the root identity only when the final context closes. |
| D5 | Phase 1.1 is planned in GSD state but deprecated by the owner | `.planning/phases/01.1-*`, roadmap | Excluded from this baseline. Recommend retiring it explicitly in GSD; do not audit or execute it. |
| D6 | Some project docs still call the project greenfield/Clerk-based | `PROJECT.md`, `master-document.md` | Treat as stale where they conflict with the confirmed decisions; update only after owner approval. |
| D7 | Current schema has one `Order.storeId` | `apps/api/prisma/schema.prisma` | Target order supports multi-store items with per-store fulfilments; this is a migration concern for the audit, not implemented here. |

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
| [`decisions/`](decisions/) | Architecture Decision Records |
| [`diagrams/`](diagrams/) | Mermaid sources and generated SVGs |

## Diagram index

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
- Neon Functions and triggers: <https://neon.com/docs/compute/functions/triggers/overview>
- Neon connection pooling: <https://neon.com/docs/connect/connection-pooling>
- Neon `pg_cron`: <https://neon.com/docs/extensions/pg_cron>
- PostgreSQL `SELECT` locking: <https://www.postgresql.org/docs/current/sql-select.html>
- PostgreSQL transaction isolation: <https://www.postgresql.org/docs/current/transaction-iso.html>
- Transactional outbox: <https://microservices.io/patterns/data/transactional-outbox.html>
- Stripe idempotency and error handling: <https://docs.stripe.com/api/idempotent_requests>, <https://docs.stripe.com/error-handling>
- AWS exponential backoff and jitter: <https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/>
- Render free tier: <https://render.com/docs/free>
- Vercel cron limits: <https://vercel.com/docs/cron-jobs/usage-and-pricing>
- GitHub Actions schedule: <https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule>
