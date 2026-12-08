# ADR-007: Store Lifecycle and Merchant Closure

- **Status:** Confirmed rules; proposed details (one open refinement: the
  closure-verification mechanism)
- **Date:** 2026-12-05 (corrected 2026-12-06; verification requirement added
  2026-12-08)
- **Decision owner:** project owner

## Context

A Merchant Account may own multiple Stores. Each Store has an explicit
lifecycle, and closing a Store must stop new sales without destroying the
products, orders or history that other accounts and audits depend on. Merchant
Account closure is a separate lifecycle from Store closure.

## Decision

The only Store states are:

```text
ACTIVE → PAUSED → CLOSED
           ↑
        PAUSED → ACTIVE
```

Confirmed rules:

1. A Store has exactly one of three states: `ACTIVE`, `PAUSED`, `CLOSED`.
2. `ACTIVE → PAUSED` is allowed.
3. `PAUSED → ACTIVE` is allowed.
4. **Direct `ACTIVE → CLOSED` is not allowed.** A Store must be paused before it
   is closed.
5. `CLOSED` is irreversible. There is no `CLOSED → ACTIVE` path.
6. A `PAUSED` Store accepts **no new orders**. Existing obligations can still be
   resolved while paused.
7. A Store cannot close while seller obligations remain. A **seller obligation**
   is any non-terminal order for the Store (`PENDING_PAYMENT`, `PAID`,
   `SHIPPED`), any pending or `UNKNOWN` refund, or any unresolved payment
   attempt. A terminal order (`DELIVERED`, `CANCELLED`, `PAYMENT_FAILED`) is not
   an obligation.
8. The Merchant manually pauses each Store, resolves its obligations, and
   manually closes it.
9. Merchant Account closure is permitted only after **every** associated Store is
   `CLOSED` and no obligations remain.
10. There is **no automatic** pausing, closing, cancelling, fulfilment, refunding
    or other operational work. The merchant performs each step.
11. Multiple Stores per Merchant Account are supported.
12. `CLOSED` retains the store, its products and its orders. The merchant's
    access to a `CLOSED` store is **read-only history**: it may view orders but
    cannot complete orders, issue refunds or make new sales.
13. **Store closure is not a single-click delete.** Closing requires an explicit,
    sophisticated verification step (owner, 2026-12-08). The exact mechanism is
    not yet chosen; it is an open refinement (see below). The owner suggested
    three candidate mechanisms: email OTP, typing the exact Store name (as with
    Firebase project deletion), and ticking consequence-acknowledgement
    checkboxes (also Firebase-inspired).

Proposed details (not confirmed):

- Only the owning Merchant Account may pause or close its Store; an administrator
  may act for enforcement, audited separately.
- "Read-only history" means the merchant can view existing orders for that store
  but cannot complete them, refund them, create products, publish listings or
  accept new orders. Because a Store cannot close with seller obligations
  outstanding, no completion or refund work remains after closure.
- Store state transitions are audited with actor, prior state, next state and a
  non-PII reason.
- **Closure-verification mechanism [PROPOSED] / open refinement.** Recommended
  layered mechanism: fresh re-authentication, typing the exact Store name, and
  ticking consequence-acknowledgement checkboxes. Email OTP is a viable
  alternative for the re-authentication step. This is a recommendation, not an
  approved decision; the owner must choose the exact mechanism.

## Alternatives considered

- **Allow `ACTIVE → CLOSED` directly.** Rejected by the owner: pausing forces the
  merchant to stop sales before resolving obligations.
- **Automatically close a Store when the Merchant Account closes.** Rejected: it
  conflates two lifecycles and would perform operational work automatically.
- **Cascade-delete the Store, products and orders.** Rejected: orders are
  retained business records and use `ON DELETE RESTRICT`.
- **Require obligations resolved before pausing.** Rejected: pausing is how the
  merchant stops new sales while resolving existing obligations.
- **Require all stores `CLOSED` before merchant closure.** This is now the
  confirmed rule (it replaces the earlier "no `ACTIVE` store" wording).

## Consequences and trade-offs

- Order history stays intact across store and merchant closure.
- A closed store has no operational work left: obligations are resolved before
  closure, and afterwards the merchant has read-only history access.
- Closure is irreversible: a closed Store cannot be reopened, and the merchant
  must create a new Store. The multi-step verification exists precisely to
  prevent a mistaken closure, not to make one tolerable.
- Because merchant closure requires every store `CLOSED`, there is no dormant
  `PAUSED` store left behind after merchant closure. The earlier question of a
  dormant `PAUSED` store after merchant closure is therefore moot.

## Evidence

- `docs/architecture/README.md` (confirmed direction; domain invariants)
- `docs/architecture/diagrams/store-lifecycle.mmd`
- `docs/architecture/diagrams/identity-lifecycle.mmd`
- `docs/identity/account-deletion.md`
- `.planning/PROJECT.md`
- `.planning/REQUIREMENTS.md` (MERC-02, MERC-04, ADMN-02)

## Follow-up / approval required

None for the lifecycle rules; they are confirmed. The closure-verification
mechanism is an open refinement: the owner must choose between the layered
mechanism (fresh re-authentication + exact Store-name entry + consequence
checkboxes) and email OTP (or a combination). The proposed closure
authorization, read-only-history details and audit fields still need owner
approval.
