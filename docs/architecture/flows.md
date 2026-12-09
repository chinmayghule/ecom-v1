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

> **STALE SVGs.** The Mermaid renderer policy is approved (pinned,
> security-reviewed, isolated, and not a runtime dependency), but no renderer
> has been selected, installed or verified in this round. The `.mmd` sources
> were corrected and the SVG files were not re-rendered, so every SVG link below
> still shows a superseded design and is **not** a render of the current source.
> The `.mmd` source is authoritative until the diagrams are re-rendered.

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

**Firebase Auth is the credential provider, in one Firebase project
[CONFIRMED]. The local API is the application identity authority [CONFIRMED].**

### Steps

1. **Open a protected deep link.** The web app receives a path such as
   `/orders/<id>`. It validates `returnTo` as a same-origin relative path and
   stores it for the session. Absolute, protocol-relative or external URLs are
   discarded to prevent open redirects **[PROPOSED]**.
2. **Sign up or sign in.** The browser uses the Firebase client SDK for the
   single Firebase project (email/password first). The app collects a **required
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
   - **Revocation is hybrid [CONFIRMED, U-12 resolved 2026-12-08]:** local
     account-state checks run on every protected request; Firebase revocation
     checks (`checkRevoked`) run for admin routes and sensitive operations; when
     a required privileged check is unavailable the request **fails closed**.
5. **Identity load.** The guard loads the local Identity by `firebase_uid`.
   - **Automatic provisioning from `GET /me` is NOT approved.** A first
     authenticated request does not create an Identity as a side effect.
   - **Explicit provisioning is owner-approved and fail-closed [U-18 resolved,
     2026-12-08].** The flow is: verify the token; verify with the Firebase Admin
     SDK that the Firebase user actually exists; then, in one transaction,
     check the temporary pending-deletion record (`pending_identity_deletions`,
     one row per identity; `domain-model.md` §2.3) and insert the Identity
     guarded by UID uniqueness, so a concurrent finalization cannot race between
     the check and the insert. The same transaction rejects a UID that is
     present in `admin_accounts` (`domain-model.md` §2.4; **[PROPOSED]** control,
     not enforced by the current schema). A deleted local identity whose
     external deletion is still pending must **not** be re-provisioned. If the
     provider is unavailable the request **fails closed**. There is no permanent
     HMAC tombstone: the pending-deletion record and provider UID are retained
     only until Firebase deletion is confirmed, then the UID and pending marker
     are cleared. No email-based reconnection.
   - **Contexts are not created implicitly.** A Customer or Merchant context is
     created by the explicit onboarding action with its required display name.
     An identity may exist with no context and may browse public pages.
   - **Orphan Firebase identities may remain [CONFIRMED, M7 resolved
     2026-12-08].** A Firebase identity without a completed local context is
     not deleted automatically: there is no automatic orphan-identity
     deletion. An authenticated deletion path (for example
     `DELETE /api/v1/me/identity`) lets a user remove an identity that never
     completed provisioning, using the same fail-closed guards as other
     identity operations. Orphans may browse public pages.
   - The root identity email is refreshed only from verified token/profile data
     (email verification is required before protected account usage; owner,
     2026-12-08). A display name is stored on the context being created
     (Customer or Merchant), so closing one context does not erase the other's
     profile. Neither field ever grants or revokes a role.
6. **Context response.** The API returns the root identity and its active
   Customer and/or Merchant contexts (no provider subject, deletion internals or
   lifecycle internals).
7. **Post-login routing.**

   | Active contexts | Destination |
   |---|---|
   | None | Storefront, with an explicit “Create account” or “Start selling” prompt |
   | Customer only | `returnTo` if valid and authorized, else the storefront |
   | Merchant only | Merchant workspace |
   | Both | Storefront, with an explicit **“Open merchant workspace”** action that opens in a new tab |
   | Admin (same Firebase project; separate Firebase user record) | `/admin` console; the local `AdminAccount` is the authority; never mixed with ordinary routing |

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

**[CONFIRMED owner decision, 2026-12-08]** Email verification is required
before protected account usage. An unverified identity may sign in and browse
public pages but cannot use protected account features. The exact protected
route list is an implementation detail.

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

| State | Meaning | New orders | Order access |
|---|---|---|---|
| `ACTIVE` | Normal trading. | Yes | Yes |
| `PAUSED` | Merchant temporarily paused. | **No [CONFIRMED]** | Yes; obligations remain resolvable |
| `CLOSED` | Irreversible closure. | No | Read-only history (view only; no completion or refund) |

- The only lifecycle is `ACTIVE → PAUSED → CLOSED`, plus `PAUSED → ACTIVE`
  **[CONFIRMED]**. There is **no direct `ACTIVE → CLOSED`** and no
  `CLOSED → ACTIVE`.
- `PAUSED` accepts **no new orders**; existing obligations stay resolvable
  while paused **[CONFIRMED]**.
- A store **cannot be `CLOSED` while seller obligations remain** **[CONFIRMED]**.
- **No automatic cleanup or automation.** Closing a store does not delete
  products, images, inventory rows or orders, and nothing auto-closes a store.
- A **closed store leaves read-only history access** to its orders: the merchant
  can view them but cannot complete, refund or create new products. Because
  closure requires all seller obligations to be resolved first, no in-flight
  work remains.
- A Merchant Account may own multiple Stores and closes only after **every**
  store is `CLOSED` and no outstanding seller obligation remains
  **[CONFIRMED]**. A `PAUSED` store does not satisfy this gate.

### Closure verification

Store closure (`PAUSED → CLOSED`, reached only after `ACTIVE → PAUSED`) is
**not a single click** **[CONFIRMED, U-19 resolved 2026-12-09]**. It requires an
explicit multi-step verification, and `CLOSED` remains irreversible. The owner
selected: type the **exact Store name**, tick **explicit consequence-acknowledgement
checkboxes** (irreversible, no further trading, obligations already resolved,
read-only history retained) and complete a **recent Firebase re-authentication**.
The API validates the whole proof server-side and audits the closure; **email OTP
is not used**.

---

## 4. Checkout success

**Diagram:** [`flow-checkout-success.mmd`](diagrams/flow-checkout-success.mmd)
· [`SVG`](diagrams/flow-checkout-success.svg) · order states
[`order-state.mmd`](diagrams/order-state.mmd) · attempt states
[`payment-attempt-state.mmd`](diagrams/payment-attempt-state.mmd)

**Customer only, authenticated [CONFIRMED]. Carts never reserve stock
[CONFIRMED].** The canonical endpoint is **`POST /api/v1/checkout`**
**[CONFIRMED, M6 resolved 2026-12-08]**. The request body carries `storeId`,
an idempotency key and the client's `expected_total_paise`; the Customer
identity comes **only from the verified authenticated session**, never from the
client.

Each Customer has **one persistent cart per Store**. Checkout submits exactly
one Store's cart and creates **one independent Order for that Store**, with its
own payment attempt and order-level fulfilment lifecycle (the order status). There is **no combined
multi-store checkout and no cross-merchant splitting**; shipping is charged per
Store order [CONFIRMED].

### Placement operation and lease [CONFIRMED, M6 resolved]

An **order-placement operation** is the short-lived act of creating one order.
It is distinct from the **persistent Order** it creates and from that order's
**independent PaymentAttempts**.

- **One placement operation per Customer at a time, across ALL Stores,**
  enforced by a **database-backed, atomic, expiring lease**
  (`checkout_placement_lease`). The lease is acquired **before the cart/store
  locks**.
- **Persisted operation state and idempotency are the duplicate-safety
  authority.** Lease expiry alone must **never** create a duplicate order: a
  crashed holder's operation is reconciled from its persisted state, not
  blindly re-run.
- The lease is **released after T1 commits** (order and initial payment attempt
  durably recorded) **or on definitive failure**.
- It is **not held across the gateway call**, and not while payment is
  `PENDING` or `UNKNOWN`. An `UNKNOWN` payment **must not retain the lease**, so
  the Customer can place another order at another Store.

### T1 — create the order (one transaction)

1. Require an `Idempotency-Key` and the client's `expected_total_paise` (the
   total the customer saw). `storeId` selects the one Store cart.
   - The idempotency scope is `checkout:<customer_account_id>`; a key is unique
     within that scope, so two customers may reuse the same string.
   - If the key already exists in that scope, return the stored outcome
     (order/attempt) without charging again.
   - If the same key is reused with a different request hash, return `409`
     **[PROPOSED]**.
2. In one transaction, first acquire the Customer's placement lease (above),
   then lock in a fixed order: the `ACTIVE` customer account `FOR SHARE` (so
   closure waits), the Store cart `FOR UPDATE`, the Store `FOR SHARE` by ID, the
   products `FOR SHARE` by ID, then the inventory rows `FOR UPDATE` by ascending
   `product_id`. Re-check that the account, store and product are still sellable
   after the locks.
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
   - `Order` with `PENDING_PAYMENT`, `store_id` and `store_name_snapshot` (the
     Order belongs to exactly one Store);
   - `OrderItem` rows with purchase-time snapshots (product title, unit price);
   - `PaymentAttempt` `INITIATED` (not yet dispatched);
   - the idempotency record;
   - a `PAYMENT_RECONCILE` job (due after a grace period).
6. Commit. From here the stock hold exists even if the process dies. Release
   the placement lease after this commit, because the order and initial
   `INITIATED` payment attempt are now durably recorded; release it on rollback
   or any definitive failure too.

### Dispatch marker (short transaction, before the external call)

The dispatcher locks the attempt, sets `dispatched_at = now()` and commits
`INITIATED → PENDING` **before** calling the gateway. This is the durable
boundary between "never sent" and "may have been charged". A crash before this
commit leaves `INITIATED`; a crash after it leaves `PENDING` and is reconciled.
The placement lease is already released and is **never** held across this call.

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
     only in the same transaction as that guarded transition (a known failure
     is a proven failure; U-07 and U-16 resolved);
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
   - the scheduled wake-up tick.
5. The reconciler calls the adapter's `inquire(idempotency key)` and applies a
   guarded result:
   - confirmed success → attempt `UNKNOWN → SUCCEEDED`, order `PAID`;
   - confirmed failure → attempt `UNKNOWN → FAILED`, order `PAYMENT_FAILED`,
     restock only in that same guarded transaction;
   - inconclusive → stay `UNKNOWN`, reschedule with capped exponential backoff
     and jitter.
   **Inquiry is capped at six payment attempts or 24 hours, whichever limit is
   reached first, then audited manual review with evidence and no additional
   administrator powers (owner, 2026-12-08; U-15 resolved). Inventory stays held
   while the outcome is inconclusive and is released only on a proven failure
   (U-16 resolved).** Exhausting retries or an inquiry timeout never makes the
   attempt `FAILED`.
   - **Manual-review evidence [CONFIRMED, U-15 resolved]:**
     - *Success:* a terminal inquiry result `SUCCEEDED` with amount, provider
       reference, timestamp and matching idempotency key, corroborated by the
       local ledger.
     - *Failure:* a terminal `FAILED`/declined result with no successful charge,
       or provider confirmation that no charge exists.
     - A timeout, a missing inquiry or `UNKNOWN` is **not** evidence. An
       administrator can neither manufacture an outcome nor override
       insufficient evidence.
   - **Messaging while unresolved:** the customer sees “payment is being
     confirmed, do not retry”; the merchant sees the order as not fulfilable;
     the administrator works the aged review queue. After a proven success or
     failure the ordinary confirmation/failure message applies.
   - **Audit:** actor, attempt, prior state, evidence references, disposition
     and timestamp.
6. **Stale `INITIATED`** (crash before the dispatch marker): a reconciler must
   never call the gateway without the marker. `PAYMENT_RECONCILE` includes
   stale undispatched `INITIATED` attempts. After the grace period the proposed
   handling locks the order then the attempt and cancels atomically: guarded
   `INITIATED → FAILED`, restock the held quantities, order `→ CANCELLED`
   (§8) **[PROPOSED; restock only because the undispatched attempt is a proven
   failure, consistent with U-07 and U-16]**. If the order can
   no longer be cancelled, it reschedules with backoff and escalates to manual
   review after `max_attempts`; it is not marked `FAILED` merely for exhausting
   retries. A dispatcher's later guarded `INITIATED → PENDING` then affects zero
   rows and makes no gateway call.

An **unresolved** `UNKNOWN` is never restocked and never marks the order
failed. It is a first-class state, not an alias for `FAILED` **[CONFIRMED]**;
only a definite inquiry result may move it to `SUCCEEDED` or `FAILED`. A
`FAILED` transition restocks only because it is a proven failure, in the same
guarded transaction (U-16 resolved). An inquiry timeout or exhausted retries
leave it `UNKNOWN`, never `FAILED`.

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

**Proven failure versus `UNKNOWN` [CONFIRMED, U-07 resolved 2026-12-08].** Only
a proven failure releases inventory; an ambiguous outcome retains the hold.
Before dispatch, non-delivery must be **proven by the adapter** (for example a
pre-flight availability check that rejects before the dispatch marker is
committed). Once `dispatched_at` is set, anything without proof of non-delivery
is `UNKNOWN`. The adapter contract must make this pre-dispatch/ambiguous
boundary explicit. The safe default is `UNKNOWN` whenever delivery is uncertain,
and a timeout never becomes `FAILED`.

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

1. Lock the order, then the attempt (canonical lock order, which includes
   `checkout_placement_lease` on the checkout path; `domain-model.md` §5).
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
simulated [CONFIRMED via CHCK-07].** Each Order belongs to exactly one Store and
its status is the fulfilment lifecycle, so “until shipped” is read from the
order's own status; the request guard below enforces it **[PROPOSED]**.

#### Request

1. Authorize the order owner (or an administrator).
2. Lock the order and verify: `Order = PAID` (the order has not shipped); and
   no live or succeeded refund exists (`PENDING`, `UNKNOWN` or `SUCCEEDED`).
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
- **Success:** in one guarded transaction, `Refund → SUCCEEDED` and
  `Order: PAID → CANCELLED`. If that guard succeeds, restock the held items and
  append audit (a confirmed refund is a proven outcome). If the order has
  already shipped (`SHIPPED`/`DELIVERED`), the `PAID → CANCELLED` guard fails:
  do not cancel and do not restock; keep the order status, set
  `orders.refund_review_required = true`, and leave `cancel_requested_at` set.
  An administrator resolves the case through audited manual review with
  evidence (owner, 2026-12-08; U-06 resolved); no additional payment powers are
  authorised.
- **Definite failure:** `Refund → FAILED`, **order stays `PAID`**. `FAILED` is
  terminal for that row; a retry is a **new refund row with a new key** (the
  partial unique excludes `FAILED`), created by an audited admin action or an
  automatic retry **[PROPOSED]**. The six-attempt/24-hour cap was an
  owner decision for payment inquiry (2026-12-08), not explicitly extended to
  refunds; refund exhaustion is handled by audited manual review. The old row
  remains as ledger evidence, and `cancel_requested_at` is not silently cleared.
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
5. If this was the **final active context** for the identity, the same local
   transaction:
   - marks the root Identity `DELETED` with a durable **pending-deletion
     marker** (external deletion pending);
   - denies access and blocks provisioning/re-provisioning while the marker is
     present;
   - clears the root email locally;
   - records a **temporary pending-deletion record** row in `pending_identity_deletions` (owner, 2026-12-08: there is no permanent HMAC-SHA256 tombstone; `domain-model.md` §2.3);
   - retains `firebase_uid` until provider deletion is confirmed, so recovery can identify the external user, then clears it. No job payload carries the raw UID.
6. Commit and append the lifecycle/audit event. The pending-deletion marker is
   durable before any external call.

### Pending-deletion record lifecycle

The record is temporary: a `pending_identity_deletions` row is created at closure, `provider_deletion_confirmed_at` is set when the Firebase delete job reports deleted or user-not-found, and in that same transaction `identities.firebase_uid` is cleared and the row is deleted. Until then it blocks provisioning and keeps access denied. It is not a permanent tombstone and is never used to reconnect by email.

### After commit

- Respond `204` (closed locally) **[PROPOSED]**.
- Local authorization denies the closed context immediately, even while an
  already-issued Firebase ID token is still signature-valid. **A valid ID
  token proves authentication only, not that the external identity still
  exists.**
- If a context remains (Merchant), the root identity is not deleted and the
  person can still use that context.
- **Synchronous provider attempt:** outside the transaction, the API attempts
  the Firebase delete with limited retries. On success, clear `firebase_uid`
  and the pending marker.
- **Durable fallback:** if the synchronous attempt fails, a
  `FIREBASE_DELETE_IDENTITY` job guarantees a background retry. Crash recovery
  covers the window between the local commit and queueing: the durable pending
  marker lets a recovery sweep enqueue the job, so a crash cannot strand the
  external identity.
- Access stays denied while deletion is pending. Failed deletion may leave the
  external identity alive for ~24h or more; this is an accepted portfolio
  trade-off **[CONFIRMED]**.

---

## 10. Merchant Account closure

**Diagram:** identity states
[`identity-lifecycle.mmd`](diagrams/identity-lifecycle.mmd)

**Blocked while any store is not `CLOSED` or any outstanding seller obligation
exists [CONFIRMED]. No automatic cancellation, fulfilment or refund
[CONFIRMED].**

### Preconditions

- **Every** store is `CLOSED`; any `ACTIVE` or `PAUSED` store → `409`
  **[CONFIRMED]**.
- No outstanding seller obligations (defined in
  [ADR-007](decisions/ADR-007-store-lifecycle-closure.md)): no non-terminal
  order (`PENDING_PAYMENT`, `PAID`, `SHIPPED`), pending/`UNKNOWN` refund or
  unresolved payment attempt remains for the merchant's stores.
- The merchant must **manually close stores** (through `PAUSED`; there is no
  `ACTIVE → CLOSED` shortcut) and **resolve obligations** through the normal
  order/refund flows.

### Transaction

1. Mark the Merchant Account `CLOSED`.
2. Clear Merchant-context profile fields (for example display name/contact).
   Do not clear the shared root identity email or `firebase_uid` while a
   Customer context remains active.
3. Retain stores, products, inventory and orders; no cascade delete.
4. If this was the final active context: mark the Identity `DELETED` with the
   durable pending-deletion record, clear the root email locally (no permanent
   HMAC tombstone; owner, 2026-12-08). `firebase_uid` is retained until provider
   deletion is confirmed, then cleared. After commit, the synchronous Firebase delete attempt with limited
   retries and the durable `FIREBASE_DELETE_IDENTITY` fallback follow §9.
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
Tx: identity DELETED + pending-deletion record + email cleared
commit
  └─ local deny is now immediate and authoritative
  └─ firebase_uid retained until provider deletion is confirmed, then cleared
```

Provider deletion happens **after** commit and cannot roll back the local
decision.

### Provider deletion attempt

1. **Synchronous attempt** outside the transaction with limited retries.
2. **Durable fallback:** on failure, a `FIREBASE_DELETE_IDENTITY` job retries in
   the background.
3. **Crash recovery:** the pending-deletion marker is durable, so a crash
   between the local commit and queueing is swept and the job is enqueued.
4. Access stays denied while the marker is pending. A failed deletion may leave
   the external identity alive for ~24h or more; this is an accepted portfolio
   trade-off **[CONFIRMED]**.

### Firebase delete job

| Provider result | Job outcome | Access |
|---|---|---|
| Deleted | `SUCCEEDED` | Denied locally already |
| User not found | `SUCCEEDED` (already gone) | Denied locally |
| Transient (network, timeout, 5xx, rate limit) | Reschedule with capped backoff + jitter | Denied locally |
| Permanent/config error, or attempts exhausted | `DEAD_LETTER`; admin inspects and retries manually | Denied locally |

The job payload carries local IDs only (`identity_id`). No provider failure
ever restores local access. There is **no permanent HMAC tombstone** (owner,
2026-12-08); the pending-deletion record is temporary and stores no raw UID or
email.

### Re-registration

- Firebase creates a **new UID**. The old pending-deletion record ends once
  provider deletion is confirmed, so the new identity is not denied.
- A new local Identity and new contexts are created: a **new lifecycle**.
- **No email reconnection**: the old orders are never reattached to the new
  identity by matching email. Email is mutable profile data, not an identity
  key.

### Orphan Firebase identities (M7)

A Firebase identity that never completed local provisioning may remain indefinitely: there is **no automatic orphan-identity deletion** (an eager cleanup could delete an identity mid-provisioning). An authenticated deletion path (for example `DELETE /api/v1/me/identity`) lets such a user remove the identity, with the same fail-closed guards as other identity operations. Orphans may browse public pages; they have no protected account access.

---

## 12. Background job execution and reconciliation

**Diagram:** [`flow-background-jobs.mmd`](diagrams/flow-background-jobs.mmd)
· [`SVG`](diagrams/flow-background-jobs.svg)

### Job types

| Type | Enqueued by | Handler |
|---|---|---|
| `FIREBASE_DELETE_IDENTITY` | Final-context closure / identity deletion | Delete the Firebase user; user-not-found is success; retry transient errors. |
| `PAYMENT_RECONCILE` | Checkout T1; `UNKNOWN` outcome; stale undispatched `INITIATED` | Inquire the gateway; apply a guarded success/failure transition or reschedule; never turn a timeout into `FAILED`. |
| `REFUND_PROCESS` | Paid cancellation request | Call the idempotent mock refund; guarded refund/order transition or reschedule. |
| `NOTIFICATION_FANOUT` | Large notification fan-out (for example gallery deletion or an all-administrator alert) | Re-resolve recipients from the database and insert notification rows idempotently (`ON CONFLICT DO NOTHING`) in a bounded batch (ADR-018). |
| `NOTIFICATION_PURGE` | Retention purge | Delete notification rows older than the current `notifications_retention_days` setting in bounded batches; the setting is read at run time and the in-process cache is invalidated when an administrator updates it (ADR-018). |

### Execution

1. A business transaction writes the job row **atomically** with the business
   change (transactional outbox). No job is lost if the API dies after commit.
2. **Trigger [CONFIRMED, U-08/M4 resolved 2026-12-08]:** request-triggered
   dispatch after commit **alongside** scheduled recovery. The `cron-job.org`
   scheduler makes **two daily requests**, the **second 2–5 minutes after the
   first**; exact clock times are an operational setting. `cron-job.org` sends
   an authenticated HTTPS `POST` with a secret custom header (never a secret in
   the URL or repository) to a protected endpoint. It is a **wake-up/dispatch
   trigger, not the processor**. Due work is persisted and processed in
   bounded batches. Execution is **best effort**: both scheduled requests may
   fail on a cold start and later runs recover; the system does not claim
   guaranteed execution. Retries stop after **six attempts or 24 hours**,
   whichever comes first, then move to evidence-backed manual review.
3. **Protected endpoint [CONFIRMED]:** starts bounded processing in the
   existing backend and acknowledges promptly (`202`/`200`). The response means
   the request was **accepted, not that jobs succeeded**. It must not falsely
   claim acceptance: `401`/`403` for authentication failure, `429` when
   rate-limited, `503` when not ready.
4. **Dispatcher (same backend):**
   - reaps expired leases;
   - claims due jobs with `SELECT ... FOR UPDATE SKIP LOCKED` and sets
     `RUNNING`, `lease_expires_at`, `attempts = attempts + 1`, within a bounded
     max-jobs/max-time budget per tick;
   - runs each handler **idempotently** (guarded transitions, idempotency keys,
     `SUCCEEDED`/terminal checks); job payloads carry local IDs only, never
     provider UIDs, emails or subjects;
   - on success marks `SUCCEEDED` and sets `completed_at`; on retryable error
     reschedules with capped exponential backoff and jitter; after
     `max_attempts` (six attempts or 24 hours, whichever first) moves to
     `DEAD_LETTER`;
   - returns a processed count.
5. **At-least-once [PROPOSED]:** a crash between side effect and commit may run
   a handler twice. Duplicate execution must be harmless.
6. **Manual admin retry:** an administrator can requeue or re-drive a
   dead-lettered job from the background-processes dashboard; the action is
   audited with actor, job ID and outcome and is rate-limited (U-06 resolved;
   [ADR-011](decisions/ADR-011-durable-postgres-job-queue.md)).

**PostgreSQL is the durable queue [CONFIRMED].** There is no queue plugin,
separate worker or background module. The host may sleep, restart or terminate;
correctness rests on the durable rows, leases, idempotency and guarded
transitions, not on the process staying alive. Concurrent or repeated ticks
must not duplicate work. The schedule is only a wake-up for low-traffic
periods. Completed jobs are retained per the operational retention policy
(`domain-model.md` §9); `DEAD_LETTER` jobs remain until an administrator
resolves them.

### Administrative background-processes dashboard [CONFIRMED, U-06 resolved]

The admin console provides an operational dashboard for background processes:
**trigger history, queue health, job detail**, a **manual trigger**, and
**audited retry/re-drive of dead-lettered jobs**
([ADR-011](decisions/ADR-011-durable-postgres-job-queue.md)). Manual actions are
rate-limited and audited, and payloads are redacted (no secrets, provider UIDs,
emails or raw payloads). These are operational actions, not arbitrary business
state overrides.

### Code organisation [U-20 resolved, 2026-12-09]

The owner decided **one Jobs module with internal services**: a dispatcher, a
handler registry and an admin query/trigger service, with handler
implementations owned by their domain modules and **no separate deployment or
worker** (U-20 resolved).

---

## 13. Inventory adjustment, admin operations and delivery confirmation

These short flows cover the transaction-table rows that the longer journeys do
not reach.

### Inventory adjustment (MERC-05) **[PROPOSED]**

A merchant adjusts `inventory.quantity_on_hand` for a product in its own store
in one transaction: lock the inventory row, apply the new count with the
`quantity_on_hand >= 0` check, and append an audit event with actor, product,
prior count and next count. It never releases or creates a stock hold for an
in-flight order and never creates a reservation.

### Admin operations (ADMN-01/02/05) **[CONFIRMED scope; per-action design PROPOSED]**

Administrators use the **same Firebase project** but have **separate Firebase
user records**; the local `AdminAccount` is the authority. There is no
allowlist or claims-based admin, no public admin signup, and no escalation path
**[CONFIRMED]**. The admin guard must reject a UID that also has an ordinary
`identities` row, and ordinary provisioning must reject a UID present in
`admin_accounts`. This disjointness is a **[CONFIRMED]** invariant, but the
current schema does not enforce it; the cross-guards and a database-level
defense-in-depth control are **[PROPOSED]** (`domain-model.md` §2.4,
[ADR-002](decisions/ADR-002-admin-identity-isolation.md)).

An administrator may read all orders. The confirmed **minimum operational
scope** (U-06 resolved, 2026-12-08) is:

- account/identity visibility and session revocation;
- merchant/store/obligation visibility;
- product takedown;
- category management;
- image-gallery management;
- order/payment/job visibility;
- audit history.

There are **no broad arbitrary state overrides** and no unnecessary admin
powers. Two explicitly owner-requested exceptions sit alongside that minimum and
are not arbitrary overrides:

- the background-processes dashboard may trigger the dispatcher and
  retry/re-drive dead-lettered jobs (audited and rate-limited;
  [ADR-011](decisions/ADR-011-durable-postgres-job-queue.md)); and
- delivery corrections are evidence-backed and audited
  ([ADR-019](decisions/ADR-019-order-delivery-confirmation.md)).

Product takedown or merchant archive affects only new purchases and listing;
existing orders are unaffected and remain fulfilable and refundable. Merchant
product `ARCHIVED` status still exists
([ADR-014](decisions/ADR-014-product-catalogue-and-media.md)). Each action is a
guarded state change (where it changes state) plus an `audit_events` row in one
transaction. An administrator never impersonates a customer or merchant, never
overwrites a payment ledger row, and every privileged action is audited with
actor, action, target and result.

**Admin sign-in is passwordless email-link [CONFIRMED, U-02 resolved]**;
ordinary users may use email/password.

### Delivery confirmation (U-05 resolved; [ADR-019](decisions/ADR-019-order-delivery-confirmation.md))

The **system/simulated carrier confirms delivery** and drives
`SHIPPED → DELIVERED`; no human self-declaration drives it. A **customer may
confirm receipt** (a separate corroborating fact, not the `DELIVERED` trigger)
**or report an issue** (opens a review entry; it does not silently un-deliver
the order or reopen payment). **Admin corrections require recorded evidence and
are audited** with actor, prior state, new state, evidence reference, reason and
timestamp. A **merchant cannot self-declare delivery**; it may only mark an
order shipped with carrier and tracking reference. A `SHIPPED` order remains an
outstanding obligation until it is delivered or cancelled, but the delivery
actor is no longer ambiguous.

---

## 14. In-app notifications

**Reference:** [ADR-018](decisions/ADR-018-in-app-notifications.md) ·
[`notifications.md`](notifications.md)

Notifications are **in-app only [CONFIRMED]**: no email, SMS, push, webhook or
third-party delivery provider. Firebase Authentication's essential emails
(address verification and passwordless admin sign-in) are the only emails.

- **Creation is idempotent.** A business transaction (small fan-out, written in
  the same transaction) or a durable `NOTIFICATION_FANOUT` job (larger fan-out)
  creates notification rows keyed by a `dedupe_key`, with **one row per
  recipient**. Retries do not duplicate.
- **Recipients are server-derived**, never client-supplied: the order's
  customer, the order's Store merchant, or active administrators. A client
  never passes a recipient or recipient list.
- **Read state is per recipient:** `UNREAD` (`read_at IS NULL`) → `READ`
  (`read_at` set once); dismiss deletes the row. There is no shared read state.
- Delivery means the row becomes visible through the principal-scoped read API;
  there is no push. Notifications are UI/operational state, purged under an
  admin-configurable retention (default 30 days, bounds 1–365, persisted in
  `system_settings`) and deleted when the account context closes; the audit log
  remains the durable record.

**Example - gallery-asset deletion fan-out.** An administrator deletes a gallery
image. Gallery assets are delete-only
([ADR-014](decisions/ADR-014-product-catalogue-and-media.md)): the deleted URL
may leave product references unavailable, the frontend renders a “no image
found” fallback, there is no automatic reassignment, and deletion is not
prevented. The transaction writes a fan-out job (or rows directly for a small
set); the worker re-resolves the affected merchants and inserts one notification
per merchant with a dedupe key derived from the image and event, so retries do
not duplicate.

---

## Cross-flow invariants

- An order is never both restocked and still held: if restocked, it happens
  only on a confirmed failure or confirmed refund, inside the same guarded
  transaction (U-16 resolved: an inconclusive outcome keeps the hold).
- An unresolved `UNKNOWN` never restocks and never marks the order failed; only
  a definite inquiry may resolve it, and `UNKNOWN → FAILED` restocks in the same
  guarded transaction.
- Every state transition is conditional on the expected prior state.
- Store lifecycle is `ACTIVE → PAUSED → CLOSED` (or `PAUSED → ACTIVE`); there is
  no `ACTIVE → CLOSED`, and a `PAUSED` store takes no new orders.
- One Store cart produces one Store order; there is no combined multi-store
  checkout or cross-merchant splitting.
- Every customer query is scoped by `customer_account_id`; every merchant query
  by `merchant_account_id`; a foreign resource is a non-disclosing 404.
- Order, item and payment history is retained; closure archives or
  anonymizes, never cascade-deletes.
- Local authorization denial does not wait for Firebase. A valid Firebase ID
  token does not prove the external identity still exists, and a
  pending-deletion marker keeps access denied.
- A job trigger response means accepted, not succeeded; the endpoint never
  falsely claims acceptance.
- A checkout placement lease is neither the Order nor a PaymentAttempt: it
  serializes one placement operation per Customer across all Stores, is
  released after T1 commit or definitive failure, is never held across the
  gateway call or while payment is `PENDING`/`UNKNOWN`, and lease expiry alone
  never creates a duplicate order (persisted operation state and idempotency
  are the duplicate-safety authority).
- Notifications are addressed only to server-derived recipients, with one row
  per recipient, and creation is idempotent on
  `(recipient_kind, recipient_id, dedupe_key)`; a client never supplies a
  recipient.
- Delivery is recorded by the system/simulated carrier; a customer may confirm
  receipt or report an issue, a merchant cannot self-declare delivery, and an
  admin correction requires evidence and audit (U-05 resolved).
- This is a portfolio project: there is no jurisdiction-specific
  legal-retention policy (U-03 resolved). Business records are retained for
  referential integrity and operational history, not for a legal period.
