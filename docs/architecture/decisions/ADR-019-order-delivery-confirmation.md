# ADR-019: Order Delivery Confirmation

- **Status:** Confirmed (owner decision; U-05 resolved)
- **Date:** 2026-12-08
- **Decision owner:** project owner

## Context

The order lifecycle is backend-enforced: `PENDING_PAYMENT → PAID → SHIPPED → DELIVERED`, plus `CANCELLED` and `PAYMENT_FAILED` (ORDR-05). Payment and shipping were already specified, but the architecture left open who marks an order `DELIVERED` (U-05). The domain model explicitly recorded this as unresolved, and the state diagram showed only `SHIPPED --> DELIVERED : order delivered`.

Leaving the actor undecided is a real gap. If a merchant could self-declare delivery, the fulfilment record would be controlled by the party with an interest in closing the obligation. If nobody could, a shipped order would never reach a terminal state. The owner has now decided.

## Decision

1. **The system records `DELIVERED`, driven by a carrier delivery event.** A recorded delivery event from the carrier (the simulated/mock carrier is acceptable) is the trigger for `SHIPPED → DELIVERED`. No human self-declaration drives this transition.
2. **Merchants cannot mark an order delivered.** A merchant may ship an order (setting `SHIPPED`, with carrier and tracking reference) but has no authority over `DELIVERED`.
3. **Customers may confirm receipt or report an issue.** A customer confirmation records a separate customer-confirmation fact. An issue report opens a review/dispute entry; it does not silently un-deliver the order and does not reopen payment.
4. **Admin corrections require evidence and are audited.** An administrator may correct a delivery status only with recorded evidence (carrier record, customer report, or a support-correspondence reference). Each correction records actor, prior state, new state, evidence reference and timestamp.
5. **Carrier events are idempotent**, keyed by order/tracking reference, so a replayed or duplicated event cannot transition an order twice or overwrite a later state.
6. **Refund/return after delivery stays out of Stage 1 automatic flows.** After `DELIVERED`, there is no automatic refund, restock or cancellation; a return request is handled by an administrator.

### Delivery event model [PROPOSED]

- An order carries the carrier name and tracking reference captured at shipment.
- A delivery-event record stores at least: `order_id`, `carrier`, `tracking_reference`, provider event identifier (or a derived event key), event type, `occurred_at`, `received_at`, and the raw/evidence payload. A unique constraint on the provider event identifier, or on `(carrier, tracking_reference, event_type, occurred_at)`, makes ingestion idempotent: a replay returns the existing row.
- Ingestion runs inside a transaction that locks the order row. The transition applies only from `SHIPPED` to `DELIVERED`. If the order is already `DELIVERED`, the event is a no-op. If the order is in any other state (for example `PAID` or `CANCELLED`), the event is recorded but does **not** change the order; it is flagged for review.
- The mock carrier emits the same event shape as a real carrier through the same ingestion path, so switching to a real carrier is an adapter change, not a model change. A real carrier's webhook must be authenticated/verified before its event is trusted; the in-process mock does not cross a trust boundary.

### Customer confirmation versus the carrier event

- The carrier event is the authoritative driver of `DELIVERED`.
- A customer "received" confirmation is stored as its own record/timestamp. It is corroborating evidence and is shown on the order; it does not by itself set `DELIVERED`, does not replace a missing carrier event, and never un-delivers an order.
- If a customer confirms receipt before a carrier event exists, the order stays `SHIPPED` and the confirmation is available to an administrator. If a carrier event later arrives, both records are retained.

### Issue reports [PROPOSED]

- A customer issue report creates an entry in an order-issue/review queue (for example `order_issues`: `id`, `order_id`, `reported_by`, `category`, `description`, `status` such as `OPEN`/`UNDER_REVIEW`/`RESOLVED`/`REJECTED`, timestamps and resolution note) and sets a review flag on the order.
- The order status is unchanged by the report. Payment is not reopened and no refund is created automatically.
- An administrator resolves the issue, optionally applying a delivery correction under rule 4.

### Admin corrections

- Corrections are limited, explicit transitions (for example `DELIVERED → SHIPPED` when the carrier record shows non-delivery), never free-form status editing.
- Each correction writes an audit record containing actor, prior state, new state, evidence reference, reason and timestamp. A correction without an evidence reference is rejected.
- A correction does not restock goods, cancel the order or reopen the payment attempt automatically.

### Customer Account closure

Customer Account closure is still blocked while outstanding orders exist (ADR-012). Resolving U-05 removes the *delivery-actor ambiguity* as a reason to hesitate, but it does not make a `SHIPPED` order terminal: a `SHIPPED` order remains an outstanding obligation until it is delivered or cancelled, and the documented closure rules still apply. `DELIVERED`, `CANCELLED` and `PAYMENT_FAILED` remain terminal and non-blocking; the in-flight obligation set remains `PENDING_PAYMENT`, `PAID`, `SHIPPED`.

## Alternatives considered

- **Merchant marks the order delivered.** Rejected: the party fulfilling the order would declare its own obligation complete, with no independent evidence.
- **Customer confirmation is the only trigger.** Rejected: customers may never confirm, may confirm falsely, or may be unable to act, leaving orders stuck; a confirmation is evidence, not a reliable system event.
- **Administrator marks every delivery.** Rejected: manual work for every order, and it removes the carrier record as the primary source.
- **No `DELIVERED` state at all (treat shipped as final).** Rejected: it loses the distinction between "handed to carrier" and "received", which the lifecycle and ORDR-05 require.
- **Customer issue report automatically reverts the order to `SHIPPED`.** Rejected: a report is unverified and must not silently un-deliver goods or reopen payment; it goes to review.
- **Automatic refund/restock on return after delivery.** Rejected for Stage 1: returns involve judgement and physical goods; they stay with an administrator.

## Consequences and trade-offs

- Delivery depends on carrier events; if the carrier never reports, orders stay `SHIPPED` until an administrator resolves the case with evidence. This is deliberate: an absent event must not be guessed into `DELIVERED`.
- The mock carrier makes the flow demonstrable without a paid integration, but it is not independent proof of delivery; the model keeps the event interface honest so a real carrier can replace it.
- Idempotent event keys prevent double transitions but require a reliable provider event identifier (or a stable composite key).
- Customer confirmations and issue reports add records and a review queue, but keep the order state machine small and prevent disputes from mutating payment or delivery silently.
- Admin corrections are audited and evidence-bound, which costs operator effort but preserves accountability.
- Since refunds/returns after delivery are manual, customers may wait on an administrator; that is accepted for Stage 1.

## Evidence

- `docs/architecture/diagrams/order-state.mmd` — `SHIPPED --> DELIVERED : order delivered`; `DELIVERED --> [*]`.
- `.planning/REQUIREMENTS.md` — ORDR-05: the order state machine including `SHIPPED → DELIVERED` is backend-enforced; invalid transitions are rejected.
- `docs/architecture/domain-model.md` §4 and §6.3 — order row locked on status change; `PAID → SHIPPED → DELIVERED`; U-05 previously recorded "who marks `DELIVERED`" as unresolved; Stage 1 returns after shipment are handled by an administrator.
- `docs/architecture/decisions/ADR-012-data-retention-account-closure.md` — Customer Account closure is blocked while outstanding orders exist.

## Follow-up / approval required

- Approve the concrete delivery-event fields, the idempotency key, and the order-issue statuses when the order schema is designed.
- Decide whether a customer confirmation without any carrier event should ever escalate automatically into the review queue, or only be visible to an administrator.
- Define the real carrier adapter and webhook authentication when a carrier is chosen; the mock path does not need it.
