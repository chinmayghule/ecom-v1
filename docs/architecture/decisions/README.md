# Architecture Decision Records

This directory records the significant decisions in the ecom-v1 architecture baseline. Each ADR states its own status; a **Proposed** ADR is a recommendation, not an owner-approved decision. See [`../unresolved-decisions.md`](../unresolved-decisions.md) for items that still need owner input.

| ADR | Decision | Status |
|---|---|---|
| [ADR-001](ADR-001-firebase-authentication.md) | Firebase Authentication; PostgreSQL is authoritative for application authorization | Confirmed provider and explicit provisioning; hybrid revocation confirmed (U-12 resolved); proposed integration details |
| [ADR-002](ADR-002-admin-identity-isolation.md) | Administrator identity isolation in one Firebase project | Confirmed |
| [ADR-003](ADR-003-root-identity-account-contexts.md) | One root identity with independent Customer and Merchant account contexts | Confirmed |
| [ADR-004](ADR-004-local-first-identity-deletion.md) | Local-first root identity deletion with durable Firebase cleanup | Confirmed workflow and temporary pending-deletion record; proposed implementation |
| [ADR-005](ADR-005-modular-monolith-api-first.md) | Modular monolith with an API-first Next.js client | Proposed |
| [ADR-006](ADR-006-multi-store-merchant-model.md) | Merchant Account owns multiple Stores; store-scoped authorization | Confirmed multi-store; proposed no-staff model |
| [ADR-007](ADR-007-store-lifecycle-closure.md) | Store lifecycle and merchant closure rules | Confirmed rules including the closure-verification mechanism (U-19 resolved); proposed details |
| [ADR-008](ADR-008-admin-curated-gallery-catalogue.md) | Admin-curated gallery and simple catalogue | Confirmed requirements; proposed modelling |
| [ADR-009](ADR-009-cart-no-reservation-atomic-stock.md) | Cart without reservation; atomic stock hold at checkout | Confirmed requirements; proposed hold semantics |
| [ADR-010](ADR-010-payment-attempt-ledger-unknown.md) | Payment attempt ledger with explicit unknown outcomes | Confirmed requirements, retry cap, inventory hold, evidence standard and messaging (U-07/U-15 resolved); proposed design |
| [ADR-011](ADR-011-durable-postgres-job-queue.md) | Durable PostgreSQL jobs with a cron-job.org wake-up trigger | Confirmed direction, two-daily scheduler and request-triggered reconciliation (U-08 resolved); code organisation owner-approved (U-20 resolved); proposed details |
| [ADR-012](ADR-012-data-retention-account-closure.md) | Data retention and account-context closure | Confirmed rules; notification retention owner-decided 2026-12-09; proposed details; portfolio project with no legal-retention implementation (U-03 resolved) |
| [ADR-013](ADR-013-zero-spend-deployment.md) | Zero-spend deployment topology | Confirmed direction (hosting, scheduler); backups/DR explicitly out of scope (U-14 resolved); proposed details |
| [ADR-014](ADR-014-product-catalogue-and-media.md) | Product catalogue and media presentation | Confirmed requirements; proposed modelling |
| [ADR-015](ADR-015-frontend-ui-stack.md) | Frontend UI stack: shadcn/ui, Vercel Labs UI SDK and Modern Web Guidance | Confirmed tools; proposed integration details |
| [ADR-016](ADR-016-dependency-supply-chain-security.md) | Dependency and npm supply-chain security | Confirmed starting policy; Mermaid renderer policy confirmed but no renderer selected; proposed tooling details |
| [ADR-017](ADR-017-versioning-and-releases.md) | Versioning and releases | Confirmed: independent component SemVer, API `/api/v1`, Prisma migration history and Git tags; no project-version counter |
| [ADR-018](ADR-018-in-app-notifications.md) | In-app notifications for customers, merchants and administrators | Confirmed capability, in-app-only channel constraint and retention setting (owner, 2026-12-09); proposed design details |
| [ADR-019](ADR-019-order-delivery-confirmation.md) | Order delivery confirmation | Confirmed (U-05 resolved): system records delivery from a carrier event; no merchant self-declaration |

## Convention

- **Confirmed** means the owner has decided the substance. Implementation details may still be proposed.
- **Proposed** means the architecture baseline recommends it and the owner has not approved it.
- **Unresolved** means the evidence is insufficient or an owner choice is required.
- A status cell that names a resolved `U-` or `M` item (for example `U-12 resolved`) points to the owner decision recorded in [`../unresolved-decisions.md`](../unresolved-decisions.md); it is not an open question.

Do not edit an ADR's status to Confirmed without an explicit owner decision. Superseding decisions should add a new ADR that links the old one rather than rewriting history.
