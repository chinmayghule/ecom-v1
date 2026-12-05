# ADR-007: Store Lifecycle and Closure

- **Status:** Confirmed (lifecycle rules) / Proposed (closure details)
- **Date:** 2026-12-05
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts)

## Context

A Merchant Account may own multiple Stores. Each Store is `ACTIVE`, `PAUSED` or `CLOSED`, and `CLOSED` is irreversible. Closing a store must stop new sales without destroying the products, orders or order history that other accounts and audits depend on. Merchant Account closure is a separate lifecycle from Store closure and can happen while stores are paused or already closed. See [ADR-012](ADR-012-data-retention-account-closure.md) for the account-level retention rules.

## Decision

Confirmed rules:

1. A Store has exactly one of three states: `ACTIVE`, `PAUSED`, `CLOSED`.
2. `ACTIVE → PAUSED` and `PAUSED → ACTIVE` are allowed; a paused store is reactivatable.
3. `ACTIVE → CLOSED` and `PAUSED → CLOSED` are allowed, and `CLOSED` is irreversible.
4. `CLOSED` stops new sales. It retains the store, its products and its orders, and permits restricted order access and completion for existing obligations.
5. Closing a Store with open orders is allowed. Closure does not cancel, fulfil or refund anything automatically.
6. Merchant Account closure requires no `ACTIVE` Store and no outstanding seller obligations. Paused or closed stores satisfy the store-state gate.
7. Merchant Account closure performs no automatic cancellation, fulfilment or refund.
8. Paused stores remain retained and dormant after merchant closure; they are not silently closed or deleted.

Proposed closure details:

- Only the owning Merchant Account may close or pause its Store; an administrator may close a Store for enforcement, audited separately.
- "Restricted order access" means the merchant can view and complete or refund existing orders for that store but cannot create products, publish listings or accept new orders.
- Store state transitions are audited with actor, prior state, next state and a non-PII reason.
- A `CLOSED` store's products remain readable in historical orders; they are not purchasable.

## Alternatives considered

- **Automatically close a Store when the Merchant Account closes.** Rejected: it conflates two lifecycles and would erase the owner's explicit paused/closed distinction.
- **Cascade-delete the Store, products and orders.** Rejected: orders are retained business records and use `ON DELETE RESTRICT`; deletion would break buyers, merchants and audit.
- **Block Store closure while open orders exist.** Rejected: it would trap a merchant indefinitely and contradicts the confirmed rule that closure with open orders is allowed.
- **Require all stores closed before merchant closure.** Rejected: the confirmed gate is "no `ACTIVE` store", so paused stores are allowed.

## Consequences and trade-offs

- Order history stays intact across store and merchant closure.
- A closed store can still have operational work; merchants retain restricted access until obligations resolve.
- Irreversibility is simple to reason about but unforgiving; a mistaken closure cannot be reopened. The merchant must create a new Store, and there is no `CLOSED → ACTIVE` path or administrative reopen.
- Paused stores after merchant closure are dormant records that still occupy identifiers; this is deliberate retention, not leakage.

## Evidence

- `docs/architecture/README.md` — confirmed direction (lines 31, 75) and domain invariants.
- `docs/architecture/diagrams/store-lifecycle.mmd` — state transitions and closure note.
- `docs/architecture/diagrams/identity-lifecycle.mmd` — merchant context closure and retained stores.
- `docs/identity/account-deletion.md` — restricted merchant actions and retained store/order records.
- `.planning/PROJECT.md` — staged-closure owner resolution (2026-11-17).
- `.planning/REQUIREMENTS.md` — MERC-02, MERC-04, ADMN-02.

## Follow-up / approval required

- Approve the proposed closure authorization, restricted-access definition and audit fields.
- `CLOSED` is irreversible: no administrator may reopen a closed store. A mistaken closure is corrected by creating a new Store, not by reversing the state.
- **Dormant paused stores (U-10):** the confirmed rule allows merchant closure with `PAUSED` stores. The remaining owner decision is who may reactivate or close a dormant paused store after the merchant context is closed; the baseline proposes admin-only, audited handling. See `docs/architecture/unresolved-decisions.md` U-10.
