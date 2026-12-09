# Domain Model

**Status:** owner-approved architecture baseline (owner, 2026-12-08); field-level details labelled [PROPOSED] remain open.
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
| P4 | Business records are retained. Orders, order items, payment attempts, payment events, refunds and audit records are never cascade-deleted. | [CONFIRMED] |
| P5 | Money is an integer number of paise (`*_paise`). No floating point, and totals are backend-derived. | [CONFIRMED] |
| P6 | Email is a mutable profile attribute, never an identity key. The external identity key is the Firebase UID. | [CONFIRMED] |
| P7 | A row that is retained after closure is marked, not deleted: `CLOSED` account contexts and `DELETED` root identities stay for referential integrity. | [CONFIRMED] |
| P8 | Every merchant-owned query is scoped by `merchant_account_id` (through its stores); every customer-owned query by `customer_account_id`; every order belongs to exactly one store, so an order row carries both its customer and its store context. Carts are scoped per customer and store. | [CONFIRMED] direction, [PROPOSED] shape |
| P9 | Deletion of personal data is an explicit, audited operation, never a database cascade. | [CONFIRMED] |

Field lists in the catalogue are [PROPOSED] unless a field implements a [CONFIRMED] decision. Constraint *descriptions* are [PROPOSED] unless they enforce a confirmed invariant.

---

## 2. Identity model

### 2.1 Shape

```
identities 1──0..* customer_accounts (at most one ACTIVE)
     │      1──0..* merchant_accounts (at most one ACTIVE)
     │      1──0..1 pending_identity_deletions (temporary; no permanent tombstone)
     └──────     admin_accounts (same Firebase project, separate Firebase users, NO identity link)
```

- **[CONFIRMED]** One root identity may own a Customer Account, a Merchant Account, or both. They are separate contexts with separate IDs, not separate credentials.
- **[CONFIRMED]** A Merchant Account may own many Stores.
- **[CONFIRMED]** Administrators are a separate privileged category. `AdminAccount` lives in PostgreSQL and administrators have separate Firebase user records in the same Firebase project as ordinary users. Authorization comes from the local `AdminAccount`, not from token claims or email. An administrator has no `identity_id` link to a customer or merchant identity. Administrator sign-in is passwordless email-link; there is no MFA/TOTP/SMS or recovery-code store (U-02 resolved, 2026-12-08).

### 2.2 Rules

| Rule | Label |
|---|---|
| `identities.firebase_uid` is the only external identity key. It is unique while present. The local row is marked `DELETED` and its email is cleared immediately; `firebase_uid` is retained only until the provider deletion job succeeds, then cleared. | [CONFIRMED] mechanism, [PROPOSED] timing |
| At most one `ACTIVE` customer account and at most one `ACTIVE` merchant account per identity, enforced by partial unique indexes (`WHERE status = 'ACTIVE'`). Closed rows are retained. | [PROPOSED] implementation of [CONFIRMED] invariant |
| Creating a new context after closure creates a **new UUID**. A closed account row is never reopened. | [CONFIRMED] |
| Closing a context does not delete the root identity while another context remains ACTIVE. | [CONFIRMED] |
| The root identity becomes `DELETED` only when the final context closes. Its Firebase user is deleted asynchronously. | [CONFIRMED] |
| Root deletion is driven by a local PostgreSQL transaction that denies access and writes a durable pending-deletion marker. A synchronous Firebase delete is then attempted outside the transaction with limited retries, backed by a durable background fallback job; crash recovery re-runs the job. Access stays denied while deletion is pending. A valid ID token does not prove the external identity still exists. | [CONFIRMED] |
| There is **no permanent HMAC tombstone**. Root deletion writes a temporary local pending-deletion record in the same transaction, clears the active root email and leaves the identity row for order/audit references. The provider UID is retained only until Firebase deletion is confirmed, then cleared. Context profile fields are cleared at their own closure. | [CONFIRMED owner decision, 2026-12-08] |
| Re-registration after root deletion creates a new identity and a new Firebase UID. It is never reconnected by email. | [CONFIRMED] |
| The retired tombstone digest mechanism (HMAC of the external subject with server-side secret and key-version prefix) is not part of the target. The pending-deletion record stores no raw subject or email, and there is no digest to rotate. | [CONFIRMED owner decision, 2026-12-08] |
| Pending-deletion check and identity insert are atomic: provisioning runs in one transaction guarded by `NOT EXISTS (SELECT 1 FROM pending_identity_deletions p JOIN identities i ON i.id = p.identity_id WHERE i.firebase_uid = :uid)` (the pending-deletion record, §2.3; or a transaction-scoped `pg_advisory_xact_lock`), with no check-then-insert window. | [PROPOSED] implementation of confirmed provisioning |
| Administrator and ordinary Firebase UIDs are disjoint: an ordinary Identity is never an `AdminAccount`, and a UID is never present in both `identities` and `admin_accounts`. The invariant is [CONFIRMED]; the current schema does not enforce it. Required cross-guards and database defense-in-depth are [PROPOSED] (§2.4). | [CONFIRMED] invariant, [PROPOSED] mechanism |
| Explicit provisioning is owner-approved and fail-closed; `/me` does not auto-provision. | [CONFIRMED owner decision, 2026-12-08] |
| Orphan Firebase identities (no completed local account context) may remain. There is no automatic orphan deletion; an authenticated deletion path is provided for users who never completed provisioning (M7). | [CONFIRMED owner decision, 2026-12-08] |
| Customer and Merchant profile fields (for example display name and contact data) live on their own account context, not only on the shared root identity, so closing one context does not erase the other's profile. The root `identities.email` remains the authentication contact until final deletion. | [PROPOSED] implementation of [CONFIRMED] context separation |

`admin_accounts` is keyed by its own Firebase UID from a separate Firebase user record in the same project. An admin token cannot authenticate an ordinary route and an ordinary token cannot authenticate an admin route. Authorization is resolved from the local `AdminAccount` row, not from claims or email. There is no shared credential and no identity link. Administrator authentication is passwordless email-link; MFA enrolment is not part of the model.

### 2.3 Pending-deletion record [PROPOSED representation]

The temporary pending-deletion record required by the resolved U-18 decision is represented by a 1:1 `pending_identity_deletions` row keyed by `identity_id`:

| Column | Definition |
|---|---|
| `identity_id` | uuid PK, FK `identities(id)` ON DELETE RESTRICT. The record key and the only reference to the identity; the external UID is read from `identities.firebase_uid`, never copied into this row. |
| `created_at` | `timestamptz` NOT NULL. Set in the same transaction that marks the identity `DELETED` and clears the root email. |
| `provider_deletion_confirmed_at` | `timestamptz` NULL until the Firebase delete job reports the user deleted or not found. |

- **Key / reference:** `identity_id` references the identity; the external reference is the retained `identities.firebase_uid`. No raw UID or email is stored in the record.
- **Uniqueness:** `identity_id` is the primary key, so there is at most one pending record per identity; the unique `identities.firebase_uid` means at most one pending record per external UID.
- **Lifecycle:** `PENDING` (row exists) → `CONFIRMED` (`provider_deletion_confirmed_at` set). On confirmation, in one transaction, `identities.firebase_uid` is cleared and the pending row is deleted; the `DELETED` identity row remains for order/audit references. If provider deletion is dead-lettered, the row stays `PENDING` and provisioning/access stay denied (fail closed).
- **Clearing rule:** the retained UID is cleared only when provider deletion is confirmed (deleted or user-not-found); it is never cleared while deletion is merely attempted.
- **Not a tombstone:** this is the temporary record described in U-18, not a permanent HMAC tombstone. It is removed once deletion is confirmed, so it never permanently denies a new UID. This representation implements the existing U-18 decision and does not reopen it.

The ERD diagram does not yet show this temporary entity; updating diagram sources and renders is a separate follow-up.

### 2.4 Administrator/ordinary UID disjointness

The invariant that an ordinary Identity is never an `AdminAccount` is **[CONFIRMED]** ([ADR-002](decisions/ADR-002-admin-identity-isolation.md)). The current target schema does **not** enforce it: `identities.firebase_uid` and `admin_accounts.firebase_uid` are independent unique keys and no cross-table guard exists. Required controls, all **[PROPOSED]**:

- Identity provisioning rejects a UID that exists in `admin_accounts`.
- The admin guard rejects a UID that has an ordinary `identities` row.
- Database defense-in-depth: a shared UID registry with a type discriminator and a unique constraint, an exclusion constraint, or a trigger.
- Tests for both guards and for the database control.

---

## 3. Entity catalogue

Grouped by domain. "Owner" means the account context that scopes reads and writes.

### 3.1 Identity and access

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `identities` | Root local identity, one per Firebase user in the ordinary project. | `id` uuid PK, `firebase_uid` text, `email`, `status`, `suspended_at`, `created_at`, `updated_at`, `deleted_at` | Unique `firebase_uid` while not null; index on `status` | `ACTIVE → SUSPENDED/DELETED` [PROPOSED]; `SUSPENDED → ACTIVE/DELETED` | Self |
| `customer_accounts` | Customer context. Owns addresses, carts, orders and the Customer profile. | `id` uuid PK, `identity_id` FK, `display_name` text NOT NULL, `status`, `closed_at`, `created_at` | Partial unique `(identity_id) WHERE status='ACTIVE'`; check `length(btrim(display_name)) BETWEEN 1 AND 80`; FK RESTRICT | `ACTIVE → CLOSED` | Customer |
| `merchant_accounts` | Merchant context. Owns stores and the Merchant profile. | `id` uuid PK, `identity_id` FK, `display_name` text NOT NULL, `status`, `closed_at`, `created_at` | Partial unique `(identity_id) WHERE status='ACTIVE'`; check `length(btrim(display_name)) BETWEEN 1 AND 80`; FK RESTRICT | `ACTIVE → CLOSED` | Merchant |
| `admin_accounts` | Platform administrator. Local authorization authority; has a separate Firebase user record in the same Firebase project. | `id` uuid PK, `firebase_uid` unique, `email`, `role`, `status`, `last_login_at`, `created_by`, `created_at`, `updated_at` | Unique `firebase_uid`; no FK to `identities`; authorization from this row, not claims/email; passwordless email-link sign-in (no MFA field); last-admin invariant enforced transactionally; cross-table UID disjointness with `identities` is [PROPOSED] and **not** enforced by the current schema (§2.4) | `ACTIVE → SUSPENDED/DISABLED` [PROPOSED] | Admin |
| `identity_tombstones` | **Historical Clerk-era deny marker; not part of the target.** The owner resolved there is no permanent HMAC tombstone (U-18, 2026-12-08); a temporary pending-deletion record replaces it. | `id`, `subject_digest` unique, `key_version`, `expires_at` (always null), `created_at` | Unique digest; no PII; no provider-revocation state (that lives on the job and audit) | Not created in the target; retained UID is cleared after confirmed provider deletion | Platform |
| `addresses` | Customer address book. | `id`, `customer_account_id` FK, address fields, `is_default`, `created_at`, `updated_at` | Index on `customer_account_id`; FK RESTRICT | Deleted at customer closure | Customer |
| `audit_events` | Append-only privileged/security audit. | `id`, `actor_kind`, `actor_id`, `action`, `resource_type`, `resource_id`, `detail` (non-PII JSON/text), `correlation_id`, `occurred_at` | Index on `(resource_type, resource_id)`, `(actor_id, occurred_at)`, `(correlation_id)`; UPDATE/DELETE rejected | Immutable | Platform |

The current Phase 1 `lifecycle_events` table is a narrower audit trail. The target `audit_events` is the generalisation; whether the former is renamed, kept or merged is a migration decision [UNRESOLVED implementation detail].

### 3.2 Merchant and store

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `stores` | Seller storefront. A Merchant Account may own many. | `id` uuid PK, `merchant_account_id` FK, `name`, `slug`, `status`, `closed_at`, `created_at`, `updated_at` | Unique `slug`; index on `(merchant_account_id, status)`; FK RESTRICT | `ACTIVE ↔ PAUSED → CLOSED` | Merchant |

`stores.slug` uniqueness is global [PROPOSED] — the current proposal is a global unique constraint on `stores.slug`, rather than a per-merchant unique. Stores are retained after closure.

Store lifecycle is `ACTIVE → PAUSED → CLOSED` only, with `PAUSED → ACTIVE` allowed. There is no direct `ACTIVE → CLOSED`. A `PAUSED` store accepts no new orders, but existing seller obligations remain resolvable while paused. A store cannot close while seller obligations remain ([ADR-007](decisions/ADR-007-store-lifecycle-closure.md) defines a seller obligation). A `CLOSED` store leaves the merchant read-only history access to its orders: no completion, refund or new sales. A Merchant Account closes only after **every** store is `CLOSED` and there are no obligations. There is no automation of these transitions; they are explicit operations. Multiple stores per merchant are allowed.

### 3.3 Catalogue

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `categories` | Admin-managed product classification. | `id`, `name`, `slug`, `status`, `created_at`, `updated_at` | Unique `slug`; status `ACTIVE`/`ARCHIVED` [PROPOSED] | Admin-managed | Platform |
| `gallery_assets` | Admin-curated external image URL catalogue (~200 assets). | `id`, `url`, `alt_text`, `source`, `creator`, `licence`, `attribution`, `category_id` FK, `tags`, `created_by`, `created_at`, `updated_at` | Index on `category_id`, tags; no upload storage; **deletion only** (no `archived_at` or archive state) | Active / deleted | Platform |
| `products` | Simple sellable product. | `id` uuid PK, `store_id` FK, `category_id` FK, `title`, `slug`, `description`, `price_paise`, `status`, `admin_taken_down`, `created_at`, `updated_at` | Unique `(store_id, slug)`; check `price_paise >= 0`; index `(status, category_id)`; FK RESTRICT | `DRAFT ↔ ACTIVE ↔ ARCHIVED`; admin takedown flag | Merchant (store) |
| `product_images` | Ordered images on a product, sourced only from the gallery; at most 8 per product. | `id`, `product_id` FK, `gallery_asset_id` FK **nullable** `ON DELETE SET NULL`, `image_url_snapshot`, `alt_text_snapshot`, `position` | Unique `(product_id, gallery_asset_id)` where the asset is present, `(product_id, position)`; max 8 rows per product; `product_id` FK RESTRICT | Follows product | Merchant |
| `inventory` | Stock on hand, exactly one row per product. | `product_id` PK/FK, `quantity_on_hand` int, `updated_at` | Check `quantity_on_hand >= 0`; FK RESTRICT | Adjusted by merchant/system | Merchant |

Gallery assets are **deleted**, not archived: deletion is the only removal operation and there is no archive state. A product image keeps `image_url_snapshot` and `alt_text_snapshot`, and its `gallery_asset_id` is set to NULL when the asset is deleted (`ON DELETE SET NULL`), so deleting an asset does not delete the product or its image rows. The deleted URL may leave a product reference unavailable; the frontend shows a fallback (for example a placeholder or the snapshot alt text) rather than a broken image. A product is publicly listed only when `status = 'ACTIVE'`, `admin_taken_down = false`, and its Store is `ACTIVE`; an admin takedown is reversible only by an administrator.

The product gallery UX has no carousel: thumbnails select the displayed image, "see more images" reveals/scrolls images in place, images support zoom, and there is a dedicated gallery route.

### 3.4 Cart

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `carts` | One persistent cart per customer per store. A customer may have many carts. | `id` uuid PK, `customer_account_id` FK, `store_id` FK, `created_at`, `updated_at` | Unique `(customer_account_id, store_id)`; FK RESTRICT | Deleted at customer closure | Customer |
| `cart_items` | Product and quantity in a cart. | `id`, `cart_id` FK, `product_id` FK, `quantity`, `added_at` | Unique `(cart_id, product_id)`; check `quantity > 0`; FK RESTRICT | Mutated until checkout/closure | Customer |

Adding to a cart never reserves stock [CONFIRMED]. Cart rows are not business records and are removed at customer closure. Checkout submits exactly one store cart, so a cart never mixes products from different stores.

### 3.5 Orders and payments

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `orders` | Customer order header and address snapshot. Belongs to exactly one store. | `id` uuid PK, `customer_account_id` FK, `store_id` FK, `store_name_snapshot`, `status`, `subtotal_paise`, `shipping_paise`, `total_paise`, `shipping_address_snapshot`, `created_at`, `paid_at`, `cancel_requested_at`, `refund_review_required`, `cancelled_at` | Check money `>= 0`; index `(customer_account_id, created_at)`, `(store_id, created_at)`; FK RESTRICT | See §6 | Customer, merchant-scoped through store |
| `order_items` | Immutable purchase-time line snapshot of that store's products. | `id`, `order_id` FK, `product_id` FK, `product_title_snapshot`, `unit_price_paise`, `quantity`, `line_total_paise` | Unique `(order_id, product_id)`; checks `quantity > 0`, money `>= 0`; FK RESTRICT | Immutable after placement | Order |
| `payment_attempts` | One charge attempt for an order. | `id` uuid PK, `order_id` FK, `status`, `amount_paise`, `idempotency_key`, `gateway_reference`, `dispatched_at`, `created_at`, `resolved_at` | Unique `(order_id, idempotency_key)`; partial unique `(order_id) WHERE status IN ('INITIATED','PENDING','UNKNOWN','SUCCEEDED')`; index `(order_id, created_at)`; FK RESTRICT | See §6 | Order |
| `payment_events` | Append-only attempt ledger. | `id`, `payment_attempt_id` FK, `event_type`, `from_status`, `to_status`, `detail` (non-PII), `occurred_at` | Index `(payment_attempt_id, occurred_at)`; UPDATE/DELETE rejected | Immutable | Order |
| `refunds` | Refund against a paid attempt. One live/succeeded refund per order in Stage 1; full-order amount only. | `id`, `order_id` FK, `payment_attempt_id` FK, `status`, `amount_paise`, `idempotency_key`, `created_at`, `completed_at` | Unique `(order_id, idempotency_key)`; partial unique `(order_id) WHERE status IN ('PENDING','UNKNOWN','SUCCEEDED')`; check `amount_paise > 0`; Stage 1 transaction invariant `amount_paise = orders.total_paise = succeeded attempt.amount_paise`; FK RESTRICT | See §6 | Order |
| `idempotency_keys` | Request deduplication record; the sole request-level authority. | `id`, `scope`, `key`, `request_hash`, `order_id` FK, `response_ref`, `created_at` | Unique `(scope, key)`; FK RESTRICT | Retained with order | Order |
| `checkout_placement_leases` | At most one active order-placement operation per customer across all stores. | `customer_account_id` PK/FK, `lease_id` unique, `operation_id` FK, `acquired_at`, `expires_at` | PK `customer_account_id`; unique `lease_id`; FK to the operation | Acquired at placement start; released once the order and initial attempt are durably recorded or placement definitively fails; **not** retained by an `UNKNOWN` payment | Checkout |
| `checkout_operations` | Persisted, idempotent record of a placement request, so lease expiry alone never duplicates an order. | `operation_id` uuid PK, `customer_account_id` FK, `idempotency_key`, `state`, `order_id` nullable FK, `created_at`, `updated_at` | Unique `(customer_account_id, idempotency_key)`; FK RESTRICT | `IN_PROGRESS → COMPLETED/FAILED` [PROPOSED] | Checkout |
| `mock_gateway_charges` | Simulated gateway charge ledger. | `id`, `payment_attempt_id` unique, `amount_paise`, `outcome`, `created_at` | Unique attempt; UPDATE/DELETE rejected | Append-only | Platform |
| `mock_gateway_refunds` | Simulated gateway refund ledger. | `id`, `refund_id` unique, `amount_paise`, `outcome`, `created_at` | Unique refund; UPDATE/DELETE rejected | Append-only | Platform |

The mock gateway ledger is a local simulation. It stores no card data and is never presented as real processing [CONFIRMED].

The Store reference and Store-name snapshot live on `orders`, not on `order_items` [PROPOSED shape of the CONFIRMED one-Store-per-Order rule]. Because an Order belongs to exactly one Store, repeating `store_id`/`store_name_snapshot` on every item would create a second source of truth with no modelling benefit. Item-level Store denormalisation is not part of the target.

Shipping is charged per store order: ₹40, free when that order's subtotal is ≥ ₹500.

### 3.6 Jobs

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `jobs` | Durable work queue and transactional outbox. | `id`, `type`, `idempotency_key`, `payload` (local IDs only), `correlation_id`, `status`, `attempts`, `max_attempts`, `run_at`, `lease_expires_at`, `locked_by`, `last_error`, `created_at`, `updated_at`, `completed_at` | Unique `(type, idempotency_key)`; index `(status, run_at)`, `(correlation_id)` | See §6 | Platform |
| `system_settings` | Single-row runtime configuration. | `id` smallint PK, `notifications_retention_days` int NOT NULL default 30, `updated_at`, `updated_by_admin_account_id` nullable FK | `CHECK (id = 1)` (exactly one row); `CHECK (notifications_retention_days BETWEEN 1 AND 365)` (no `0` / never-purge) | Updated by an administrator only, audited | Platform |

There is no separate outbox table [PROPOSED]. A job row is inserted in the same transaction as the business change, which is the outbox pattern.

Jobs are durable PostgreSQL rows, woken by a cron-job.org trigger; there is no separate worker, queue plugin or background module. Claims use leases, completion is idempotent, and each tick processes a bounded batch. The job inventory is `FIREBASE_DELETE_IDENTITY`, `PAYMENT_RECONCILE` (including stale undispatched `INITIATED` attempts), `REFUND_PROCESS`, `NOTIFICATION_FANOUT` (bounded re-resolution of in-app notification recipients) and `NOTIFICATION_PURGE` (bounded notification retention purge). Job code is one Jobs module with dispatcher, handler registry and query services; handlers are owned by their domain modules (U-20 resolved, 2026-12-09).

`system_settings` holds runtime operational configuration. The notification retention value is read by the purge job and cached in-process; the cache is invalidated when an administrator updates the setting.

### 3.7 Notifications

| Entity | Purpose | Key fields | Constraints / indexes | Lifecycle | Owner |
|---|---|---|---|---|---|
| `notifications` | Persistent in-app notification for a customer, merchant or administrator; UI/operational state, not a business record. | `id` uuid PK, `recipient_kind` (`CUSTOMER`/`MERCHANT`/`ADMIN`), `recipient_id` uuid, `type`, `title`, `body`, `resource_type`, `resource_id`, `link_path`, `dedupe_key`, `read_at`, `created_at` | Unique `(recipient_kind, recipient_id, dedupe_key)`; index `(recipient_kind, recipient_id, created_at, id)` for inbox order; partial `(recipient_kind, recipient_id, created_at) WHERE read_at IS NULL` for unread; `(created_at)` for the retention purge; no polymorphic FK (recipient validity enforced by the service) | `UNREAD` (`read_at IS NULL`) → `READ` (`read_at` set once); dismiss deletes; purged by the admin-configurable retention | Notifications |

Recipients are server-derived from the principal that owns the affected record; the read API takes no recipient parameter. Admin notifications address the separate `AdminAccount` principal and never resolve through an ordinary identity. Creation is idempotent via the dedupe key, and large fan-out goes through a `NOTIFICATION_FANOUT` job that re-resolves recipients and inserts with `ON CONFLICT DO NOTHING`. Retention is one global `system_settings.notifications_retention_days` value (default 30, bounds 1–365, no never-purge); there is no per-row `expires_at`, so the retention setting is the only source of truth. See [ADR-018](decisions/ADR-018-in-app-notifications.md).

---

## 4. Per-store cart and order model

- Shopping is per Store: one persistent cart per Customer per Store, unique on `(customer_account_id, store_id)`. A customer may have many carts, one for each store they shop at.
- Checkout submits **one** store cart and creates **one** independent Order for that Store, with its own payment attempt and order-level fulfilment lifecycle (the order status).
- There is no combined multi-store checkout and no cross-merchant order splitting. An Order belongs to one Store (`orders.store_id`), which is also the merchant scope for reads and writes.
- Order items are snapshots of that store's products. Shipping is per store order: ₹40, free when the order subtotal is ≥ ₹500.
- A merchant may read and act only on its own store's orders. A foreign order or store row is a non-disclosing 404.
- An administrator may read all rows.
- Payment is one charge for the order, and the order covers exactly one store.
- Stage 1 cancellation is **full-order only**, and only before shipment. Partial cancellation, partial refunds and returns after shipment are out of Stage 1 scope. After shipment the customer requests a return and an administrator handles any refund outside the automatic cancellation path.

The order row is locked when its status changes. The ship transition rejects the update if a pending/unknown refund or `cancel_requested_at` exists. Delivery is resolved (U-05, 2026-12-08): the system records `DELIVERED` from a (simulated) carrier delivery event; a customer may confirm receipt or report an issue; the merchant cannot self-declare delivery; an administrator may correct delivery only with evidence and an audit record ([ADR-019](decisions/ADR-019-order-delivery-confirmation.md)).

---

## 5. Inventory and concurrency

- Exactly one `inventory` row per product [PROPOSED].
- `quantity_on_hand >= 0` is a database check constraint. Negative stock is impossible even under concurrency.
- Carts never reserve stock [CONFIRMED]. Availability shown in the cart is advisory.
- Checkout decrements stock with a conditional update of the form "decrement by N where product = P and quantity_on_hand >= N". Zero affected rows means insufficient stock and aborts T1.
- Multiple products in one order are locked and decremented in ascending `product_id` order. This deterministic lock ordering prevents deadlocks between concurrent checkouts.
- Concurrent checkouts contend on the same inventory row: one wins the conditional update, the other sees zero rows and fails cleanly. No oversell.
- Order placement, the durable Order and the PaymentAttempt are distinct concepts (M6). At most one order-placement operation per Customer at a time, across all Stores, is enforced by `checkout_placement_leases` (a database-backed, atomic, expiring lease). It covers only the short-lived placement and is released once the order and initial attempt are durably recorded or placement definitively fails; an `UNKNOWN` payment does not retain it. Persisted `checkout_operations` state plus idempotency prevent duplicates, so lease expiry alone never creates a second Order.
- A known payment failure restocks the exact quantities held by that attempt. A successful refund restocks only when the refund transition and the guarded `PAID → CANCELLED` order update both succeed and the order has not shipped; if the order has shipped, the refund is flagged for manual handling instead of restocking shipped goods.
- An `UNKNOWN` payment outcome is never treated as `FAILED` merely because inquiry timed out or retries were exhausted. Inventory stays held while the outcome is inconclusive and is released only on a proven failure, never merely a timeout (U-16 resolved, 2026-12-08). A proven pre-dispatch failure releases inventory; anything after dispatch without proof of non-delivery is `UNKNOWN` (U-07 resolved, 2026-12-08).
- Restock is idempotent: it is tied to a terminal attempt/refund transition, guarded so replay cannot restock twice. A restock that does not affect the expected guarded row is an error, not a silent success.

Isolation is READ COMMITTED with row locks and conditional updates [PROPOSED]. Serializable isolation is not required and would add retry complexity.

**Canonical lock order [PROPOSED]:** `identity → customer_account → checkout_placement_lease → cart → store → products (ascending id) → inventory (ascending product_id) → order → payment_attempt → refund → job`. Merchant closure takes `identity → merchant_account → stores (ascending id)`. Every path that shares rows acquires them in this order; on a deadlock the whole transaction is retried a bounded number of times. A path that does not touch an entity simply skips it.

An order cancellation never restocks an attempt that is already `FAILED`: that attempt's hold was released exactly once by its guarded failure transition. Restock happens only when the cancellation itself performs the guarded hold-release transition (`INITIATED → FAILED`).

---

## 6. Lifecycle states and transition rules

### 6.1 Identity and account contexts

| Entity | States | Allowed transitions | Guard / trigger |
|---|---|---|---|
| `identities` | `ACTIVE`, `SUSPENDED`, `DELETED` [PROPOSED] | `ACTIVE ↔ SUSPENDED` (admin-only, audited); `ACTIVE/SUSPENDED → DELETED` | Final active context closed. Access denied and durable pending-deletion record written (`pending_identity_deletions`, §2.3); Firebase delete attempted outside the transaction with durable background fallback; retains `firebase_uid` until provider success, then clears it (record confirmed and deleted; U-18 resolved). |
| `customer_accounts` | `ACTIVE`, `CLOSED` | `ACTIVE → CLOSED` | No outstanding orders. A later customer context is a new UUID. |
| `merchant_accounts` | `ACTIVE`, `CLOSED` | `ACTIVE → CLOSED` | Every store `CLOSED` and no outstanding seller obligations. Stores are retained. |
| `admin_accounts` | `ACTIVE`, `SUSPENDED`, `DISABLED` [PROPOSED] | Admin-managed | Authorization from local `AdminAccount`, not claims/email. Separate Firebase user record in the same project. No public signup. |

### 6.2 Store and product

| Entity | States | Allowed transitions | Guard / trigger |
|---|---|---|---|
| `stores` | `ACTIVE`, `PAUSED`, `CLOSED` | `ACTIVE → PAUSED`; `PAUSED → ACTIVE`; `PAUSED → CLOSED` (no direct `ACTIVE → CLOSED`) | `CLOSED` is irreversible. `PAUSED` stops new orders but obligations stay resolvable. Cannot close while seller obligations remain. Closure requires the U-19 proof (exact Store name, consequence-acknowledgement checkboxes, recent Firebase re-authentication), validated server-side and audited. Retains products and orders; after closure merchant access is read-only history. |
| `products` | `DRAFT`, `ACTIVE`, `ARCHIVED` plus `admin_taken_down` | `DRAFT ↔ ACTIVE ↔ ARCHIVED`; merchant may republish from `ARCHIVED` | Admin takedown sets `admin_taken_down=true` with an audit event; it is independent of the merchant's status and only an administrator clears it. |

### 6.3 Order, payment, refund

| Entity | States | Allowed transitions | Guard / trigger |
|---|---|---|---|
| `orders` | `PENDING_PAYMENT`, `PAID`, `SHIPPED`, `DELIVERED`, `CANCELLED`, `PAYMENT_FAILED` | `PENDING_PAYMENT → PAID/PAYMENT_FAILED`; `PENDING_PAYMENT → CANCELLED` only when no attempt exists or the latest attempt is `FAILED`/undispatched `INITIATED` (an `INITIATED` attempt is failed and its hold released in the same transaction); `PAYMENT_FAILED → PENDING_PAYMENT` (new key) or `CANCELLED` (no restock); `PAID → SHIPPED → DELIVERED`; `PAID → CANCELLED` only after refund succeeds and the order has not shipped | Backend-enforced. `UNKNOWN` keeps `PENDING_PAYMENT` and blocks cancellation until reconciled. `DELIVERED` is driven by a (simulated) carrier event; the merchant cannot self-declare it, a customer may confirm receipt or report an issue, and admin corrections need evidence and audit (U-05 resolved, [ADR-019](decisions/ADR-019-order-delivery-confirmation.md)). |
| `payment_attempts` | `INITIATED`, `PENDING`, `SUCCEEDED`, `FAILED`, `UNKNOWN` | `INITIATED → PENDING` (dispatch marker committed before the external call) or `INITIATED → FAILED` (proven pre-dispatch); `PENDING → SUCCEEDED/FAILED/UNKNOWN`; `UNKNOWN → SUCCEEDED/FAILED/UNKNOWN` | `UNKNOWN` is not failure and is never treated as `FAILED` merely because inquiry timed out or retries were exhausted. No direct `INITIATED → SUCCEEDED`. Terminal: `SUCCEEDED`, `FAILED`. Inquiry is capped at six attempts or 24 hours, whichever first, then audited manual review with evidence and no additional admin powers; evidence standard and messaging are in [ADR-010](decisions/ADR-010-payment-attempt-ledger-unknown.md) (U-15 resolved). Inventory stays held until a proven failure (U-16 resolved); a proven pre-dispatch failure releases, and post-dispatch without proof is `UNKNOWN` (U-07 resolved). |
| `refunds` | `PENDING`, `SUCCEEDED`, `FAILED`, `UNKNOWN` [PROPOSED] | `PENDING → SUCCEEDED/FAILED/UNKNOWN`; `UNKNOWN → SUCCEEDED/FAILED/UNKNOWN`; `FAILED` is terminal for that row (a retry is a new row with a new key) | A pending or unknown refund blocks shipment. Order stays `PAID` until success. Only one live/succeeded refund per order in Stage 1. |
| `jobs` | `PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED`, `DEAD_LETTER` | `PENDING → RUNNING → SUCCEEDED/FAILED`; `FAILED → PENDING` with backoff; lease expiry `RUNNING → PENDING`; `→ DEAD_LETTER` at max attempts | `FOR UPDATE SKIP LOCKED` claim, lease, idempotent completion; bounded tick. |

`PAYMENT_FAILED → PENDING_PAYMENT` requires a new payment attempt with a new idempotency key. A retry using the original key returns the original attempt [CONFIRMED].

---

## 7. Transaction boundaries

Expected isolation is PostgreSQL READ COMMITTED plus row locks or conditional updates [PROPOSED]. No database transaction is held open across an external call.

| Operation | Transaction content | Locking / isolation | External call |
|---|---|---|---|
| Checkout T1 | Acquire the per-customer placement lease and persist the `checkout_operation`; verify idempotency scope/key and `expected_total_paise`; validate the one store cart, derive totals server-side (shipping per store order), create one order for that store + items, attempt `INITIATED`, idempotency row, conditional stock decrement, enqueue resolve job; release the lease once the order and attempt are durable | Fixed lock order: customer account `FOR SHARE`, checkout placement lease, cart `FOR UPDATE`, store `FOR SHARE`, products `FOR SHARE` by ID, inventory `FOR UPDATE` by `product_id`; re-check `ACTIVE`/sellable after locking. Conditional inventory updates in ascending `product_id`. | None |
| Dispatch marker | Commit attempt `PENDING` and `dispatched_at` **before** the external call | Row lock attempt; partial unique live/succeeded attempt per order | None |
| Gateway charge | None | n/a | Mock charge, outside any transaction |
| Checkout T2 | Guarded terminal attempt transition (`PENDING`/`UNKNOWN` only); order `PENDING_PAYMENT → PAID` or `PAYMENT_FAILED`; restock on proven failure; payment event; job completion | Row lock **order then attempt** (canonical order); if the order is no longer `PENDING_PAYMENT`, record the late result and reconcile/refund rather than overwrite | None (after response) |
| Payment retry | Same-key replay returns the original attempt; a new key is allowed only after `FAILED`; if a live/unknown attempt exists, reconcile first | Unique `(order_id, idempotency_key)`; partial unique live/succeeded attempt per order | New mock charge |
| Stale `INITIATED` reconcile | After the grace period: lock order then attempt. If `dispatched_at` is null: guarded `INITIATED → FAILED`, order `→ CANCELLED`; restock because the undispatched attempt is a proven pre-dispatch failure (U-16 and U-07 resolved). Bounded retries, then escalate. Never call the gateway without the marker. | Order → attempt | None |
| Cancellation / refund | Create refund only if order `PAID`, the order has not shipped, no live/succeeded refund, and amount = order total = succeeded attempt amount; set `cancel_requested_at`, enqueue refund job; on success guarded refund transition; `Order: PAID → CANCELLED` and restock only if the order still has not shipped; otherwise keep the order status, set `refund_review_required`, keep `cancel_requested_at`, and queue audited manual review (no restock, no additional admin powers; owner, 2026-12-08) | Lock order → attempt → refund; each guarded update must affect its expected row before restock | Mock refund outside the transaction |
| Unpaid cancellation | Lock order then attempt. `INITIATED` and undispatched: guarded `INITIATED → FAILED`, restock, order `→ CANCELLED`. `FAILED`: order `→ CANCELLED` with no restock. `PENDING`/`UNKNOWN`/`SUCCEEDED`: reject `409` | Order → attempt | None |
| Cart mutation | Upsert or delete one cart item | Lock cart row `FOR UPDATE`, then the item; unique `(cart_id, product_id)` | None |
| Account closure | Lock identity/context; check obligations; set context `CLOSED`, delete addresses, carts and the closing context's own notifications (operational UI state, not business records), audit; if final context set identity `DELETED`, clear email, write durable temporary pending-deletion record (no permanent tombstone; U-18 resolved), enqueue Firebase delete with `identity_id` only | Row lock identity and contexts; conflicting with T1's share lock | Synchronous Firebase delete attempt after commit with limited retries, plus durable background fallback |
| Notification creation / fan-out | Small fan-out inserts notification rows in the same business transaction as the change, idempotent via unique `(recipient_kind, recipient_id, dedupe_key)`; large fan-out (for example gallery deletion affecting many merchants) enqueues one `NOTIFICATION_FANOUT` job row in that transaction, and the handler re-resolves recipients and inserts in bounded batches with `ON CONFLICT DO NOTHING` | No extra business-row locks beyond the creating transaction; the fan-out job is claimed with the normal `SKIP LOCKED` lease | None |
| Store closure | Set store `CLOSED` only from `PAUSED` and only when no seller obligations remain; audit | Row lock store; T1's share lock makes the transition wait | None |
| Inventory adjustment | Update `quantity_on_hand` with `>= 0` check; audit | Row lock inventory row | None |
| Job claim | Reap expired leases, claim due rows within a max-jobs/time budget after a cron-job.org wake-up | `FOR UPDATE SKIP LOCKED`, lease expiry, bounded batch | None |
| Job completion | Guarded status/attempt update, business effect, audit | Target business rows in canonical order, then the job row last (or claim the job separately with `SKIP LOCKED` and do not hold it while locking targets) | Outside transaction |
| Admin action | Guarded state change plus `audit_events` insert in one transaction | Row lock target | None |

The two-transaction checkout is the core reliability decision: the order and stock hold are durable before the gateway is called, and the terminal transition is guarded so a duplicate response cannot double-apply.

The placement lease is held only for the short-lived placement operation. It is released when the order and initial payment attempt are durably recorded or placement definitively fails; if the payment outcome is `UNKNOWN`, the lease is released anyway, so the customer can place another order at another store. The attempt, not the placement lease, carries the uncertainty. Lease expiry alone never creates a duplicate order because the persisted `checkout_operation` and its idempotency key are checked first.

Orphan Firebase identities with no completed local account context are not automatically deleted; a separate authenticated deletion path handles them (M7).

---

## 8. Important constraints and indexes

| Constraint | Reason |
|---|---|
| Partial unique `customer_accounts(identity_id) WHERE status='ACTIVE'` | One active customer context per identity. |
| Partial unique `merchant_accounts(identity_id) WHERE status='ACTIVE'` | One active merchant context per identity. |
| Unique `identities(firebase_uid)` where not null | One local identity per Firebase user; retained until the provider deletion job succeeds, then cleared. |
| Primary key `pending_identity_deletions(identity_id)` | One temporary pending-deletion record per identity; it stores no UID or email, so it is not a permanent tombstone. The guard joins `identities.firebase_uid`, which stays unique while not null. |
| Cross-table UID disjointness between `identities(firebase_uid)` and `admin_accounts(firebase_uid)` | An ordinary Identity is never an `AdminAccount` [CONFIRMED invariant]. **Not enforced by the current schema**; [PROPOSED] via provisioning/admin cross-guards plus a shared UID registry, exclusion constraint or trigger (§2.4). |
| ~~Unique `identity_tombstones(subject_digest)`~~ | Not part of the target: there is no permanent HMAC tombstone (U-18 resolved, 2026-12-08). |
| Unique `stores(slug)`, `categories(slug)` | Stable public identifiers. |
| Unique `carts(customer_account_id, store_id)` | One cart per customer per store; a customer may have many carts. |
| Unique `cart_items(cart_id, product_id)` | One line per product per cart. |
| Unique `order_items(order_id, product_id)` | One line snapshot per product per order. |
| Max 8 `product_images` per product | Bounded product gallery. |
| Unique `idempotency_keys(scope, key)`; unique `payment_attempts(order_id, idempotency_key)`; unique `refunds(order_id, idempotency_key)` | Request-scoped exactly-once charge/refund semantics; one customer's key cannot collide with another's. |
| Partial unique `payment_attempts(order_id) WHERE status IN ('INITIATED','PENDING','UNKNOWN','SUCCEEDED')` | At most one live or succeeded charge per order; prevents a second charge after a crash. |
| Partial unique `refunds(order_id) WHERE status IN ('PENDING','UNKNOWN','SUCCEEDED')` | At most one live or succeeded refund per order in Stage 1. |
| Unique `jobs(type, idempotency_key)` | One durable job per logical action. |
| Unique `notifications(recipient_kind, recipient_id, dedupe_key)` | Idempotent notification creation on retry; no duplicate notice per recipient. Index `(recipient_kind, recipient_id, created_at, id)` serves the inbox order; the partial index `(recipient_kind, recipient_id, created_at) WHERE read_at IS NULL` serves unread counts and filters; `(created_at)` serves the retention purge. |
| PK `system_settings(id)` with `CHECK (id = 1)`; `CHECK (notifications_retention_days BETWEEN 1 AND 365)` | Exactly one settings row; notification retention is bounded and has no never-purge value. |
| PK `checkout_placement_leases(customer_account_id)`; unique `lease_id`; unique `checkout_operations(customer_account_id, idempotency_key)` | At most one placement per customer across stores; a retry or lease expiry cannot create a second order. |
| `product_images.gallery_asset_id` FK `ON DELETE SET NULL`, with `image_url_snapshot`/`alt_text_snapshot` | Deleting a gallery asset keeps the product and its image rows; the frontend falls back when the URL is gone. |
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
| Customer context closure | Customer-context profile fields cleared; addresses, carts and its notifications deleted; shared root email retained while another context is active | Orders, items, payments retained with an anonymised customer reference and address snapshot | [CONFIRMED] |
| Merchant context closure | Merchant-context profile fields cleared once every store is `CLOSED` and obligations resolve; shared root email retained while another context is active | Stores, products, orders and payment records retained | [CONFIRMED] |
| Root identity deletion | `identities` row retained with email cleared; `firebase_uid` retained only until the provider deletion job succeeds, then cleared; durable temporary pending-deletion record written (no permanent tombstone) | All references remain valid | [CONFIRMED] |
| Audit | Non-PII actor/action/resource/detail only | Append-only | [CONFIRMED] |
| Completed jobs | Payload local IDs only; completed rows purged after 30 days [PROPOSED] | Dead-letter rows retained 90 days after manual resolution [PROPOSED] | [PROPOSED] operational retention, not a legal period |
| Notifications | Recipient-scoped UI state; admin-configurable retention (default 30 days, bounds 1–365) with a bounded daily purge, and deleted when the account context closes [CONFIRMED retention owner, 2026-12-09] | Not business records; `audit_events` remains the durable history | Operational retention, not a legal period |

This is a personal portfolio project (U-03 resolved, 2026-12-08): no jurisdiction-specific legal-retention policy is required, and no jurisdiction or retention period is invented. Business records are kept for referential integrity. Notifications are UI/operational state with a proportionate purge, not a legal retention period. No backups or disaster recovery are in scope (U-14); this table is operational retention, not a recovery plan.

---

## 10. Current versus target

The current schema is Phase 1 evidence, not the target model.

| Area | Current Phase 1 evidence | Target |
|---|---|---|
| Identity provider | Clerk (`clerk_subject`) | Firebase Auth, email/password first [CONFIRMED] |
| Accounts | `users` plus additive `user_capabilities` (`CUSTOMER`, `MERCHANT`, `ADMIN`) | Separate customer/merchant account contexts; admin `AdminAccount` in PostgreSQL with a separate Firebase user record in the same project [CONFIRMED] |
| Store ownership | `stores.owner_user_id` | `stores.merchant_account_id` |
| Order | Single `orders.store_id` | One store per order (`orders.store_id`); one independent order per store cart, no multi-store split [CONFIRMED] |
| Commerce tables | None (no products, inventory, carts, payments, refunds, jobs) | Full catalogue, per-store cart, order, payment, refund and job model |
| Gallery assets | Archive-style metadata only | Gallery assets are **deleted**, not archived; `product_images` keep URL/alt snapshots and `gallery_asset_id` becomes NULL on delete, with a frontend fallback |
| Checkout placement | No placement lease | Per-customer `checkout_placement_leases` plus persisted `checkout_operations`; placement, Order and PaymentAttempt are distinct |
| Notifications | None | In-app `notifications` for customer, merchant and admin principals with read state and dedupe ([ADR-018](decisions/ADR-018-in-app-notifications.md)); no email/push |
| Deletion | User-level staged closure and keyed tombstone | Context-level closure; root deletion only on final context; durable temporary pending-deletion record with background fallback [CONFIRMED]; no permanent tombstone (U-18 resolved) |
| Tombstone subject | Clerk subject HMAC | Not applicable: no permanent HMAC tombstone in the target (U-18 resolved) |

Migration from the current schema to the target is a later, separately approved concern and is not designed here.

---

## 11. Open points

| Point | Status |
|---|---|
| Permanent HMAC tombstone versus alternative deny mechanism | [RESOLVED U-18, 2026-12-08: no permanent tombstone; temporary pending-deletion record] |
| Explicit provisioning | [RESOLVED U-18, 2026-12-08: explicit and fail-closed] |
| Payment retry / manual-review policy | [RESOLVED U-15, 2026-12-08: six attempts or 24 h, then evidence-backed audited review; evidence standard and messaging in ADR-010] |
| Inventory-hold policy for `UNKNOWN` payments | [RESOLVED U-16 and U-07, 2026-12-08: hold until proven failure; a proven pre-dispatch failure releases, post-dispatch without proof is `UNKNOWN`] |
| Store-closure verification mechanism | [RESOLVED U-19, 2026-12-09: exact Store name + consequence checkboxes + recent Firebase re-authentication, validated server-side and audited; no email OTP] |
| Background-jobs code organisation | [RESOLVED U-20, 2026-12-09: one Jobs module (dispatcher, handler registry, query services); handlers owned by domain modules; single deployable, no separate worker] |
| Notification retention period and purge cadence | [RESOLVED owner, 2026-12-09: 30-day default, admin-configurable 1–365 at runtime, persisted in `system_settings`, audited; purge authoritative on `created_at`; no `expires_at`] |
| Global versus per-merchant store slug uniqueness | [PROPOSED] — global `stores.slug` uniqueness |
| Refund `UNKNOWN` state and refund reconciliation shape | [PROPOSED] |
| Migration of `lifecycle_events` into general `audit_events` | Implementation detail for a later phase |
