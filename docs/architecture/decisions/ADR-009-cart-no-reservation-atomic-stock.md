# ADR-009: Server Cart Without Reservation and Atomic Stock

- **Status:** Confirmed (requirements) / Proposed (hold semantics)
- **Date:** 2026-12-05
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts)

## Context

The cart is an authenticated-customer convenience, not a claim on inventory. Reserving stock in the cart would let abandoned carts deny sales, require expiry sweeps and add a second source of truth alongside the order. Stock must nevertheless never go negative when two customers check out the last unit. The design therefore separates "what the cart shows" from "what checkout commits".

## Decision

Confirmed requirements:

1. Carts are server-side and authenticated-customer-only; there are no guest carts and no cart merging.
2. Adding to a cart never reserves stock.
3. The cart reflects current server-side price and availability; stale or unavailable items are flagged rather than silently purchased.
4. Checkout revalidates price and availability, derives totals on the server, and prevents oversell with an atomic conditional stock decrement committed in the same transaction as the order.
5. A confirmed payment failure or a successful refund restocks the items.
6. An `UNKNOWN` payment outcome keeps the stock hold until reconciliation resolves it.
7. A Customer Account closure deletes the cart and its items.

Proposed hold semantics:

- The order transaction (`T1`) locks or conditionally updates inventory rows in a deterministic order (for example ascending `product_id`) to avoid deadlocks, and fails the whole transaction if any decrement would make stock negative.
- The decrement is conditional, conceptually `UPDATE inventory SET quantity_on_hand = quantity_on_hand - :n WHERE product_id = :id AND quantity_on_hand >= :n`; zero affected rows means the item is unavailable.
- Unavailable products are flagged in the cart response and block checkout with an actionable conflict, not a silent partial order.
- The client sends the `expected_total_paise` it displayed. If the server-derived total differs, checkout aborts with `409 PRICE_CHANGED` and the changed lines instead of silently charging the new price.
- `UNKNOWN` is treated as "possibly paid, stock held". Only a known failure, cancellation or completed refund releases the hold.
- Cart prices are display values; the order snapshots the authoritative unit price at checkout.

## Alternatives considered

- **Reserve stock when added to cart.** Rejected: abandoned carts would starve inventory and require expiry and cleanup jobs.
- **Store carts in Redis.** Rejected: adds a paid or operationally separate dependency; PostgreSQL already provides durability and transactional consistency.
- **Optimistic "check then decrement" without a conditional update.** Rejected: two concurrent checkouts could both pass the check and oversell.
- **Decrement after payment succeeds.** Rejected: it can sell stock that no longer exists and complicates refunds.
- **Pessimistic table-level lock.** Rejected: unnecessary contention; row-level conditional updates in a deterministic order are sufficient.

## Consequences and trade-offs

- No oversell under concurrency, at the cost of checkout failing when stock disappeared after the item was added.
- Held stock after an `UNKNOWN` payment can temporarily reduce availability; reconciliation must be prompt and visible.
- Deterministic lock ordering is a correctness requirement that must be encoded and tested, not left to query order.
- The cart is simple to reason about because it never owns inventory state.

## Evidence

- `.planning/REQUIREMENTS.md` — CART-01..04, CHCK-01, CHCK-02, CHCK-06, CHCK-07.
- `.planning/PROJECT.md` — "No inventory reservation; atomic conditional decrement" key decision.
- `master-document.md` — cart does not reserve inventory (line 48).
- `docs/architecture/README.md` — confirmed cart and stock invariants (lines 37, 76).
- `docs/architecture/diagrams/flow-checkout-success.mmd` and `order-state.mmd` — T1 stock hold, restock on failure, `UNKNOWN` keeps `PENDING_PAYMENT`.
- PostgreSQL `SELECT` locking and transaction isolation: <https://www.postgresql.org/docs/current/sql-select.html>, <https://www.postgresql.org/docs/current/transaction-iso.html>.

## Follow-up / approval required

- Approve the proposed lock ordering, conflict codes and cart flagging payload.
- Decide the maximum reconciliation age before an `UNKNOWN` hold is escalated to an operator.
