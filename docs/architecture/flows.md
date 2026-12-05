# Flows

End-to-end behaviour for the target architecture: identity, account contexts,
merchant stores, checkout, payment outcomes, refunds, closure and background
jobs.

## Legend and reading guide

- **[CONFIRMED]** — owner decision or accepted requirement.
- **[PROPOSED]** — technical recommendation awaiting owner approval.
- **[UNRESOLVED]** — genuine owner decision or missing input.
- **Tx / T1 / T2** — one PostgreSQL transaction; T1 and T2 are the two
  checkout boundaries around the external gateway call.
- **Guarded transition** — `UPDATE ... WHERE id = ? AND status = <expected>`,
  so a duplicate or stale worker cannot apply a transition twice.
- HTTP status codes not fixed by a requirement are **[PROPOSED]**.
- Every flow is checked against the state diagrams. Where a diagram is
  ambiguous, the proposed resolution is stated and labelled.

## Diagram index

| Topic | Mermaid source | Rendered |
|---|---|---|
| Registration and login | [`flow-registration-login.mmd`](diagrams/flow-registration-login.mmd) | [`SVG`](diagrams/flow-registration-login.svg) |
| Checkout success | [`flow-checkout-success.mmd`](diagrams/flow-checkout-success.mmd) | [`SVG`](diagrams/flow-checkout-success.svg) |
| Payment unknown | [`flow-payment-unknown.mmd`](diagrams/flow-payment-unknown.mmd) | [`SVG`](diagrams/flow-payment-unknown.svg) |
| Account closure | [`flow-account-closure.mmd`](diagrams/flow-account-closure.mmd) | [`SVG`](diagrams/flow-account-closure.svg) |
| Background jobs | [`flow-background-jobs.mmd`](diagrams/flow-background-jobs.mmd) | [`SVG`](diagrams/flow-background-jobs.svg) |
| Identity lifecycle | [`identity-lifecycle.mmd`](diagrams/identity-lifecycle.mmd) | [`SVG`](diagrams/identity-lifecycle.svg) |
| Store lifecycle | [`store-lifecycle.mmd`](diagrams/store-lifecycle.mmd) | [`SVG`](diagrams/store-lifecycle.svg) |
| Order states | [`order-state.mmd`](diagrams/order-state.mmd) | [`SVG`](diagrams/order-state.svg) |
| Payment attempt states | [`payment-attempt-state.mmd`](diagrams/payment-attempt-state.mmd) | [`SVG`](diagrams/payment-attempt-state.svg) |

---

## 1. Registration and login

**Diagram:** [`flow-registration-login.mmd`](diagrams/flow-registration-login.mmd)
· [`SVG`](diagrams/flow-registration-login.svg)

**Firebase is the credential provider [CONFIRMED]. The local API is the
application identity authority [PROPOSED].**

### Steps

1. **Open a protected deep link.** The web app receives a path such as
   `/orders/<id>`. It validates `returnTo` as a same-origin relative path and
   stores it for the session. Absolute, protocol-relative or external URLs are
   discarded to prevent open redirects **[PROPOSED]**.
2. **Sign up or sign in.** The browser uses the Firebase client SDK for the
   ordinary project (email/password first). The app collects a **required
   display name** for the account context it is about to create
   **[CONFIRMED via AUTH-01 intent]**. The SDK returns an ID token and a refresh
   token.
   - **Create account** creates the Firebase identity and a Customer context
     (with display name) in the same onboarding flow.
   - **Start selling** creates the Firebase identity and a Merchant context
     (with display name); no approval queue.
   - An existing identity may later create the missing context.
3. **First authenticated request.** The web app calls `GET /api/v1/me` with
   `Authorization: Bearer <ID token>`.
4. **Token verification.** The guard verifies the token with the Firebase Admin
   SDK: signature, issuer, audience, expiry and project match. The token is
   evidence of authentication only.
5. **Identity load or provisioning.** The guard loads the local Identity by
   `firebase_uid`.
   - If absent, the first request **provisions exactly one Identity** in a
     transaction that also checks the tombstone digest and is guarded by the
     unique `firebase_uid`/digest invariants. A concurrent finalization cannot
     slip between the check and the insert. If the subject is tombstoned, the
     request is denied and no row is created.
   - **Contexts are not created implicitly.** A Customer or Merchant context is
     created by the explicit onboarding action with its required display name.
     An identity may exist with no context and may browse public pages.
   - The root identity email is refreshed only from verified token/profile data
     **[PROPOSED, U-09]**. A display name is stored on the context being created
     (Customer or Merchant), so closing one context does not erase the other's
     profile. Neither field ever grants or revokes a role.
6. **Context response.** The API returns the root identity and its active
   Customer and/or Merchant contexts (no provider subject, tombstone digest or
   lifecycle internals).
7. **Post-login routing.**

   | Active contexts | Destination |
   |---|---|
   | None | Storefront, with an explicit “Create account” or “Start selling” prompt |
   | Customer only | `returnTo` if valid and authorized, else the storefront |
   | Merchant only | Merchant workspace |
   | Both | Storefront, with an explicit **“Open merchant workspace”** action that opens in a new tab |
   | Admin (separate project) | `/admin` console; never mixed with ordinary routing |

   **Never auto-popup.** A new tab/window is opened only from the explicit user
   gesture, because browsers block popups otherwise and because silently
   switching context is confusing **[PROPOSED]**.
8. **Sign-out.** The web app clears the Firebase session and local UI state;
   the API has no server session to invalidate.

**Protected deep-link preservation** is the reason `returnTo` is validated and
stored before sign-in, and why it is only honoured when the caller is
authorized for the target resource.

---

## 2. Account-context creation

**Diagram:** identity states in [`identity-lifecycle.mmd`](diagrams/identity-lifecycle.mmd)
· [`SVG`](diagrams/identity-lifecycle.svg)

One root Identity may own a Customer Account, a Merchant Account, or both
**[CONFIRMED]**. Contexts have their own IDs and are not separate credentials.

### Customer context

- Created by the explicit **Create account** onboarding action, or by an
  explicit authenticated create endpoint **[PROPOSED]**; never created
  implicitly by browsing or by `GET /me`.
- Requires a non-blank display name (1–80 characters after trimming).
- At most one `ACTIVE` Customer Account per Identity, enforced by a unique
  partial index on `(identity_id) WHERE status = 'ACTIVE'`.
- **Idempotent:** if an active context exists, return it (`200`). If none
  exists, insert a new one (`201`). Concurrent requests resolve to one row.
- Cart and checkout require an `ACTIVE` Customer context; public browsing does
  not.

### Merchant context

- Created by **Start selling** self-onboarding from a signed-in ordinary
  identity **[CONFIRMED: no approval queue]**, with a required display name.
- Same one-active-context rule and idempotency as Customer.
- A Merchant context does not grant shopping. Shopping needs an `ACTIVE`
  Customer context; a merchant-only identity is routed to the Merchant
  workspace, while an identity with both contexts gets the storefront plus an
  explicit route to the workspace (see §1).
- A Merchant context may exist with zero Stores.

### Email verification

**[PROPOSED, U-09]** A verified email is required to create either context and
to check out. An unverified identity may sign in and browse public pages but
cannot create a context or purchase. The owner must confirm or reject this
policy; the baseline does not treat it as confirmed.

### Closure and re-creation

- Closing a context sets it `CLOSED`; it is retained, not deleted.
- Because no `ACTIVE` row remains, creating again inserts a **new context with
  a new UUID**. Old orders/stores stay attached to the old context.
- Closing one context does **not** delete the root Identity while another
  active context remains.
- Customer and Merchant contexts are independent and may both be `ACTIVE` at
  once; the identity-lifecycle diagram shows them in parallel, and closing one
  context transitions only that context **[CONFIRMED]**. Creating a context
  after its closure produces a new context with a new ID (`CA2`/`MA2` in the
  diagram) and never reuses the closed row.

---

## 3. Merchant store creation and lifecycle

**Diagram:** [`store-lifecycle.mmd`](diagrams/store-lifecycle.mmd)
· [`SVG`](diagrams/store-lifecycle.svg)

A Merchant Account may own multiple Stores **[CONFIRMED]**.

### Creation

1. A signed-in Merchant Account creates a Store with profile data.
2. The Store starts `ACTIVE` and is owned by `merchant_account_id`.
3. Every merchant query is scoped by that owner; a foreign store is a
   non-disclosing 404.

### States

| State | Meaning | New sales | Order access |
|---|---|---|---|
| `ACTIVE` | Normal trading. | Yes | Yes |
| `PAUSED` | Merchant temporarily paused. | **No** **[PROPOSED]** | Yes |
| `CLOSED` | Irreversible closure. | No | Restricted completion only |

- `ACTIVE → PAUSED` (pause) and `PAUSED → ACTIVE` (reactivate) are merchant
  actions.
- `ACTIVE|PAUSED → CLOSED` is **irreversible [CONFIRMED]**. The update is
  guarded; there is no `CLOSED → ACTIVE` transition.
- **No automatic cleanup.** Closing a store does not delete products, images,
  inventory rows or orders. It stops new sales.
- A **closed store retains order access** so the merchant can complete/refund
  in-flight obligations. It cannot create new products for sale.
- Merchant Account closure requires **no `ACTIVE` store** — every store must
  be manually `PAUSED` or `CLOSED` — and no outstanding seller obligation
  **[CONFIRMED]**.

The confirmed rules do not spell out whether `PAUSED` stops new sales. The
baseline treats it as non-selling **[PROPOSED]** because a paused store can
satisfy the merchant-closure gate; the owner should confirm that reading.

---

## 4. Checkout success

**Diagram:** [`flow-checkout-success.mmd`](diagrams/flow-checkout-success.mmd)
· [`SVG`](diagrams/flow-checkout-success.svg) · order states
[`order-state.mmd`](diagrams/order-state.mmd) · attempt states
[`payment-attempt-state.mmd`](diagrams/payment-attempt-state.mmd)

**Customer only, authenticated [CONFIRMED]. Carts never reserve stock
[CONFIRMED].**

### T1 — create the order (one transaction)

1. Require an `Idempotency-Key` and the client's `expected_total_paise` (the
   total the customer saw).
   - The idempotency scope is `checkout:<customer_account_id>`; a key is unique
     within that scope, so two customers may reuse the same string.
   - If the key already exists in that scope, return the stored outcome
     (order/attempt) without charging again.
   - If the same key is reused with a different request hash, return `409`
     **[PROPOSED]**.
2. In one transaction, lock in a fixed order: the `ACTIVE` customer account
   `FOR SHARE` (so closure waits), the cart `FOR UPDATE`, the referenced
   stores `FOR SHARE` by ID, the products `FOR SHARE` by ID, then the inventory
   rows `FOR UPDATE` by ascending `product_id`. Re-check that the account,
   store and product are still sellable after the locks.
3. Revalidate price and availability; derive totals server-side:
   `sum(unit_price_paise × qty) + shipping`, where shipping is ₹40 (4000 paise)
   and free when the subtotal is **≥ ₹500 (50000 paise)** **[CONFIRMED]**.
   If the server total differs from `expected_total_paise`, abort with
   `409 PRICE_CHANGED` and the changed lines; do not silently charge the new
   price **[PROPOSED]**.
4. For each item, in ascending `product_id` order:
   `UPDATE inventory SET quantity_on_hand = quantity_on_hand - :qty WHERE product_id = ? AND quantity_on_hand >= :qty`.
   If any update affects zero rows, **roll back T1** and return `409` with the
   stale items **[PROPOSED]**.
5. Insert in the same transaction:
   - `Order` with `PENDING_PAYMENT`;
   - `OrderItem` rows with purchase-time snapshots (product title, unit price,
     `store_id`, `store_name_snapshot`);
   - one `OrderStoreFulfilment` per Store in the order;
   - `PaymentAttempt` `INITIATED` (not yet dispatched);
   - the idempotency record;
   - a `PAYMENT_RECONCILE` job (due after a grace period).
6. Commit. From here the stock hold exists even if the process dies.

### Dispatch marker (short transaction, before the external call)

The dispatcher locks the attempt, sets `dispatched_at = now()` and commits
`INITIATED → PENDING` **before** calling the gateway. This is the durable
boundary between "never sent" and "may have been charged". A crash before this
commit leaves `INITIATED`; a crash after it leaves `PENDING` and is reconciled.

### Gateway call (outside any transaction)

The Payments module calls the mock adapter with the attempt ID and idempotency
key. **No database transaction is held open across this call.** The mock's
outcome is deterministic for a given attempt/idempotency key so a retry after a
restart returns the same result.

### T2 — apply the result (one guarded transaction)

- On `SUCCEEDED`:
  - `PaymentAttempt`: `PENDING → SUCCEEDED` (or `UNKNOWN → SUCCEEDED` from
    reconciliation);
  - `Order`: `PENDING_PAYMENT → PAID`;
  - append a `PaymentEvent`, an audit event;
  - mark the reconcile job `SUCCEEDED`.
- If the guarded update finds the order already terminal, do not overwrite it;
  record the event and reconcile. A late success on a cancelled order is
  flagged for refund, never restocked or silently ignored.
- Respond `201` with the paid order **[PROPOSED]**. The browser shows the
  confirmation.

If T2 fails after the gateway succeeded, the attempt remains `PENDING`/`UNKNOWN`
and the reconcile job drives it to `PAID` (see §6).

---

## 5. Payment known failure

**Diagram:** attempt states
[`payment-attempt-state.mmd`](diagrams/payment-attempt-state.mmd) · order
states [`order-state.mmd`](diagrams/order-state.mmd)

A **known failure** is a definitive decline returned by the gateway. It is not
a timeout.

1. The dispatcher has already committed `INITIATED → PENDING` with
   `dispatched_at` before the gateway call (§4), so a known failure arrives for
   a `PENDING` attempt.
2. T2, in one guarded transaction:
   - `PaymentAttempt`: `PENDING → FAILED`;
   - restock every held item (`quantity_on_hand = quantity_on_hand + :qty`)
     only in the same transaction as that guarded transition;
   - `Order`: `PENDING_PAYMENT → PAYMENT_FAILED`;
   - append `PaymentEvent` + audit; resolve the reconcile job.
3. Response: `402 Payment Required` for a confirmed decline
   **[PROPOSED]**. `409` is used when the request conflicts with existing
   state (idempotency-key reuse with a different payload, or a terminal order)
   **[PROPOSED]**.
4. **Retry.** The client generates a **new** `Idempotency-Key`. The order-state
   diagram allows `PAYMENT_FAILED → PENDING_PAYMENT` for a new attempt. The new
   attempt revalidates availability and takes a **new** conditional stock hold.
   Reusing the old key returns the original failed attempt and does not charge
   again.

Restock happens exactly once per held attempt; the guarded attempt transition
prevents a duplicate T2 or reconcile worker from restocking twice.

---

## 6. Payment success with lost response

**Diagram:** [`flow-payment-unknown.mmd`](diagrams/flow-payment-unknown.mmd)
· [`SVG`](diagrams/flow-payment-unknown.svg)

The gateway may have charged successfully while the response was lost. The
system must not guess.

1. The adapter call times out or the connection drops after dispatch. The
   dispatch marker (`dispatched_at`) is already committed, so the charge may
   have happened.
2. T2:
   - `PaymentAttempt`: `PENDING → UNKNOWN`;
   - `Order` stays `PENDING_PAYMENT`;
   - **stock remains held** (no restock on uncertainty);
   - enqueue/shorten a `PAYMENT_RECONCILE` job.
3. Response: `202 Accepted` with a “payment processing / outcome unknown”
   status. The UI shows this as distinct from failure.
4. **Reconciliation** runs from any of:
   - the customer **inquiry** endpoint (read-repair),
   - the reconcile job triggered by the request,
   - the scheduled heartbeat.
5. The reconciler calls the adapter's `inquire(idempotency key)` and applies a
   guarded result:
   - confirmed success → attempt `UNKNOWN → SUCCEEDED`, order `PAID`;
   - confirmed failure → attempt `UNKNOWN → FAILED`, order `PAYMENT_FAILED`,
     restock only in that same guarded transaction;
   - inconclusive → stay `UNKNOWN`, reschedule with capped exponential backoff
     and jitter.
6. **Stale `INITIATED`** (crash before the dispatch marker): a reconciler must
   never call the gateway without the marker. After the grace period it locks
   the order then the attempt and cancels atomically: guarded
   `INITIATED → FAILED`, restock the held quantities, order `→ CANCELLED`
   (§8). If the order can no longer be cancelled, it reschedules with backoff
   and escalates after `max_attempts`. A dispatcher's later guarded
   `INITIATED → PENDING` then affects zero rows and makes no gateway call.

An **unresolved** `UNKNOWN` is never restocked and never marks the order
failed. It is a first-class state, not an alias for `FAILED` **[CONFIRMED]**;
only a definite inquiry result may move it to `SUCCEEDED` or `FAILED`, and a
`FAILED` transition restocks in the same guarded transaction.

---

## 7. Payment service unavailable

**Diagram:** attempt states
[`payment-attempt-state.mmd`](diagrams/payment-attempt-state.mmd)

The key distinction is **whether non-delivery is proven**.

| Case | Evidence | Attempt | Order | Stock | HTTP |
|---|---|---|---|---|---|
| Proven pre-dispatch unavailability | A pre-flight availability check (circuit open, connection refused) rejects before the dispatch marker is committed; no charge call is made | `INITIATED → FAILED` | `PAYMENT_FAILED` | Restock | `503` |
| Timeout / lost response after dispatch | `dispatched_at` is set; the request may have reached the gateway | `UNKNOWN` | Stays `PENDING_PAYMENT` | Held | `202` |

- `dispatched_at` is the boundary. Once it is set, only the adapter's proof of
  non-delivery can justify `PENDING → FAILED` and restock; otherwise the
  outcome is `UNKNOWN`.
- Pre-dispatch unavailability is a **known non-delivery**, so it is safe to
  fail and restock.
- A timeout is **not** proof of non-delivery, so it must become `UNKNOWN` and be
  reconciled.

This taxonomy is **[PROPOSED]** and is an **[UNRESOLVED]** owner question:
whether the adapter can always prove non-delivery, and which error classes are
guaranteed pre-dispatch. Until that is confirmed, the safe default is
`UNKNOWN` whenever delivery is uncertain. Owner confirmation is needed before
this becomes binding.

---

## 8. Cancellation and refund

**Diagrams:** order states [`order-state.mmd`](diagrams/order-state.mmd)
(note: “A cancellation request keeps the order PAID until the simulated refund
succeeds; a pending refund blocks shipment.”) and attempt states
[`payment-attempt-state.mmd`](diagrams/payment-attempt-state.mmd).

### Unpaid cancellation (`PENDING_PAYMENT`) **[PROPOSED]**

Allowed only when no attempt exists, the latest attempt is `FAILED`, or it is
`INITIATED` with `dispatched_at` unset. A `PENDING`, `UNKNOWN` or `SUCCEEDED`
attempt blocks cancellation with `409` until reconciled.

1. Lock the order, then the attempt (canonical lock order, `domain-model.md` §5).
2. `INITIATED` and undispatched: guarded `INITIATED → FAILED`, restock the exact
   quantities held by that attempt, and order `PENDING_PAYMENT → CANCELLED`, all
   in one transaction. The dispatcher's guarded `INITIATED → PENDING` then
   affects zero rows, so no gateway call is made.
3. `FAILED`: order `PENDING_PAYMENT|PAYMENT_FAILED → CANCELLED` with **no
   restock**; the failure transition already released the hold exactly once.
4. No attempt: order `→ CANCELLED` (there is no hold to release).
5. Append `PaymentEvent` and an audit row. A hold is never left behind by an
   `INITIATED` attempt, and an already-`FAILED` attempt is never restocked twice.

### Paid cancellation and refund

**Customer may cancel until shipped [CONFIRMED via ORDR-04]; refund is
simulated [CONFIRMED via CHCK-07].** For multi-store orders, Stage 1 interprets
“until shipped” as until **any** store fulfilment has shipped (the conservative
reading, matching the request guard below); the owner may confirm the
order-level reading instead **[PROPOSED]**.

#### Request

1. Authorize the order owner (or an administrator).
2. Lock the order and verify: `Order = PAID`; every
   `order_store_fulfilment` is `PENDING` (nothing shipped or delivered); and no
   live or succeeded refund exists (`PENDING`, `UNKNOWN` or `SUCCEEDED`).
   Otherwise reject with `409` and the blocking reason.
3. In the same transaction:
   - set `Order.cancel_requested_at`;
   - insert exactly one `Refund` (`PENDING`) for the order/attempt (the partial
     unique constraint enforces one live/succeeded refund). Stage 1 refunds are
     full-order only: `amount_paise = orders.total_paise` and it equals the
     succeeded attempt amount; a zero amount is rejected;
   - enqueue `REFUND_PROCESS`.
4. **The order stays `PAID`.** Respond `202` **[PROPOSED]**.

#### While the refund is pending

- Shipment transitions are guarded: a `PENDING`/`UNKNOWN` refund (or
  `cancel_requested_at`) blocks `PAID → SHIPPED`.
- The customer sees “cancellation in progress”, not “cancelled”.

#### Refund processing (`REFUND_PROCESS` job)

- Calls the mock refund idempotently with a refund key; the mock outcome is
  deterministic for that key.
- **Success:** in one guarded transaction, `Refund → SUCCEEDED`. Attempt
  `Order: PAID → CANCELLED`. If that guard succeeds and every fulfilment is
  still `PENDING`, restock the held items and append audit. If a fulfilment has
  shipped, do not cancel and do not restock: keep the derived order status
  (`PAID` while any fulfilment is `PENDING`, otherwise `SHIPPED`/`DELIVERED`),
  set `orders.refund_review_required = true`, and leave `cancel_requested_at`
  set. An administrator resolves the case with an audited action (record the
  return, then decide restock and order outcome).
- **Definite failure:** `Refund → FAILED`, **order stays `PAID`**. `FAILED` is
  terminal for that row; a retry is a **new refund row with a new key** (the
  partial unique excludes `FAILED`), created by an audited admin action or an
  automatic retry. The old row remains as ledger evidence, and
  `cancel_requested_at` is not silently cleared.
- **Unknown:** `Refund → UNKNOWN`, keep `cancel_requested_at`, retry with
  backoff; never restock until an inquiry resolves it to `SUCCEEDED`. An
  `UNKNOWN → FAILED` inquiry result permits a new refund row, and never
  restocks.

If the refund ultimately cannot succeed, an operator must decide whether to
retry or to clear the cancellation request and ship; this is not automatic
**[PROPOSED]**. No restock occurs on a failed or unknown refund.

---

## 9. Customer Account closure

**Diagram:** [`flow-account-closure.mmd`](diagrams/flow-account-closure.mmd)
· [`SVG`](diagrams/flow-account-closure.svg) · identity states
[`identity-lifecycle.mmd`](diagrams/identity-lifecycle.mmd)

**Blocked while outstanding orders exist [CONFIRMED]. Final-context closure
deletes the root Firebase identity; a later registration is a new lifecycle
[CONFIRMED].**

### Preconditions

- No outstanding customer obligations: any order in `PENDING_PAYMENT`, `PAID`
  or `SHIPPED`, or any pending/unknown refund, blocks closure with `409` and
  actionable reasons **[PROPOSED: refunds count as obligations]**. Terminal
  orders (`DELIVERED`, `CANCELLED`, `PAYMENT_FAILED`) do not block.

### Transaction

1. Mark the Customer Account `CLOSED`.
2. Delete the address book and cart/cart items (personal data).
3. Clear the Customer-context profile fields (for example display name and
   contact data). Do not clear the shared root identity email or `firebase_uid`
   while a Merchant context remains active.
4. Retain order snapshots: the order-owned delivery-address copy, items, prices
   and the stable (now anonymized) buyer reference are preserved. Order rows
   are never cascade-deleted.
5. If this was the **final active context** for the identity:
   - mark the root Identity `DELETED`;
   - clear the root email locally;
   - write the permanent HMAC-SHA256 tombstone (keyed by the server-side
     secret and a key version) in the **same transaction**;
   - enqueue `FIREBASE_DELETE_IDENTITY` with a payload of `identity_id` only.
   - `firebase_uid` is **retained** until the provider deletion job succeeds,
     then cleared; the job does not carry the raw UID.
6. Commit and append the lifecycle/audit event.

### After commit

- Respond `204` (closed locally) **[PROPOSED]**.
- Local authorization denies the closed context immediately, even while an
  already-issued Firebase ID token is still signature-valid.
- If a context remains (Merchant), the root identity is not deleted and the
  person can still use that context.
- No Firebase call is made on the request path. Provider deletion is attempted
  only by the durable `FIREBASE_DELETE_IDENTITY` job, not as a precondition for
  local denial. `firebase_uid` is retained until that job succeeds, then
  cleared.

---

## 10. Merchant Account closure

**Diagram:** identity states
[`identity-lifecycle.mmd`](diagrams/identity-lifecycle.mmd)

**Blocked while any `ACTIVE` store or outstanding seller obligation exists
[CONFIRMED]. No automatic cancellation, fulfilment or refund [CONFIRMED].**

### Preconditions

- All stores are `PAUSED` or `CLOSED`; at least one `ACTIVE` store → `409`.
- No outstanding seller obligations: unfulfilled/unshipped paid orders,
  pending refunds, or unresolved payment attempts attached to the merchant's
  stores.
- The merchant must **manually pause/close stores** and **resolve
  obligations** through the normal order/refund flows.

### Transaction

1. Mark the Merchant Account `CLOSED`.
2. Clear Merchant-context profile fields (for example display name/contact).
   Do not clear the shared root identity email or `firebase_uid` while a
   Customer context remains active.
3. Retain stores, products, inventory and orders; no cascade delete.
4. If this was the final active context: mark the Identity `DELETED`, clear the
   root email locally, write the keyed tombstone, and enqueue
   `FIREBASE_DELETE_IDENTITY` with `identity_id` only. `firebase_uid` is retained
   until the provider deletion job succeeds, then cleared.
5. Commit and audit.

The system never auto-closes stores, auto-cancels orders, auto-fulfils, or
auto-refunds to make a merchant eligible for closure. Closing the Merchant
Account does not close its stores. A `CLOSED` merchant context is retained for
order history and audit. If a Customer context remains, the root identity
survives.

---

## 11. Root identity deletion and failure recovery

**Diagram:** [`identity-lifecycle.mmd`](diagrams/identity-lifecycle.mmd)
· [`SVG`](diagrams/identity-lifecycle.svg)

The root deletion is triggered when the **final** active context closes
(§9/§10), or by an explicit identity-deletion operation **[PROPOSED]**.

### Local first

```
Tx: identity DELETED + email cleared + HMAC tombstone
    + FIREBASE_DELETE_IDENTITY job (payload: identity_id)
commit
  └─ local deny is now immediate and authoritative
  └─ firebase_uid retained until provider deletion succeeds, then cleared
```

Provider deletion happens **after** commit and cannot roll back the local decision.

### Firebase delete job

| Provider result | Job outcome | Access |
|---|---|---|
| Deleted | `SUCCEEDED` | Denied locally already |
| User not found | `SUCCEEDED` (already gone) | Denied locally |
| Transient (network, timeout, 5xx, rate limit) | Reschedule with capped backoff + jitter | Denied locally |
| Permanent/config error, or attempts exhausted | `DEAD_LETTER`; admin inspects and retries manually | Denied locally |

The job payload carries local IDs only (`identity_id`). No provider failure
ever restores local access. The tombstone is permanent (`expires_at = NULL`)
and is keyed by an HMAC digest, so it reveals nothing about the person.

### Re-registration

- Firebase creates a **new UID**. The old tombstone is keyed to the old
  subject, so the new identity is not denied.
- A new local Identity and new contexts are created: a **new lifecycle**.
- **No email reconnection**: the old orders are never reattached to the new
  identity by matching email. Email is mutable profile data, not an identity
  key.

---

## 12. Background job execution and reconciliation

**Diagram:** [`flow-background-jobs.mmd`](diagrams/flow-background-jobs.mmd)
· [`SVG`](diagrams/flow-background-jobs.svg)

### Job types

| Type | Enqueued by | Handler |
|---|---|---|
| `FIREBASE_DELETE_IDENTITY` | Final-context closure / identity deletion | Delete the Firebase user; user-not-found is success; retry transient errors. |
| `PAYMENT_RECONCILE` | Checkout T1; `UNKNOWN` outcome | Inquire the gateway; apply a guarded success/failure transition or reschedule. |
| `REFUND_PROCESS` | Paid cancellation request | Call the idempotent mock refund; guarded refund/order transition or reschedule. |

### Execution

1. A business transaction writes the job row **atomically** with the business
   change (transactional outbox). No job is lost if the API dies after commit.
2. Trigger: request-triggered dispatch after commit, and/or the Neon schedule
   trigger → Neon Function → HMAC-authenticated `POST /internal/jobs/run`. The
   Function forwards `X-Neon-Trigger-Invocation-Id`, signs the exact request it
   sends, relays the API's non-2xx status and `Retry-After` back to the trigger
   so it retries, and rejects invocations that lack trigger context.
3. Dispatcher:
   - reaps expired leases;
   - claims due jobs with `SELECT ... FOR UPDATE SKIP LOCKED` and sets
     `RUNNING`, `lease_expires_at`, `attempts = attempts + 1`, within a bounded
     max-jobs/max-time budget per tick;
   - runs each handler **idempotently** (guarded transitions, idempotency keys,
     `SUCCEEDED`/terminal checks); job payloads carry local IDs only, never
     provider UIDs, emails or subjects;
   - on success marks `SUCCEEDED` and sets `completed_at`; on retryable error
     reschedules with capped exponential backoff and jitter; after
     `max_attempts` moves to `DEAD_LETTER`;
   - returns a processed count.
4. **At-least-once [PROPOSED]:** a crash between side effect and commit may run
   a handler twice. Duplicate execution must be harmless.
5. **Manual admin retry:** an administrator can requeue a dead-lettered job;
   the action is audited with actor, job ID and outcome.

The heartbeat carries no payload and is not a queue. Correctness rests on the
durable rows; the schedule is only a safety net for low-traffic periods.
Completed jobs are retained per the operational retention policy
(`domain-model.md` §9); `DEAD_LETTER` jobs remain until an administrator
resolves them.

---

## 13. Inventory adjustment, admin order operations and delivery actor

These short flows cover the transaction-table rows that the longer journeys do
not reach.

### Inventory adjustment (MERC-05) **[PROPOSED]**

A merchant adjusts `inventory.quantity_on_hand` for a product in its own store
in one transaction: lock the inventory row, apply the new count with the
`quantity_on_hand >= 0` check, and append an audit event with actor, product,
prior count and next count. It never releases or creates a stock hold for an
in-flight order and never creates a reservation.

### Admin order operations (ADMN-05) **[PROPOSED, action list U-06]**

An administrator may read all orders. It may perform only the support actions
approved under U-06 (for example trigger payment reconciliation, retry a
dead-lettered payment/refund job, or resolve a `refund_review_required` case).
Each action is a guarded state change plus an
`audit_events` row in one transaction. An administrator never impersonates a
customer or merchant, never overwrites a payment ledger row, and every
privileged action is audited with actor, action, target and result.

### Delivery actor **[UNRESOLVED U-05]**

Who marks a fulfilment `DELIVERED` (customer, administrator or merchant) is not
decided. Until it is, a `SHIPPED` order is an outstanding obligation and blocks
Customer Account closure.

---

## Cross-flow invariants

- An order is never both restocked and still held: restock happens only on a
  confirmed failure or confirmed refund, inside the same guarded transaction.
- An unresolved `UNKNOWN` never restocks and never marks the order failed; only
  a definite inquiry may resolve it, and `UNKNOWN → FAILED` restocks in the same
  guarded transaction.
- Every state transition is conditional on the expected prior state.
- Every customer query is scoped by `customer_account_id`; every merchant query
  by `merchant_account_id`; a foreign resource is a non-disclosing 404.
- Order, item, fulfilment and payment history is retained; closure archives or
  anonymizes, never cascade-deletes.
- Local authorization denial does not wait for Firebase.
