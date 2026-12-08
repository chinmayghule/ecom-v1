# ADR-010: Payment Attempt Ledger and Unknown Outcomes

- **Status:** Confirmed (requirements and payment outcome policy) / Proposed (remaining design details)
- **Date:** 2026-12-05 (owner decisions 2026-12-08)
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts)

## Context

The payment gateway is a deterministic mock, but its failure semantics must model a real one. The hard case is a call that may have succeeded while the response was lost: treating that as failure would mark a paid order failed and restock sold goods. The design therefore records every attempt, keeps an explicit `UNKNOWN` state, and reconciles through inquiry and a durable job rather than guessing.

## Decision

Confirmed requirements:

1. The mock supports four repeatable scenarios: success; known failure; success-with-lost-response; service unavailable.
2. An attempt ledger records payment attempts and their events. Attempt states are `INITIATED`, `PENDING`, `SUCCEEDED`, `FAILED` and `UNKNOWN`.
3. `UNKNOWN` is never treated as `FAILED`.
4. Checkout uses two transaction boundaries around the external call: `T1` creates the order (`PENDING_PAYMENT`), items, attempt, idempotency record, stock hold and resolve job; the gateway call runs outside any database transaction; `T2` applies a guarded terminal transition.
5. Retrying with the same idempotency key returns the original attempt; a new attempt requires a new key.
6. `UNKNOWN` is resolved by inquiry/read-repair and by scheduled reconciliation.
7. Refunds have `PENDING`, `SUCCEEDED`, `FAILED` and `UNKNOWN` states. `UNKNOWN` is proposed for a refund whose response was lost; it blocks shipment and is resolved by inquiry, like a charge.
8. Cancelling a paid order keeps it `PAID` until the refund succeeds, and a pending refund blocks shipment.
9. No card data is collected, stored or logged; the interface is clearly labelled as a simulation.

### Payment outcome classification (U-07, confirmed 2026-12-08)

A proven payment failure is distinct from `UNKNOWN`. Only a proven failure
releases inventory; an ambiguous outcome retains the inventory hold.

- Known pre-dispatch unavailability that the adapter can **prove** happened
  before any charge is a failure (and restocks).
- Anything after dispatch without proof of non-delivery is `UNKNOWN` (and keeps
  the hold).
- The payment adapter contract must return **typed proof** of the outcome, not a
  bare timeout or an untyped error, so the system can distinguish these cases
  without guessing.

### Evidence standard and messaging (U-15, confirmed 2026-12-08)

**Evidence for success:** a terminal gateway/inquiry result showing
`SUCCEEDED`, with amount, provider reference, timestamp and matching
idempotency key, corroborated by the local ledger.

**Evidence for failure:** a terminal gateway/inquiry result showing
`FAILED`/declined with no successful charge, or provider confirmation that no
charge exists.

**Not evidence:** a timeout, a missing inquiry result or `UNKNOWN`. An
administrator cannot set an outcome directly, annotate away missing evidence,
retry a charge, or close the review without an evidence-backed disposition.

**Messaging while unresolved:**

- *Customer:* payment is being confirmed; do not retry the payment.
- *Merchant:* the order is not fulfilable while the payment is unresolved.
- *Admin:* an aged review queue with evidence links.

After a proven result, use the ordinary success/failure message.

**Audit:** each record captures the actor, attempt, prior state, evidence
references, disposition and timestamp.

Proposed design:

- The pre-dispatch/ambiguous boundary is classified by the confirmed rules above
  (U-07): known unavailability proven before any charge becomes `FAILED` and
  restocks; a timeout or lost response becomes `UNKNOWN` and keeps the stock
  hold.
- Dispatch boundary: T1 creates `INITIATED`; a short transaction commits `INITIATED → PENDING` with `dispatched_at` before the gateway call. There is no direct `INITIATED → SUCCEEDED`; T2 and reconciliation move only `PENDING`/`UNKNOWN`.
- Tables `payment_attempts`, `payment_events` (append-only) and `refunds`, linked to the order and, for refunds, to the original attempt.
- `T2` transitions are guarded by the expected prior state, so a late success cannot overwrite a terminal failure or vice versa.
- The idempotency record is scoped to the customer and order and points at the original attempt; attempt/refund keys are not global. A partial unique constraint allows at most one live or succeeded attempt per order, and at most one live or succeeded refund per order in Stage 1.
- The mock outcome is deterministic per attempt/idempotency key, so a restart between T1 and T2 replays the same result and the guarded T2 applies it once.
- A refund whose response is lost becomes `UNKNOWN`; inquiry resolves it and it never restocks until the guarded refund and order transitions succeed.
- `FAILED` is terminal for a refund row. A retry is a new row with a new key (the partial unique excludes `FAILED`); no `FAILED → PENDING` edge exists. Stage 1 refunds are full-order: `amount_paise = order total = succeeded attempt amount`, and `amount_paise > 0`.
- A refund that succeeds after the order has already shipped is not restocked. The order keeps its status (`SHIPPED`/`DELIVERED`), `cancel_requested_at` stays set, and `orders.refund_review_required` puts the case in an audited administrator review queue. *(Owner decision 2026-12-08: payment inquiry is capped at six attempts or 24 hours, whichever first, then audited manual review with evidence, and no additional administrator powers are authorised. The evidence standard and customer/merchant messaging are confirmed above (U-15).)*
- Unpaid cancellation: only with no attempt, a `FAILED` attempt, or an undispatched `INITIATED` attempt. Cancelling an `INITIATED` attempt performs the guarded `INITIATED → FAILED` transition and restocks in the same transaction as the order cancellation; cancelling after `FAILED` never restocks. A `PENDING`/`UNKNOWN`/`SUCCEEDED` attempt blocks cancellation until reconciled.
- A stale undispatched `INITIATED` attempt (crash before the dispatch marker) is never charged by a reconciler. After a grace period the reconcile job cancels it atomically (fail, restock, cancel order) with bounded retries and escalation.
- Inquiry is authoritative when it returns a definite result; an inconclusive inquiry reschedules with backoff instead of forcing a state. The same guarded inquiry/reconciliation pattern applies to refunds.
- Reconciliation jobs are enqueued in the same transaction as the attempt change (see [ADR-011](ADR-011-durable-postgres-job-queue.md)).

## Alternatives considered

- **Treat a timeout as failure.** Rejected: it can restock and fail an order that was actually paid.
- **Wrap the external call in one database transaction.** Rejected: it holds locks across a network call and cannot be atomic with the gateway anyway.
- **No attempt ledger; only an order status.** Rejected: loses the audit trail, idempotency and the ability to reconcile an ambiguous outcome.
- **Auto-refund on unknown.** Rejected: could double-refund a successful charge and does not establish the true outcome.
- **Trust only the initial response.** Rejected: a lost response is exactly the scenario the mock must represent.

## Consequences and trade-offs

- An `UNKNOWN` attempt is visible and may hold stock for longer; that is safer than overselling or double-charging.
- The ledger adds tables and state transitions, but makes payment behaviour auditable and testable.
- Idempotency semantics must be enforced by a unique constraint, not application hope.
- Refund completion is asynchronous, so order cancellation is a request until the refund succeeds.

## Evidence

- `.planning/REQUIREMENTS.md` — CHCK-03..07, ORDR-04, ORDR-05, OPS-09.
- `.planning/PROJECT.md` — mock-payment unknown-outcome key decision.
- `master-document.md` — repeatable mock outcomes and unknown-vs-failure distinction (line 52).
- `docs/architecture/README.md` — confirmed payment direction and invariants (lines 36, 48, 77).
- `docs/architecture/diagrams/payment-attempt-state.mmd`, `flow-payment-unknown.mmd`, `flow-checkout-success.mmd`, `order-state.mmd`.
- Stripe idempotency and error handling: <https://docs.stripe.com/api/idempotent_requests>, <https://docs.stripe.com/error-handling>.

## Payment policy status

**Owner decisions (2026-12-08, authoritative):**

- Automated inquiry is bounded by **six payment attempts or 24 hours,
  whichever limit is reached first**, then the attempt goes to **audited manual
  review with evidence** (U-15).
- **No additional administrator powers** are authorised beyond that audited
  review; do not invent retry, inspect, annotate or escalate powers (U-15).
- **Inventory stays held while the payment outcome is inconclusive** and is
  released only on a **proven failure**, never merely on a timeout (U-16).
- **A proven failure is distinct from `UNKNOWN`**: only a proven failure
  releases inventory. Proven pre-dispatch unavailability is a failure;
  anything after dispatch without proof of non-delivery is `UNKNOWN` (U-07).
- The **evidence standard and customer/merchant/admin messaging** are as
  confirmed above (U-15).

**Resolved:** U-07 and U-15. No payment-policy questions remain open.

**Remaining implementation details (not policy):**

- The concrete typed proof representation returned by the adapter contract, and
  whether the mock inquiry can return "definitely never charged".
- The exact adapter response schema and the fields of the aged review queue.

Remaining design items stay labelled as proposals until approved.

## Follow-up / approval required

- Approve the proposed attempt/refund tables, guarded-transition rules and idempotency scope.
- Approve the unpaid-cancellation and stale-`INITIATED` reconciliation rules.
- Define the typed proof representation in the adapter contract, including
  whether the mock inquiry can return "definitely never charged" (U-07 now
  requires typed proof, so this is an implementation detail).
