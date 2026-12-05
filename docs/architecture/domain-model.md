# Domain Model

**Status:** proposed for owner review. Not approved.
**Date:** 2026-12-05
**Scope:** target logical data model for ecom-v1. This document does not define Prisma schema, migrations or deployment changes.

Labels follow the baseline convention: **[CONFIRMED]** is an owner decision or accepted requirement; **[PROPOSED]** is a technical recommendation needing approval; **[UNRESOLVED]** is a genuine owner decision.

Entity relationship diagram: [`erd.svg`](diagrams/erd.svg) (rendered) · [`erd.mmd`](diagrams/erd.mmd) (Mermaid source).

![Entity relationship diagram](diagrams/erd.svg)

Related lifecycle diagrams: [`identity-lifecycle.mmd`](diagrams/identity-lifecycle.mmd), [`store-lifecycle.mmd`](diagrams/store-lifecycle.mmd), [`order-state.mmd`](diagrams/order-state.mmd), [`payment-attempt-state.mmd`](diagrams/payment-attempt-state.mmd).

---

## 1. Purpose and modelling principles

The domain model describes the durable business state that the API is allowed to change. It is a target model, not a description of the current Phase 1 schema.

| # | Principle | Label |
|---|---|---|
| P1 | PostgreSQL is the authoritative application database. Local state, not token claims, decides authorization. | [CONFIRMED] |
| P2 | The product model is deliberately simple: one product row, one inventory row, no variants or option matrix. | [CONFIRMED] |
| P3 | Lifecycle is explicit. Every business entity with a lifecycle carries a status column and only documented transitions are accepted. | [PROPOSED] |
| P4 | Business records are retained. Orders, order items, fulfilments, payment attempts, payment events, refunds and audit records are never cascade-deleted. | [CONFIRMED] |
| P5 | Money is an integer number of paise (`*_paise`). No floating point, and totals are backend-derived. | [CONFIRMED] |
| P6 | Email is a mutable profile attribute, never an identity key. The external identity key is the Firebase UID. | [CONFIRMED] |
| P7 | A row that is retained after closure is marked, not deleted: `CLOSED` account contexts and `DELETED` root identities stay for referential integrity. | [CONFIRMED] |
| P8 | Every merchant-owned query is scoped by `merchant_account_id` (through its stores); every customer-owned query by `customer_account_id`; every order row carries both the customer and the store context it needs. | [CONFIRMED] direction, [PROPOSED] shape |
| P9 | Deletion of personal data is an explicit, audited operation, never a database cascade. | [CONFIRMED] |

Field lists in the catalogue are [PROPOSED] unless a field implements a [CONFIRMED] decision. Constraint *descriptions* are [PROPOSED] unless they enforce a confirmed invariant.

---

## 2. Identity model

### 2.1 Shape

```
identities 1──0..* customer_accounts (at most one ACTIVE)
     │      1──0..* merchant_accounts (at most one ACTIVE)
     │      1──0..1 identity_tombstones (after root deletion)
     └──────     admin_accounts (separate Firebase project, NO link)
```

- **[CONFIRMED]** One root identity may own a Customer Account, a Merchant Account, or both. They are separate contexts with separate IDs, not separate credentials.
- **[CONFIRMED]** A Merchant Account may own many Stores.
- **[CONFIRMED]** Administrators are a separate privileged category in a separate Firebase project. An administrator has no `identity_id` link to a customer or merchant identity.

### 2.2 Rules

| Rule | Label |
|---|---|
| `identities.firebase_uid` is the only external identity key. It is unique while present. The local row is marked `DELETED` and its email is cleared immediately; `firebase_uid` is retained only until the provider deletion job succeeds, then cleared. | [CONFIRMED] mechanism, [PROPOSED] timing |
| At most one `ACTIVE` customer account and at most one `ACTIVE` merchant account per identity, enforced by partial unique indexes (`WHERE status = 'ACTIVE'`). Closed rows are retained. | [PROPOSED] implementation of [CONFIRMED] invariant |
| Creating a new context after closure creates a **new UUID**. A closed account row is never reopened. | [CONFIRMED] |
| Closing a context does not delete the root identity while another context remains ACTIVE. | [CONFIRMED] |
| The root identity becomes `DELETED` only when the final context closes. Its Firebase user is deleted asynchronously. | [CONFIRMED] |
| Root deletion writes a keyed tombstone in the same local transaction, clears the active root email and leaves the identity row for order/audit references. `firebase_uid` is retained only until the provider deletion job succeeds, so the job does not need to carry the raw subject. Context profile fields are cleared at their own closure. | [CONFIRMED] direction, [PROPOSED] columns |
| Re-registration after root deletion creates a new identity and a new Firebase UID. It is never reconnected by email. | [CONFIRMED] |
| `identity_tombstones.subject_digest` is an HMAC-SHA256 of the external subject with server-side secret material and a key-version prefix. Only the digest is stored, never the raw subject or email. The digest is checked before provisioning, so a still-valid token is denied immediately. Rotation dual-reads the old and new key versions and re-hashes atomically; it is never rotated in place. | [CONFIRMED] mechanism, [PROPOSED] table shape and rotation procedure |
| Tombstone check and identity insert are atomic. Provisioning runs in one transaction guarded by `NOT EXISTS (tombstone digest)` (or under a digest-scoped advisory lock), so a concurrent finalization cannot commit between the check and the insert. There is no check-then-insert window. | [PROPOSED] implementation of [CONFIRMED] deny-before-provision |
| Customer and Merchant profile fields (for example display name and contact data) live on their own account context, not only on the shared root identity, so closing one context does not erase the other's profile. The root `identities.email` remains the authentication contact until final deletion. | [PROPOSED] implementation of [CONFIRMED] context separation |

`admin_accounts` is keyed by its own Firebase UID from the admin project. An admin token cannot authenticate an ordinary route and an ordinary token cannot authenticate an admin route. There is no shared credential and no identity link.

---

## 3. Entity catalogue

Grouped by domain. "Owner" means the account context that scopes reads and writes.

### 3.1 Identity and access

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `identities` | Root local identity, one per Firebase user in the ordinary project. | `id` uuid PK, `firebase_uid` text, `email`, `status`, `suspended_at`, `created_at`, `updated_at`, `deleted_at` | Unique `firebase_uid` while not null; index on `status` | `ACTIVE → SUSPENDED/DELETED` [PROPOSED]; `SUSPENDED → ACTIVE/DELETED` | Self |
| `customer_accounts` | Customer context. Owns addresses, cart, orders and the Customer profile. | `id` uuid PK, `identity_id` FK, `display_name` text NOT NULL, `status`, `closed_at`, `created_at` | Partial unique `(identity_id) WHERE status='ACTIVE'`; check `length(btrim(display_name)) BETWEEN 1 AND 80`; FK RESTRICT | `ACTIVE → CLOSED` | Customer |
| `merchant_accounts` | Merchant context. Owns stores and the Merchant profile. | `id` uuid PK, `identity_id` FK, `display_name` text NOT NULL, `status`, `closed_at`, `created_at` | Partial unique `(identity_id) WHERE status='ACTIVE'`; check `length(btrim(display_name)) BETWEEN 1 AND 80`; FK RESTRICT | `ACTIVE → CLOSED` | Merchant |
| `admin_accounts` | Platform administrator in the separate Firebase project. | `id` uuid PK, `firebase_uid` unique, `email`, `role`, `status`, `mfa_enrolled_at`, `last_login_at`, `created_at`, `updated_at` | Unique `firebase_uid`; no FK to `identities`; last-admin invariant enforced transactionally | `ACTIVE → SUSPENDED/DISABLED` [PROPOSED] | Admin |
| `identity_tombstones` | Permanent pseudonymous deny marker. | `id`, `subject_digest` unique, `key_version`, `expires_at` (always null), `created_at` | Unique digest; no PII; no provider-revocation state (that lives on the job and audit) | Written once, permanent | Platform |
| `addresses` | Customer address book. | `id`, `customer_account_id` FK, address fields, `is_default`, `created_at`, `updated_at` | Index on `customer_account_id`; FK RESTRICT | Deleted at customer closure | Customer |
| `audit_events` | Append-only privileged/security audit. | `id`, `actor_kind`, `actor_id`, `action`, `resource_type`, `resource_id`, `detail` (non-PII JSON/text), `occurred_at` | Index on `(resource_type, resource_id)`, `(actor_id, occurred_at)`; UPDATE/DELETE rejected | Immutable | Platform |

The current Phase 1 `lifecycle_events` table is a narrower audit trail. The target `audit_events` is the generalisation; whether the former is renamed, kept or merged is a migration decision [UNRESOLVED implementation detail].

### 3.2 Merchant and store

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `stores` | Seller storefront. | `id` uuid PK, `merchant_account_id` FK, `name`, `slug`, `status`, `closed_at`, `created_at`, `updated_at` | Unique `slug`; index on `(merchant_account_id, status)`; FK RESTRICT | `ACTIVE ↔ PAUSED → CLOSED` | Merchant |

`slug` uniqueness is global [PROPOSED]; a per-merchant unique is an alternative [UNRESOLVED]. Stores are retained after closure.

### 3.3 Catalogue

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `categories` | Admin-managed product classification. | `id`, `name`, `slug`, `status`, `created_at`, `updated_at` | Unique `slug`; status `ACTIVE`/`ARCHIVED` [PROPOSED] | Admin-managed | Platform |
| `gallery_assets` | Curated external free-stock image library. | `id`, `url`, `name`, `category_id` FK, `tags`, `deactivated_at`, `created_by`, `created_at`, `updated_at` | Index on `category_id`, tags; no upload storage | Active / soft-deactivated | Platform |
| `products` | Simple sellable product. | `id` uuid PK, `store_id` FK, `category_id` FK, `title`, `slug`, `description`, `price_paise`, `status`, `admin_taken_down`, `created_at`, `updated_at` | Unique `(store_id, slug)`; check `price_paise >= 0`; index `(status, category_id)`; FK RESTRICT | `DRAFT ↔ ACTIVE ↔ ARCHIVED`; admin takedown flag | Merchant (store) |
| `product_images` | Ordered images on a product, sourced only from the gallery. | `id`, `product_id` FK, `gallery_asset_id` FK, `position` | Unique `(product_id, gallery_asset_id)`, `(product_id, position)`; FK RESTRICT | Follows product | Merchant |
| `inventory` | Stock on hand, exactly one row per product. | `product_id` PK/FK, `quantity_on_hand` int, `updated_at` | Check `quantity_on_hand >= 0`; FK RESTRICT | Adjusted by merchant/system | Merchant |

Deactivated gallery assets remain referenced. Product pages render a placeholder for them rather than failing. A product is publicly listed only when `status = 'ACTIVE'` and `admin_taken_down = false`; an admin takedown is reversible only by an administrator.

### 3.4 Cart

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `carts` | One persistent cart per customer. | `id` uuid PK, `customer_account_id` FK, `created_at`, `updated_at` | Unique `(customer_account_id)`; FK RESTRICT | Deleted at customer closure | Customer |
| `cart_items` | Product and quantity in a cart. | `id`, `cart_id` FK, `product_id` FK, `quantity`, `added_at` | Unique `(cart_id, product_id)`; check `quantity > 0`; FK RESTRICT | Mutated until checkout/closure | Customer |

Adding to a cart never reserves stock [CONFIRMED]. Cart rows are not business records and are removed at customer closure.

### 3.5 Orders and payments

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `orders` | Customer order header and address snapshot. | `id` uuid PK, `customer_account_id` FK, `status`, `subtotal_paise`, `shipping_paise`, `total_paise`, `shipping_address_snapshot`, `created_at`, `paid_at`, `cancel_requested_at`, `refund_review_required`, `cancelled_at` | Check money `>= 0`; index `(customer_account_id, created_at)`; FK RESTRICT | See §6 | Customer |
| `order_items` | Immutable purchase-time line snapshot. | `id`, `order_id` FK, `product_id` FK, `store_id` FK, `store_name_snapshot`, `product_title_snapshot`, `unit_price_paise`, `quantity`, `line_total_paise` | Unique `(order_id, product_id)`; index `(store_id)`; checks `quantity > 0`, money `>= 0`; FK RESTRICT | Immutable after placement | Order |
| `order_store_fulfilments` | One row per store represented in an order. | `id`, `order_id` FK, `store_id` FK, `status`, `shipped_at`, `delivered_at` | Unique `(order_id, store_id)`; index `(store_id, status)`; FK RESTRICT | `PENDING → SHIPPED → DELIVERED` | Merchant (store) |
| `payment_attempts` | One charge attempt for an order. | `id` uuid PK, `order_id` FK, `status`, `amount_paise`, `idempotency_key`, `gateway_reference`, `dispatched_at`, `created_at`, `resolved_at` | Unique `(order_id, idempotency_key)`; partial unique `(order_id) WHERE status IN ('INITIATED','PENDING','UNKNOWN','SUCCEEDED')`; index `(order_id, created_at)`; FK RESTRICT | See §6 | Order |
| `payment_events` | Append-only attempt ledger. | `id`, `payment_attempt_id` FK, `event_type`, `from_status`, `to_status`, `detail` (non-PII), `occurred_at` | Index `(payment_attempt_id, occurred_at)`; UPDATE/DELETE rejected | Immutable | Order |
| `refunds` | Refund against a paid attempt. One live/succeeded refund per order in Stage 1; full-order amount only. | `id`, `order_id` FK, `payment_attempt_id` FK, `status`, `amount_paise`, `idempotency_key`, `created_at`, `completed_at` | Unique `(order_id, idempotency_key)`; partial unique `(order_id) WHERE status IN ('PENDING','UNKNOWN','SUCCEEDED')`; check `amount_paise > 0`; Stage 1 transaction invariant `amount_paise = orders.total_paise = succeeded attempt.amount_paise`; FK RESTRICT | See §6 | Order |
| `idempotency_keys` | Request deduplication record; the sole request-level authority. | `id`, `scope`, `key`, `request_hash`, `order_id` FK, `response_ref`, `created_at` | Unique `(scope, key)`; FK RESTRICT | Retained with order | Order |
| `mock_gateway_charges` | Simulated gateway charge ledger. | `id`, `payment_attempt_id` unique, `amount_paise`, `outcome`, `created_at` | Unique attempt; UPDATE/DELETE rejected | Append-only | Platform |
| `mock_gateway_refunds` | Simulated gateway refund ledger. | `id`, `refund_id` unique, `amount_paise`, `outcome`, `created_at` | Unique refund; UPDATE/DELETE rejected | Append-only | Platform |

The mock gateway ledger is a local simulation. It stores no card data and is never presented as real processing [CONFIRMED].

### 3.6 Jobs

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `jobs` | Durable work queue and transactional outbox. | `id`, `type`, `idempotency_key`, `payload` (local IDs only), `status`, `attempts`, `max_attempts`, `run_at`, `lease_expires_at`, `locked_by`, `last_error`, `created_at`, `updated_at`, `completed_at` | Unique `(type, idempotency_key)`; index `(status, run_at)` | See §6 | Platform |

There is no separate outbox table [PROPOSED]. A job row is inserted in the same transaction as the business change, which is the outbox pattern.

---

## 4. Multi-store order model

**[PROPOSED] and needs owner approval.** The confirmed direction is one customer cart and one payment per order; the split of an order across stores is a technical proposal.

- One order may contain items from multiple stores. `order_items.store_id` and `order_items.store_name_snapshot` record which store fulfilled each line and the store name at purchase time.
- `order_store_fulfilments` has exactly one row per `(order_id, store_id)` present in the order. Its status is `PENDING`, `SHIPPED` or `DELIVERED`; Stage 1 has no per-store cancellation state.
- The order-level status is derived from all fulfilments: `PAID` while any fulfilment is `PENDING`; `SHIPPED` when every fulfilment is `SHIPPED` or `DELIVERED` and at least one is `SHIPPED`; `DELIVERED` when every fulfilment is `DELIVERED`. `CANCELLED`, `PAYMENT_FAILED` and `PENDING_PAYMENT` remain order-level states.
- Stage 1 cancellation is **full-order only**, and only while every fulfilment is still `PENDING`. Partial cancellation, partial refunds and returns after shipment are deferred to U-04; after shipment the customer requests a return and an administrator handles any refund outside the automatic cancellation path.
- A merchant may read and act on only its own `order_items` and `order_store_fulfilments` rows. A foreign order or store row is a non-disclosing 404.
- An administrator may read all rows.
- Payment is one charge for the whole order, not one charge per store.

Order status is recomputed under a row lock on the order whenever a fulfilment changes, so two stores cannot race the derived status [PROPOSED]. The ship transition also locks the order and rejects the update if a pending/unknown refund or `cancel_requested_at` exists.

---

## 5. Inventory and concurrency

- Exactly one `inventory` row per product [PROPOSED].
- `quantity_on_hand >= 0` is a database check constraint. Negative stock is impossible even under concurrency.
- Carts never reserve stock [CONFIRMED]. Availability shown in the cart is advisory.
- Checkout decrements stock with a conditional update of the form "decrement by N where product = P and quantity_on_hand >= N". Zero affected rows means insufficient stock and aborts T1.
- Multiple products in one order are locked and decremented in ascending `product_id` order. This deterministic lock ordering prevents deadlocks between concurrent checkouts.
- Concurrent checkouts contend on the same inventory row: one wins the conditional update, the other sees zero rows and fails cleanly. No oversell.
- A known payment failure restocks the exact quantities held by that attempt. A successful refund restocks only when the refund transition and the guarded `PAID → CANCELLED` order update both succeed and every fulfilment is still `PENDING`; if any fulfilment has shipped, the refund is flagged for manual handling instead of restocking shipped goods.
- An `UNKNOWN` payment outcome keeps the hold. Stock is not restocked until reconciliation proves failure. This is deliberately conservative: a possible charge must not lose its goods.
- Restock is idempotent: it is tied to a terminal attempt/refund transition, guarded so replay cannot restock twice. A restock that does not affect the expected guarded row is an error, not a silent success.

Isolation is READ COMMITTED with row locks and conditional updates [PROPOSED]. Serializable isolation is not required and would add retry complexity.

**Canonical lock order [PROPOSED]:** `identity → customer_account → cart → stores (ascending id) → products (ascending id) → inventory (ascending product_id) → order → payment_attempt → refund → job`. Merchant closure takes `identity → merchant_account → stores (ascending id)`. Every path that shares rows acquires them in this order; on a deadlock the whole transaction is retried a bounded number of times. A path that does not touch an entity simply skips it.

An order cancellation never restocks an attempt that is already `FAILED`: that attempt's hold was released exactly once by its guarded failure transition. Restock happens only when the cancellation itself performs the guarded hold-release transition (`INITIATED → FAILED`).

---

## 6. Lifecycle states and transition rules

### 6.1 Identity and account contexts

| Entity | States | Allowed transitions | Guard / trigger |
|---|---|---|---|
| `identities` | `ACTIVE`, `SUSPENDED`, `DELETED` [PROPOSED] | `ACTIVE ↔ SUSPENDED` (admin-only, audited); `ACTIVE/SUSPENDED → DELETED` | Final active context closed. Writes tombstone, clears email, enqueues Firebase delete; retains `firebase_uid` until provider success. |
| `customer_accounts` | `ACTIVE`, `CLOSED` | `ACTIVE → CLOSED` | No outstanding orders. A later customer context is a new UUID. |
| `merchant_accounts` | `ACTIVE`, `CLOSED` | `ACTIVE → CLOSED` | No `ACTIVE` store and no outstanding seller obligations. Stores are retained. |
| `admin_accounts` | `ACTIVE`, `SUSPENDED`, `DISABLED` [PROPOSED] | Admin-managed | Separate project. No public signup. |

### 6.2 Store and product

| Entity | States | Allowed transitions | Guard / trigger |
|---|---|---|---|
| `stores` | `ACTIVE`, `PAUSED`, `CLOSED` | `ACTIVE ↔ PAUSED`; `ACTIVE/PAUSED → CLOSED` | `CLOSED` is irreversible. Stops new sales; retains products and orders. |
| `products` | `DRAFT`, `ACTIVE`, `ARCHIVED` plus `admin_taken_down` | `DRAFT ↔ ACTIVE ↔ ARCHIVED`; merchant may republish from `ARCHIVED` | Admin takedown sets `admin_taken_down=true` with an audit event; it is independent of the merchant's status and only an administrator clears it. |

### 6.3 Order, fulfilment, payment, refund

| Entity | States | Allowed transitions | Guard / trigger |
|---|---|---|---|
| `orders` | `PENDING_PAYMENT`, `PAID`, `SHIPPED`, `DELIVERED`, `CANCELLED`, `PAYMENT_FAILED` | `PENDING_PAYMENT → PAID/PAYMENT_FAILED`; `PENDING_PAYMENT → CANCELLED` only when no attempt exists or the latest attempt is `FAILED`/undispatched `INITIATED` (an `INITIATED` attempt is failed and its hold released in the same transaction); `PAYMENT_FAILED → PENDING_PAYMENT` (new key) or `CANCELLED` (no restock); `PAID → SHIPPED → DELIVERED`; `PAID → CANCELLED` only after refund succeeds and every fulfilment is `PENDING` | Backend-enforced. `UNKNOWN` keeps `PENDING_PAYMENT` and blocks cancellation until reconciled. |
| `order_store_fulfilments` | `PENDING`, `SHIPPED`, `DELIVERED` | `PENDING → SHIPPED → DELIVERED` | Merchant marks own store shipped under the order ship guard. Who marks `DELIVERED` is [UNRESOLVED U-05]. |
| `payment_attempts` | `INITIATED`, `PENDING`, `SUCCEEDED`, `FAILED`, `UNKNOWN` | `INITIATED → PENDING` (dispatch marker committed before the external call) or `INITIATED → FAILED` (proven pre-dispatch); `PENDING → SUCCEEDED/FAILED/UNKNOWN`; `UNKNOWN → SUCCEEDED/FAILED/UNKNOWN` | `UNKNOWN` is not failure. No direct `INITIATED → SUCCEEDED`. Terminal: `SUCCEEDED`, `FAILED`. |
| `refunds` | `PENDING`, `SUCCEEDED`, `FAILED`, `UNKNOWN` [PROPOSED] | `PENDING → SUCCEEDED/FAILED/UNKNOWN`; `UNKNOWN → SUCCEEDED/FAILED/UNKNOWN`; `FAILED` is terminal for that row (a retry is a new row with a new key) | A pending or unknown refund blocks shipment. Order stays `PAID` until success. Only one live/succeeded refund per order in Stage 1. |
| `jobs` | `PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED`, `DEAD_LETTER` | `PENDING → RUNNING → SUCCEEDED/FAILED`; `FAILED → PENDING` with backoff; lease expiry `RUNNING → PENDING`; `→ DEAD_LETTER` at max attempts | `FOR UPDATE SKIP LOCKED` claim, lease, idempotent completion; bounded tick. |

`PAYMENT_FAILED → PENDING_PAYMENT` requires a new payment attempt with a new idempotency key. A retry using the original key returns the original attempt [CONFIRMED].

---

## 7. Transaction boundaries

Expected isolation is PostgreSQL READ COMMITTED plus row locks or conditional updates [PROPOSED]. No database transaction is held open across an external call.

| Operation | Transaction content | Locking / isolation | External call |
|---|---|---|---|
| Checkout T1 | Verify idempotency scope/key and `expected_total_paise`; validate cart, derive totals server-side, create order + items + fulfilments, attempt `INITIATED`, idempotency row, conditional stock decrement, enqueue resolve job | Fixed lock order: customer account `FOR SHARE`, cart `FOR UPDATE`, stores `FOR SHARE` by ID, products `FOR SHARE` by ID, inventory `FOR UPDATE` by `product_id`; re-check `ACTIVE`/sellable after locking. Conditional inventory updates in ascending `product_id`. | None |
| Dispatch marker | Commit attempt `PENDING` and `dispatched_at` **before** the external call | Row lock attempt; partial unique live/succeeded attempt per order | None |
| Gateway charge | None | n/a | Mock charge, outside any transaction |
| Checkout T2 | Guarded terminal attempt transition (`PENDING`/`UNKNOWN` only); order `PENDING_PAYMENT → PAID` or `PAYMENT_FAILED`; restock on proven failure; payment event; job completion | Row lock **order then attempt** (canonical order); if the order is no longer `PENDING_PAYMENT`, record the late result and reconcile/refund rather than overwrite | None (after response) |
| Payment retry | Same-key replay returns the original attempt; a new key is allowed only after `FAILED`; if a live/unknown attempt exists, reconcile first | Unique `(order_id, idempotency_key)`; partial unique live/succeeded attempt per order | New mock charge |
| Stale `INITIATED` reconcile | After the grace period: lock order then attempt. If `dispatched_at` is null: guarded `INITIATED → FAILED`, restock, order `→ CANCELLED`. Bounded retries, then escalate. Never call the gateway without the marker. | Order → attempt | None |
| Cancellation / refund | Create refund only if order `PAID`, every fulfilment `PENDING`, no live/succeeded refund, and amount = order total = succeeded attempt amount; set `cancel_requested_at`, enqueue refund job; on success guarded refund transition; `Order: PAID → CANCELLED` and restock only if every fulfilment is still `PENDING`; otherwise keep the derived order status, set `refund_review_required`, keep `cancel_requested_at`, and queue audited admin review (no restock) | Lock order → attempt → refund; each guarded update must affect its expected row before restock | Mock refund outside the transaction |
| Unpaid cancellation | Lock order then attempt. `INITIATED` and undispatched: guarded `INITIATED → FAILED`, restock, order `→ CANCELLED`. `FAILED`: order `→ CANCELLED` with no restock. `PENDING`/`UNKNOWN`/`SUCCEEDED`: reject `409` | Order → attempt | None |
| Cart mutation | Upsert or delete one cart item | Lock cart row `FOR UPDATE`, then the item; unique `(cart_id, product_id)` | None |
| Account closure | Lock identity/context; check obligations; set context `CLOSED`, delete addresses and cart, audit; if final context set identity `DELETED`, clear email, write tombstone, enqueue Firebase delete with `identity_id` only | Row lock identity and contexts; conflicting with T1's share lock | Firebase delete after commit, via job |
| Store closure | Set store `CLOSED`; audit | Row lock store; T1's share lock makes the transition wait | None |
| Inventory adjustment | Update `quantity_on_hand` with `>= 0` check; audit | Row lock inventory row | None |
| Job claim | Reap expired leases, claim due rows within a max-jobs/time budget | `FOR UPDATE SKIP LOCKED`, lease expiry | None |
| Job completion | Guarded status/attempt update, business effect, audit | Target business rows in canonical order, then the job row last (or claim the job separately with `SKIP LOCKED` and do not hold it while locking targets) | Outside transaction |
| Admin action | Guarded state change plus `audit_events` insert in one transaction | Row lock target | None |

The two-transaction checkout is the core reliability decision: the order and stock hold are durable before the gateway is called, and the terminal transition is guarded so a duplicate response cannot double-apply.

---

## 8. Important constraints and indexes

| Constraint | Reason |
|---|---|
| Partial unique `customer_accounts(identity_id) WHERE status='ACTIVE'` | One active customer context per identity. |
| Partial unique `merchant_accounts(identity_id) WHERE status='ACTIVE'` | One active merchant context per identity. |
| Unique `identities(firebase_uid)` where not null | One local identity per Firebase user; retained until the provider deletion job succeeds, then cleared. |
| Unique `identity_tombstones(subject_digest)` | One permanent deny marker per subject; duplicate means already denied. |
| Unique `stores(slug)`, `categories(slug)` | Stable public identifiers. |
| Unique `carts(customer_account_id)` | One cart per customer. |
| Unique `cart_items(cart_id, product_id)` | One line per product per cart. |
| Unique `order_items(order_id, product_id)` | One line snapshot per product per order. |
| Unique `order_store_fulfilments(order_id, store_id)` | One fulfilment per store per order. |
| Unique `idempotency_keys(scope, key)`; unique `payment_attempts(order_id, idempotency_key)`; unique `refunds(order_id, idempotency_key)` | Request-scoped exactly-once charge/refund semantics; one customer's key cannot collide with another's. |
| Partial unique `payment_attempts(order_id) WHERE status IN ('INITIATED','PENDING','UNKNOWN','SUCCEEDED')` | At most one live or succeeded charge per order; prevents a second charge after a crash. |
| Partial unique `refunds(order_id) WHERE status IN ('PENDING','UNKNOWN','SUCCEEDED')` | At most one live or succeeded refund per order in Stage 1. |
| Unique `jobs(type, idempotency_key)` | One durable job per logical action. |
| Unique `mock_gateway_charges(payment_attempt_id)`; unique `mock_gateway_refunds(refund_id)` | The simulated provider ledger is keyed by the application attempt/refund, not a global request key. |
| Check `inventory.quantity_on_hand >= 0` | No oversell, no negative stock. |
| Check `cart_items.quantity > 0`, `order_items.quantity > 0`, `*_paise >= 0` | Valid line quantities and money (inventory uses `quantity_on_hand`). |
| Check `length(btrim(display_name)) BETWEEN 1 AND 80` on both account contexts | Required display name is non-blank and bounded. |
| `ON DELETE RESTRICT` on order, payment, store, account and identity references | No cascade deletion of business history. |
| Append-only enforcement (trigger or permission) on `payment_events`, `audit_events`, `mock_gateway_charges` and `mock_gateway_refunds` | Ledgers and audit cannot be rewritten. |

Cart and address children are removed explicitly by the closure transaction; they are not cascaded from a deleted business record.

---

## 9. Data retention and deletion

| Event | Personal data | Business records | Label |
|---|---|---|---|
| Customer context closure | Customer-context profile fields cleared; addresses and cart deleted; shared root email retained while another context is active | Orders, items, fulfilments, payments retained with an anonymised customer reference and address snapshot | [CONFIRMED] |
| Merchant context closure | Merchant-context profile fields cleared once obligations resolve; shared root email retained while another context is active | Stores, products, orders and payment records retained | [CONFIRMED] |
| Root identity deletion | `identities` row retained with email cleared; `firebase_uid` retained only until the provider deletion job succeeds, then cleared; tombstone written | All references remain valid | [CONFIRMED] |
| Audit | Non-PII actor/action/resource/detail only | Append-only | [CONFIRMED] |
| Completed jobs | Payload local IDs only; completed rows purged after 30 days [PROPOSED] | Dead-letter rows retained 90 days after manual resolution [PROPOSED] | [PROPOSED] operational retention, not a legal period |

No legal retention period is invented. Whether a statutory retention or legal-hold rule applies is [UNRESOLVED]; the current design retains records for referential integrity and because the owner has not supplied a retention rule. Jurisdiction is not specified.

---

## 10. Current versus target

The current schema is Phase 1 evidence, not the target model.

| Area | Current Phase 1 evidence | Target |
|---|---|---|
| Identity provider | Clerk (`clerk_subject`) | Firebase Auth, email/password first [CONFIRMED] |
| Accounts | `users` plus additive `user_capabilities` (`CUSTOMER`, `MERCHANT`, `ADMIN`) | Separate customer/merchant account contexts; admin in a separate project [CONFIRMED] |
| Store ownership | `stores.owner_user_id` | `stores.merchant_account_id` |
| Order | Single `orders.store_id` | `order_items.store_id` plus per-store fulfilments [PROPOSED] |
| Commerce tables | None (no products, inventory, carts, payments, refunds, jobs) | Full catalogue, cart, order, payment, refund and job model |
| Deletion | User-level staged closure and keyed tombstone | Context-level closure; root deletion only on final context [CONFIRMED] |
| Tombstone subject | Clerk subject HMAC | Firebase UID HMAC |

Migration from the current schema to the target is a later, separately approved concern and is not designed here.

---

## 11. Open points

| Point | Status |
|---|---|
| Multi-store order split into per-store fulfilments | [PROPOSED], needs owner approval |
| Global versus per-merchant store slug uniqueness | [UNRESOLVED] |
| Who marks a fulfilment `DELIVERED` | [UNRESOLVED] |
| Legal retention period and jurisdiction | [UNRESOLVED] |
| Refund `UNKNOWN` state and refund reconciliation shape | [PROPOSED] |
| Migration of `lifecycle_events` into general `audit_events` | Implementation detail for a later phase |
