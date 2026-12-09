# ADR-009: Per-Store Cart Without Reservation and Atomic Stock

- **Status:** Confirmed (cart, stock requirements and checkout placement concurrency) / Proposed (hold semantics details)
- **Date:** 2026-12-05 (corrected 2026-12-06; owner decisions 2026-12-08)
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts)

## Context

The cart is an authenticated-customer convenience, not a claim on inventory.
Reserving stock in the cart would let abandoned carts deny sales, require expiry
sweeps and add a second source of truth alongside the order. Stock must
nevertheless never go negative when two customers check out the last unit.

Shopping is organised per Store. A customer may shop at several Stores at once,
and each Store has its own cart, checkout, order, payment attempt and
fulfilment lifecycle.

## Decision

Confirmed requirements:

1. Carts are server-side and authenticated-customer-only; there are no guest
   carts and no cart merging.
2. There is **one persistent cart per Customer Account per Store**. A customer
   may have carts for several Stores at the same time.
3. Checkout submits **only one Store cart**. Each checkout creates **one
   independent Order for that Store**, with its own payment attempt and
   fulfilment lifecycle.
4. There is **no combined multi-Store checkout** and no cross-merchant order
   splitting.
5. Shipping is calculated independently for each Store order: flat ₹40, free at
   or above a ₹500 subtotal.
6. Adding to a cart never reserves stock.
7. The cart reflects current server-side price and availability; stale or
   unavailable items are flagged rather than silently purchased.
8. Checkout revalidates price and availability, derives totals on the server,
   and prevents oversell with an atomic conditional stock decrement committed in
   the same transaction as the order.
9. A confirmed payment failure or a successful refund restocks the items.
10. An `UNKNOWN` payment outcome keeps the stock hold until reconciliation
    resolves it.
11. A Customer Account closure deletes all of the customer's carts and items.

### Checkout placement concurrency (M6, confirmed 2026-12-08)

The checkout placement endpoint is `POST /api/v1/checkout`. The request body
carries `storeId` and an idempotency key (plus the existing
`expected_total_paise` price guard). Customer identity is derived from the
verified authenticated session; it is never supplied by the client.

- **One placement operation per Customer, across all Stores.** At most one
  order-placement operation may run for a Customer Account at a time,
  regardless of which Store each request targets.
- **Database-backed atomic expiring lease.** The exclusion is enforced by an
  atomic, expiring lease/lock persisted in the database, keyed by the Customer
  Account. It is not an in-memory mutex and not a per-Store lock.
- **Short-lived scope.** The lease covers only the short-lived placement
  operation. It is released once the order and its initial payment attempt are
  durably recorded (the `T1` commit), or when placement definitively fails.
- **`UNKNOWN` does not retain the placement lease.** An order whose payment is
  `UNKNOWN` must not keep the placement lock, so the Customer can place another
  order at another Store. The payment attempt's own `UNKNOWN` stock hold
  ([ADR-010](ADR-010-payment-attempt-ledger-unknown.md)) is independent of the
  placement lease.
- **Duplicate and crash safety.** Persisted operation state plus idempotency
  protect against duplicate requests and backend crashes. Lease expiry alone
  must never cause a duplicate order: the idempotency record and the
  order/attempt uniqueness constraints are authoritative, and a recovery path
  must inspect the persisted operation before retrying.
- **Three distinct concepts.** These are deliberately separate:
  1. the short-lived *placement operation* and its lease (exclusion only);
  2. the persistent *Order* created by a successful placement;
  3. the independent *PaymentAttempts* for that order, each with its own state
     and, while `UNKNOWN`, its own stock hold.

Recommended implementation shape (not yet a schema commitment): a small
`checkout_placement_leases` row keyed by `customer_account_id`, holding a lease
id, operation id, acquired/expires timestamps, acquired atomically via
insert-on-conflict or `SELECT ... FOR UPDATE`.

Canonical lock position: the placement lease is acquired **before** the
cart/store locks, i.e.
`identity → customer_account → checkout_placement_lease → cart → store → products (ascending id) → inventory (ascending product_id) → order → payment_attempt → refund → job`.
The canonical lock order in `docs/architecture/domain-model.md` should be
updated to include it.

Proposed hold semantics:

- The order transaction (`T1`) locks or conditionally updates inventory rows in
  a deterministic order (for example ascending `product_id`) to avoid
  deadlocks, and fails the whole transaction if any decrement would make stock
  negative.
- The decrement is conditional, conceptually
  `UPDATE inventory SET quantity_on_hand = quantity_on_hand - :n WHERE product_id = :id AND quantity_on_hand >= :n`;
  zero affected rows means the item is unavailable.
- Unavailable products are flagged in the cart response and block checkout with
  an actionable conflict, not a silent partial order.
- The client sends the `expected_total_paise` it displayed. If the server-derived
  total differs, checkout aborts with `409 PRICE_CHANGED` and the changed lines.
- `UNKNOWN` is treated as "possibly paid, stock held". Only a proven failure,
  cancellation or completed refund releases the hold.
- Cart prices are display values; the order snapshots the authoritative unit
  price at checkout.

## Alternatives considered

- **One cart across all Stores and a combined multi-Store checkout.** Rejected by
  the owner: it couples unrelated merchants, complicates payment and fulfilment,
  and forces cross-merchant order splitting.
- **Reserve stock when added to cart.** Rejected: abandoned carts would starve
  inventory and require expiry and cleanup jobs.
- **Store carts in Redis.** Rejected: adds a paid or operationally separate
  dependency; PostgreSQL already provides durability and transactional
  consistency.
- **Optimistic "check then decrement" without a conditional update.** Rejected:
  two concurrent checkouts could both pass the check and oversell.
- **Decrement after payment succeeds.** Rejected: it can sell stock that no
  longer exists and complicates refunds.

## Consequences and trade-offs

- No oversell under concurrency, at the cost of checkout failing when stock
  disappeared after the item was added.
- A customer buying from several Stores performs several checkouts and pays
  shipping per Store order; each order is independently trackable.
- Held stock after an `UNKNOWN` payment can temporarily reduce availability;
  reconciliation must be prompt and visible.
- Deterministic lock ordering is a correctness requirement that must be encoded
  and tested, not left to query order.
- The cart never owns inventory state.

## Evidence

- `.planning/REQUIREMENTS.md` — CART-01..04, CHCK-01, CHCK-02, CHCK-06, CHCK-07.
- `.planning/PROJECT.md` — "No inventory reservation; atomic conditional decrement".
- `master-document.md` — cart does not reserve inventory.
- `docs/architecture/README.md` — confirmed cart and stock invariants.
- `docs/architecture/diagrams/flow-checkout-success.mmd` and `order-state.mmd`.
- PostgreSQL `SELECT` locking and transaction isolation:
  <https://www.postgresql.org/docs/current/sql-select.html>,
  <https://www.postgresql.org/docs/current/transaction-iso.html>.

## Follow-up / approval required

- Approve the proposed row-level lock ordering (now including the placement
  lease), conflict codes and cart flagging payload.
- Implement the M6 placement lease: final table and columns, lease duration,
  expiry/recovery behaviour, and how a recovery path inspects the persisted
  operation before retrying.
- U-15 is resolved: the evidence standard and customer/merchant messaging for an
  `UNKNOWN` hold are now confirmed in
  [ADR-010](ADR-010-payment-attempt-ledger-unknown.md). Inquiry remains capped at
  six attempts or 24 hours, whichever first, then audited manual review, and the
  hold is released only on a proven failure (owner, 2026-12-08; U-16 resolved).
