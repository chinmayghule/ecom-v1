# Architecture Decision Records

This directory records the significant decisions in the ecom-v1 architecture baseline. Each ADR states its own status; a **Proposed** ADR is a recommendation, not an owner-approved decision. See [`../unresolved-decisions.md`](../unresolved-decisions.md) for items that still need owner input.

| ADR | Decision | Status |
|---|---|---|
| [ADR-001](ADR-001-firebase-authentication.md) | Firebase Authentication; PostgreSQL is authoritative for application authorization | Confirmed provider; proposed integration details |
| [ADR-002](ADR-002-separate-admin-firebase-project.md) | Separate Firebase project for administrators | Proposed |
| [ADR-003](ADR-003-root-identity-account-contexts.md) | One root identity with independent Customer and Merchant account contexts | Confirmed |
| [ADR-004](ADR-004-local-first-identity-deletion.md) | Local-first root identity deletion with durable Firebase cleanup | Confirmed rules; proposed implementation |
| [ADR-005](ADR-005-modular-monolith-api-first.md) | Modular monolith with an API-first Next.js client | Proposed |
| [ADR-006](ADR-006-multi-store-merchant-model.md) | Merchant Account owns multiple Stores; store-scoped authorization | Confirmed multi-store; proposed no-staff model |
| [ADR-007](ADR-007-store-lifecycle-closure.md) | Store lifecycle and merchant closure rules | Confirmed rules; proposed details |
| [ADR-008](ADR-008-admin-curated-gallery-catalogue.md) | Admin-curated gallery and simple catalogue | Confirmed requirements; proposed modelling |
| [ADR-009](ADR-009-cart-no-reservation-atomic-stock.md) | Cart without reservation; atomic stock hold at checkout | Confirmed requirements; proposed hold semantics |
| [ADR-010](ADR-010-payment-attempt-ledger-unknown.md) | Payment attempt ledger with explicit unknown outcomes | Confirmed requirements; proposed design |
| [ADR-011](ADR-011-durable-postgres-job-queue.md) | Durable PostgreSQL job queue with a Neon schedule heartbeat | Proposed |
| [ADR-012](ADR-012-data-retention-account-closure.md) | Data retention and account-context closure | Confirmed rules; proposed details; jurisdiction unresolved |
| [ADR-013](ADR-013-zero-spend-deployment.md) | Zero-spend deployment topology | Proposed |

## Convention

- **Confirmed** means the owner has decided the substance. Implementation details may still be proposed.
- **Proposed** means the architecture baseline recommends it and the owner has not approved it.
- **Unresolved** means the evidence is insufficient or an owner choice is required.

Do not edit an ADR's status to Confirmed without an explicit owner decision. Superseding decisions should add a new ADR that links the old one rather than rewriting history.
