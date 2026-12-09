# In-App Notifications

**Status:** capability required by the owner (2026-12-08); design details proposed.
**Date:** 2026-12-08
**Decision record:** [ADR-018](decisions/ADR-018-in-app-notifications.md)
**Scope:** in-app notifications for `CustomerAccount`, `MerchantAccount` and `AdminAccount`. No source code, schema, migration or dependency change is part of this document.

Labels follow the architecture baseline: **[CONFIRMED]** is an owner decision or accepted requirement, **[PROPOSED]** is a technical recommendation awaiting approval, **[UNRESOLVED]** is a genuine owner decision.

---

## 1. Purpose, scope and non-goals

**Purpose.** Give each principal durable, recipient-scoped feedback about meaningful events and state changes that affect them, with unread/read state, history and a link to the relevant record or screen.

**In scope.**

- A persistent notification row per recipient and event, created reliably and without duplicates.
- Three recipient kinds: Customer, Merchant, Administrator.
- An inbox on each surface: storefront, merchant workspace and admin console.
- Unread/read state, mark-one/mark-all read, dismiss (optional in Stage 1), filtering and deep links.
- Server-derived recipients, tenant isolation and an admin-configurable operational retention period.
- Principal-scoped REST operations under `/api/v1`.

**Non-goals.**

- **[CONFIRMED]** No email, SMS, push, webhook or third-party notification provider. The only emails in the product are Firebase Authentication's essential verification and passwordless admin sign-in emails. Order placement and other routine events send no email.
- **[CONFIRMED]** `NOTF-01` (order-confirmation email), `NOTF-02` (shipped/delivered email) and `NOTF-03` (notification preferences) remain deferred v2 requirements.
- No marketing, chat, support-ticket or activity-feed product.
- No generic event bus, broker or separate notification worker.
- No per-type preference matrix in Stage 1; read and dismiss are the only controls.
- No real-time WebSocket/SSE delivery. The inbox fetches on navigation, focus and after a mutation.
- No long-term business-record or audit retention. `audit_events` remains the durable record of privileged actions.
- No client-supplied recipient, recipient list or channel.

**Stage 1 requirement mapping.** The canonical Stage 1 requirement IDs are defined in `.planning/REQUIREMENTS.md`: **NOTIF-01** persistent inbox, unread/read state, history, deep links, dismiss and principal-scoped API; **NOTIF-02** idempotent server-derived fan-out including the durable `NOTIFICATION_FANOUT` job; **NOTIF-03** meaningful event coverage; **NOTIF-04** shared inbox UI; **NOTIF-05** retention, purge and context closure, in-app only with no extra infrastructure. The v2 `NOTF-01`–`NOTF-03` IDs remain email/push/preferences only.

---

## 2. Actors and recipients

| Principal | `recipient_kind` | `recipient_id` references | Surface | Notes |
|---|---|---|---|---|
| Customer Account | `CUSTOMER` | `customer_accounts.id` | Storefront | The shopping and order-history principal. |
| Merchant Account | `MERCHANT` | `merchant_accounts.id` | Merchant workspace | Owns one or more Stores. Store events resolve to this principal through `stores.merchant_account_id`. |
| Administrator Account | `ADMIN` | `admin_accounts.id` | Admin console | Separate privileged principal. |

**[CONFIRMED]** `AdminAccount` is a separate principal with its own Firebase user record and local authority row. It has **no `identity_id` link** to a customer or merchant identity. Admin notifications therefore never resolve through `identities`, `customer_accounts` or `merchant_accounts`, and an ordinary principal can never read them.

A request has exactly one authenticated principal. The notification API derives `(recipient_kind, recipient_id)` from that principal; it never accepts a recipient from the request.

---

## 3. Data model

### 3.1 Table

**[PROPOSED]** One table, owned by the Notifications module:

```text
notifications
  id              uuid        PK, default gen_random_uuid()
  recipient_kind  text        NOT NULL, CHECK IN ('CUSTOMER','MERCHANT','ADMIN')
  recipient_id    uuid        NOT NULL          -- local principal id, no FK
  type            text        NOT NULL          -- stable code, e.g. 'order.shipped'
  title           text        NOT NULL          -- plain text, short (<= 120 chars)
  body            text        NOT NULL          -- plain text, short (<= 500 chars)
  resource_type   text        NULL              -- 'order','product','store','refund','job',...
  resource_id     uuid        NULL              -- local UUID, deliberately not an FK
  link_path       text        NULL              -- internal, surface-relative path
  dedupe_key      text        NOT NULL          -- deterministic, <= 255 chars
  read_at         timestamptz NULL              -- NULL = unread
  created_at      timestamptz NOT NULL default now()
  UNIQUE (recipient_kind, recipient_id, dedupe_key)
```

Constraints **[PROPOSED]**:

- `CHECK ((resource_type IS NULL) = (resource_id IS NULL))` — both or neither.
- `CHECK (link_path IS NULL OR (link_path LIKE '/%' AND link_path NOT LIKE '//%'))` plus application validation against an internal route allowlist. No scheme, host, `javascript:` or open redirect.
- `CHECK (length(btrim(title)) BETWEEN 1 AND 120)` and `CHECK (length(btrim(body)) BETWEEN 1 AND 500)`.
- `CHECK (length(dedupe_key) BETWEEN 1 AND 255)` and `CHECK (dedupe_key ~ '^[^:]+(:[^:]+){3}$')` — exactly four colon-separated segments (§4.4); the state token never contains a colon.
- `CHECK (type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$')` and `CHECK (resource_type IS NULL OR resource_type ~ '^[a-z][a-z0-9_]*$')`. The database enforces the shape; the application validates both against a versioned allowlist. Unknown values are rejected at creation and as filters.
- `recipient_id` has **no foreign key**. A polymorphic FK across three principal tables is not expressible cleanly, and a notification must not block principal deletion. The Notifications service resolves and re-checks the recipient in the same transaction that creates the row.
- `resource_id` has **no foreign key** to `orders`, `products`, `refunds` or `jobs`. Notifications are UI state; they must not participate in `ON DELETE RESTRICT` or business-record retention.

### 3.2 Indexes

- **[PROPOSED]** `(recipient_kind, recipient_id, created_at, id)` for the full inbox list in display order `created_at DESC, id DESC`.
- **[PROPOSED]** Partial `(recipient_kind, recipient_id, created_at) WHERE read_at IS NULL` for the unread filter and unread count.
- **[PROPOSED]** `(created_at)` for the retention purge.
- The unique `(recipient_kind, recipient_id, dedupe_key)` index serves idempotent creation and ownership lookups.

The earlier `(recipient_kind, recipient_id, read_at, created_at)` shape is replaced: `read_at` before `created_at` cannot serve the full inbox ordering. Every query still constrains both `recipient_kind` and `recipient_id`; UUIDs come from three independent principal tables and are not guaranteed to be globally unique.

### 3.3 Content rules

- `title` and `body` are plain text rendered by React, never HTML.
- No personal data beyond what the recipient may already see in the linked record. No other customer's name, email or address; no full shipping address; no card data.
- No raw Firebase UID, provider subject, token, secret, session identifier or provider payload.
- `resource_id` and `link_path` use local identifiers only.
- For a Merchant notification about an order, the body may name the order reference but must not reveal a Customer's profile beyond what the merchant's order view already shows.
- For an Admin notification, the body may name the affected local resource and principal type/ID, but not credentials or provider internals.

### 3.4 Not business records: retention and closure

**[PROPOSED]** Notifications are feedback state, not orders, payments, refunds or audit; the owner required in-app feedback, and treating them as non-business state is the design recommendation. Retention is **owner-decided (2026-12-09)**:

| Rule | Detail |
|---|---|
| Retention setting | `notifications_retention_days`, a single-row `system_settings` value seeded to **30** and bounded **1–365** (no `0` / never-purge). An administrator may change it at runtime through the admin-only settings API; every change is audited in `audit_events` with old and new values. |
| Purge | `NOTIFICATION_PURGE` (through the existing dispatcher) deletes, in bounded batches, rows where `created_at < now() - make_interval(days => retention_days)`. The job reads the current setting at run time; an in-process cache is invalidated when the setting is updated. This is the authoritative rule. |
| No `expires_at` | Per-row expiry is deliberately absent so there is no second source of truth; the retention setting governs every row. |
| Customer/Merchant context closure | Delete every notification for that `(recipient_kind, recipient_id)` in the closure transaction (indexed, bounded). No anonymisation: the rows are not business history. A closed context can no longer sign in, so no unread notice should survive it. |
| Final root identity deletion | Both contexts are already closed, so their notifications are gone. Nothing is keyed by `identity_id`. |
| Admin account disabled/suspended | Keep the rows while the account may be reinstated; the purge rule still applies. Delete them when the `AdminAccount` row is deleted. |
| Legal retention | None claimed. No statutory period is invented, consistent with [ADR-012](decisions/ADR-012-data-retention-account-closure.md). |

The purge is operational housekeeping, not a compliance guarantee. If a legal-retention decision later applies, it belongs to `audit_events` and business records, not the inbox.

---

## 4. Creation and delivery lifecycle

### 4.1 Creation paths

1. **Small fan-out, transactional [PROPOSED].** A business-module service calls `notifications.notify(...)` inside the same database transaction as the business change. The recipient set is known from rows already locked or read by that transaction (for example one Customer and one Merchant for an order). If the insert fails for a real database reason, the business transaction fails with it; duplicates are absorbed by `ON CONFLICT (recipient_kind, recipient_id, dedupe_key) DO NOTHING`.
2. **Large fan-out, durable job [PROPOSED].** When the recipient set is large or not cheap to resolve (for example a gallery asset referenced by many products and merchants, or an all-admin operational alert), the business transaction inserts one `NOTIFICATION_FANOUT` job row with a deterministic idempotency key. The job worker re-resolves recipients from PostgreSQL and inserts notifications in bounded batches, again with `ON CONFLICT DO NOTHING`.

The job payload carries only local IDs and a selector (for example `GALLERY_ASSET_MERCHANTS:<asset_id>`, `ALL_ACTIVE_ADMINS`), never a recipient list, email, Firebase UID or provider payload. Re-resolving at run time avoids stale or tampered recipients and picks up the current account status.

**Threshold.** Use the transactional path for a bounded small set (for example at most 20 rows); otherwise enqueue. The exact constant is an implementation detail.

### 4.2 Delivery

Delivery is **the row becoming visible through the read API**. There is no push, no email and no external call.

State lifecycle:

```text
UNREAD (read_at IS NULL)
   │  PATCH /notifications/{id}/read   or   POST /notifications/read-all
   ▼
READ (read_at set once, never cleared)
   │
   ├── purge ──► deleted
   └── DELETE /notifications/{id} ──► dismissed (deleted)

UNREAD ── DELETE ──► dismissed (deleted)
```

- Marking read is idempotent: marking an already-read notification returns it unchanged.
- `read_at` is never reset to `NULL`. A new event creates a new row with a new dedupe key.
- Dismiss deletes the row. The same event is not recreated because its dedupe key is unchanged; a later state change produces a different key.
- Opening the linked resource from the inbox marks the notification read (best effort) before navigating. Merely listing the inbox does not mark anything read.
- No strict event ordering is promised. The list sorts by `created_at DESC, id DESC`.

### 4.3 Failure and retry

| Failure | Behaviour |
|---|---|
| Duplicate creation (request retry, job retry, repeated event) | `ON CONFLICT DO NOTHING`; zero duplicates. |
| Business transaction rolls back after inserting | The notification rolls back too; no orphan. |
| Fan-out job fails transiently | Retried by the durable job mechanism ([ADR-011](decisions/ADR-011-durable-postgres-job-queue.md)) with capped backoff and jitter. |
| Fan-out job exhausts attempts | Dead-lettered; an admin notification/alert is created. The dead-letter row remains visible in the job table. |
| Recipient closed or no longer active between enqueue and run | Skipped for routine notices; the event is not delivered to a principal that cannot sign in. |
| Admin alert itself cannot be created | It is not retried recursively; the dead-letter job remains the source of truth and is visible in the admin console. |

### 4.4 Dedupe-key derivation

**[PROPOSED]** A dedupe key is deterministic and has exactly four colon-separated segments:

```text
<event_type>:<aggregate_type>:<aggregate_id>:<state_token>
```

- `event_type` is the allowlisted notification `type` (for example `order.shipped`).
- `aggregate_type` is the singular snake_case aggregate root (`order`, `payment_attempt`, `refund`, `store`, `product`, `gallery_asset`, `job`, `identity`, `admin_account`, `dispatcher`).
- `aggregate_id` is the local UUID or stable local identifier. For a periodic operational event the deterministic tick (epoch seconds) is the aggregate id.
- `state_token` is the lifecycle state, terminal outcome or monotonic version, in uppercase. It is **never omitted**: one-shot events use a terminal token such as `CREATED`, `PLACED`, `REQUESTED`, `CONFIRMED`, `DELETED` or `DEAD_LETTER`. If a state can recur for the same aggregate, either use the narrower aggregate (an attempt or refund id) or include the version/count in the token.
- Tokens contain no colon. Timestamps are epoch seconds or compact dates (`YYYYMMDD`), never a raw ISO string.
- The key is never derived from a random UUID, a request ID, a client value, or the wall-clock time at which the notification was created. A deterministic scheduled-tick bucket is allowed for periodic operational alerts, where the tick itself is the state.

Because `(recipient_kind, recipient_id, dedupe_key)` is unique, the same event + aggregate + state produces exactly one row per recipient. A second row requires a different aggregate id or state token. If a key would exceed the column limit, replace the **state token** with `H_<sha256hex>` of the canonical key; the key keeps its four segments and is never truncated.

Examples:

| Event | Dedupe key |
|---|---|
| Customer context created (one-shot) | `customer.created:customer_account:<id>:CREATED` |
| Order placed (one-shot) | `order.placed:order:<id>:PLACED` |
| Payment failed for an attempt | `payment.failed:payment_attempt:<attempt_id>:FAILED` |
| Payment became unknown | `payment.unknown:payment_attempt:<attempt_id>:UNKNOWN` |
| Order shipped | `order.shipped:order:<id>:SHIPPED` |
| Refund review required | `refund.review:refund:<refund_id>:REVIEW_REQUIRED` |
| Gallery asset deleted | `gallery_asset.deleted:gallery_asset:<asset_id>:DELETED` |
| Job dead-lettered | `job.dead_letter:job:<job_id>:DEAD_LETTER` |
| Scheduler tick failed | `scheduler.failed:dispatcher:<TICK_EPOCH>:FAILED` |

---

## 5. Recipient rules

- **Server-derived only.** The API derives the principal from the verified session and local records. No request body, query, path or header field may select a recipient.
- **Order events.**
  - Customer recipient: `orders.customer_account_id`.
  - Merchant recipient: `orders.store_id → stores.merchant_account_id`.
  - Never notify a merchant about another store's order, and never notify a customer about another customer's order.
- **Store, product, inventory and gallery events.** Recipient: `stores.merchant_account_id` of the affected store/product. A gallery asset may affect several merchants; fan out one row per merchant.
- **Admin operational events.** Recipients: active `AdminAccount` rows (`status = 'ACTIVE'`). The actor is excluded. All active admins may receive operational/security notices (dead-letter, scheduler failure, review queue, admin suspension/revocation); routine destructive admin actions are audited and do not notify other admins.
- **Admin security events.** A suspension/revocation notice is addressed to the affected `AdminAccount` even if it is now `SUSPENDED` (it is visible if reinstated) and to the remaining active admins. This is the one exception to the "active only" filter; it is still recipient-scoped and never sent to an ordinary identity.
- **Admin provisioning.** Creating an administrator (the Firebase admin user and the `AdminAccount` row) is **audit-only**; it sends no notification (owner, 2026-12-09).
- **Status re-check.** Recipients are resolved and checked in the creating transaction or job run. Routine notifications are not created for `CLOSED` customer/merchant contexts or non-active admins.
- **Admin is never linked.** Admin resolution uses `admin_accounts` only. It never joins `identities` and never uses an email allowlist or a token claim.

---

## 6. Event-to-recipient matrix

Legend for recipient cells:

- **R** = REQUIRED. The event is meaningful and actionable; implement it.
- **O** = OPTIONAL / low-noise. Useful but only if cheap and dismissible; never spam.
- **N** = explicitly NOT notified (not applicable, self-evident, or noise).

Link notation: `C:` storefront, `M:` merchant workspace, `A:` admin console. Paths are illustrative **[PROPOSED]**; the implementation uses the surface's real route.

### 6.1 Identity and account contexts

| Event | Trigger / source | Customer | Merchant | Admin | Dedupe key | Link |
|---|---|---|---|---|---|---|
| Customer context created | Provisioning creates `customer_accounts` | O (one welcome, low-noise) | N | N | `customer.created:customer_account:<id>:CREATED` | C:`/account` |
| Merchant context created | Provisioning creates `merchant_accounts` | N | O (one welcome) | N | `merchant.created:merchant_account:<id>:CREATED` | M:`/workspace` |
| Account closure blocked | Closure API returns a conflict with a reason | R | R | N | `account.closure_blocked:customer_account:<id>:<REASON_CODE>` or `account.closure_blocked:merchant_account:<id>:<REASON_CODE>` (the global retention applies, so a recurring block can notify again later) | C/M:`/account/settings` |
| Context closed | Customer or Merchant closure succeeds | N (cannot sign in afterwards; notifications for the context are deleted) | N (same) | O (operational summary) | `account.closed:customer_account:<id>:CLOSED` or `account.closed:merchant_account:<id>:CLOSED` | A:`/admin/accounts/<id>` |
| Final identity deletion / provider cleanup pending | Final context closed; Firebase delete outstanding | N (cannot sign in) | N | O (operational; only if it needs attention) | `identity.deletion_pending:identity:<id>:PENDING` | A:`/admin/identities/<id>` |

**Orphan identities (M7).** A Firebase identity that never completed local provisioning is **not automatically deleted**. There is no scheduled cleanup job and no `identity.orphan_deleted` notification event. The removal path is the authenticated self-service deletion described in [ADR-004](decisions/ADR-004-local-first-identity-deletion.md), plus explicit administrator action only where a documented administrative procedure exists.

### 6.2 Stores

| Event | Trigger / source | Customer | Merchant | Admin | Dedupe key | Link |
|---|---|---|---|---|---|---|
| Store created | Merchant creates a store | N | O (confirmation) | N | `store.created:store:<id>:CREATED` | M:`/workspace/stores/<id>` |
| Store paused | Merchant pauses | N | N (self-action; the screen is the feedback) | N | `store.paused:store:<id>:PAUSED` | M:`/workspace/stores/<id>` |
| Store reactivated | Merchant reactivates | N | N (self-action) | N | `store.reactivated:store:<id>:ACTIVE` | M:`/workspace/stores/<id>` |
| Store closure verification requested | Merchant requests closure / admin verification step | N | R (action needed) | O | `store.closure_verification:store:<id>:REQUESTED` | M:`/workspace/stores/<id>` |
| Store closure completed | Store becomes `CLOSED` | N | R | O | `store.closed:store:<id>:CLOSED` | M:`/workspace/stores/<id>` |
| Obligations blocking store closure | Closure attempt finds outstanding seller obligations | N | R | N | `store.closure_blocked:store:<id>:<OBLIGATION_FINGERPRINT>` | M:`/workspace/stores/<id>` |
| Admin-forced store action | Admin pauses/closes a store | N (not a party) | R (affected merchant) | N (audited; actor and other admins excluded) | `admin.store_action:store:<id>:<RESULTING_STATE>` | M:`/workspace/stores/<id>`; A:`/admin/stores/<id>` |
| Merchant account closure blocked | Merchant tries to close while a store or obligation remains | N | R | N | `merchant.closure_blocked:merchant_account:<id>:<REASON_CODE>` | M:`/workspace/settings` |

### 6.3 Products, inventory and gallery

| Event | Trigger / source | Customer | Merchant | Admin | Dedupe key | Link |
|---|---|---|---|---|---|---|
| Admin product takedown | Admin sets `admin_taken_down = true` | N | R | N (audited; no admin notice) | `product.takedown:product:<id>:ON` | M:`/workspace/products/<id>` |
| Takedown reversed | Admin clears the flag | N | R | N (audited; no admin notice) | `product.takedown:product:<id>:OFF` | M:`/workspace/products/<id>` |
| Product image URL deleted | A gallery asset referenced by the merchant's products is deleted | N | R (one per affected merchant; body counts affected products) | N (audited; no admin notice) | `gallery_asset.deleted:gallery_asset:<asset_id>:DELETED` | M:`/workspace/products?galleryAssetId=<asset_id>` (fallback: first affected product, with the count in the body) |
| Category archived/changed affecting products | Admin archives or reclassifies a category | N | R (if products become hidden or need action) / O otherwise | N (audited) | `category.changed:category:<id>:<STATE>` | M:`/workspace/products?category=<id>` |
| Product out of stock | Inventory reaches zero | N | N (dashboard signal is better) | N | `inventory.out_of_stock:product:<id>:<VERSION>` | M:`/workspace/inventory` |

Gallery entries are **deleted, not archived** (owner, 2026-12-08). A deleted image URL may leave product references unavailable; the frontend renders a "no image found" fallback. There is no automatic reassignment, and deletion is not prevented merely because products reference the asset. The merchant notice above is **REQUIRED**, one row per affected merchant, with the number of affected products in the body.

**Recommendation:** do not notify out-of-stock. It is high-frequency and low-signal for both parties; the merchant inventory screen and the storefront availability state already communicate it.

### 6.4 Orders, payments and fulfilment

| Event | Trigger / source | Customer | Merchant | Admin | Dedupe key | Link |
|---|---|---|---|---|---|---|
| Order placed | Checkout T1 commits | R (confirmation) | R (new order) | N | `order.placed:order:<id>:PLACED` | C:`/orders/<id>`; M:`/workspace/orders/<id>` |
| Payment succeeded | Checkout T2 / reconciliation | O (skip when the order-placed message already reported the same outcome) | O (skip when the order was already notified as paid at placement) | N | `payment.succeeded:payment_attempt:<id>:SUCCEEDED` | C:`/orders/<id>`; M:`/workspace/orders/<id>` |
| Payment failed | T2 applies a proven failure | R | N (nothing to fulfil) | N | `payment.failed:payment_attempt:<id>:FAILED` | C:`/orders/<id>` |
| Payment `UNKNOWN` / under confirmation | T2 or inquiry cannot decide | R (explicitly "under confirmation", never "failed") | O (do not fulfil yet) | N | `payment.unknown:payment_attempt:<id>:UNKNOWN` | C:`/orders/<id>`; M:`/workspace/orders/<id>` |
| Manual review started | Inquiry cap reached | O (we are checking) | O | R (review queue) | `payment.review.started:payment_attempt:<id>:REVIEW_STARTED` | A:`/admin/payments/<attempt_id>` |
| Manual review resolved | Admin records an outcome | R | R | N (actor; no admin notice) | `payment.review.resolved:payment_attempt:<id>:<OUTCOME>` | C:`/orders/<id>`; M:`/workspace/orders/<id>`; A:`/admin/payments/<attempt_id>` |
| Order shipped | Merchant marks shipped | R | O (self) | N | `order.shipped:order:<id>:SHIPPED` | C:`/orders/<id>`; M:`/workspace/orders/<id>` |
| Order delivered | System/simulated carrier records delivery (customer may confirm receipt or report an issue; admin corrections require evidence) | R | O | N | `order.delivered:order:<id>:DELIVERED` | C:`/orders/<id>`; M:`/workspace/orders/<id>` |
| Delivery attempt failed | Carrier/system records a failed delivery attempt (only if attempts are modelled) | O (action may be needed) | O | N | `order.delivery_attempt_failed:order:<id>:<ATTEMPT_NO>` | C:`/orders/<id>`; M:`/workspace/orders/<id>` |
| Return requested | Customer requests a return after delivery (manual handling; no automatic refund) | O (acknowledgement) | O | O | `order.return_requested:order:<id>:REQUESTED` | C:`/orders/<id>`; M:`/workspace/orders/<id>`; A:`/admin/orders/<id>` |
| Return received | Merchant/admin records receipt of returned goods | O | O | O | `order.return_received:order:<id>:RECEIVED` | C:`/orders/<id>`; M:`/workspace/orders/<id>`; A:`/admin/orders/<id>` |
| Overdue delivery | Expected delivery date passed without delivery | N (no ETA field in the current model) | N (same) | N | `order.delivery_overdue:order:<id>:<YYYYMMDD>` | C/M order |
| Customer receipt confirmation | Customer confirms receipt | O | R | N | `order.receipt_confirmed:order:<id>:CONFIRMED` | M:`/workspace/orders/<id>` |
| Delivery issue reported | Customer reports a problem | O (acknowledgement) | R | R (needs investigation) | `order.delivery_issue:order:<id>:<ORDER_STATUS>` | C:`/orders/<id>`; M:`/workspace/orders/<id>`; A:`/admin/orders/<id>` |
| Cancellation requested | Customer requests cancellation | O (self) | R | O | `order.cancel_requested:order:<id>:REQUESTED` | M:`/workspace/orders/<id>` |
| Order cancelled | Guarded order transition | R | R | O | `order.cancelled:order:<id>:CANCELLED` | C:`/orders/<id>`; M:`/workspace/orders/<id>` |
| Refund requested | Customer/admin requests a refund | O (unless actor) | O (unless actor) | O (unless actor) | `refund.requested:refund:<id>:REQUESTED` | C:`/orders/<id>`; M:`/workspace/orders/<id>`; A:`/admin/refunds/<id>` |
| Refund succeeded | Refund job applies success | R | O | N | `refund.succeeded:refund:<id>:SUCCEEDED` | C:`/orders/<id>` |
| Refund failed | Refund job applies a terminal failure | R | O | R (manual review) | `refund.failed:refund:<id>:FAILED` | C:`/orders/<id>`; A:`/admin/refunds/<id>` |
| Refund `UNKNOWN` | Refund outcome inconclusive | O ("still processing") | O | O | `refund.unknown:refund:<id>:UNKNOWN` | C:`/orders/<id>`; A:`/admin/refunds/<id>` |
| Refund review required | Refund needs manual handling / shipment is blocked | O | O | R | `refund.review:refund:<id>:REVIEW_REQUIRED` | A:`/admin/refunds/<id>` |
| Shipment blocked by pending refund | Merchant attempts to ship | N | R | N | `order.ship_blocked:order:<id>:<REFUND_ID>` | M:`/workspace/orders/<id>` |

The delivery-attempt and return rows are **OPTIONAL** and apply only when the underlying attempt/return data exists; they must not become required noise. Overdue delivery is **NOT** notified until the order model stores an expected-delivery date. For **Refund requested**, the actor is never notified of their own request; only the other parties receive the notice. No email or push channel is added.

### 6.5 Administration and operational failures

| Event | Trigger / source | Customer | Merchant | Admin | Dedupe key | Link |
|---|---|---|---|---|---|---|
| Job dead-lettered | `jobs` exhausts attempts | N | N | R | `job.dead_letter:job:<id>:DEAD_LETTER` | A:`/admin/jobs/<id>` |
| Scheduler trigger failed or missed | Dispatcher returns an error, or no tick in the expected window | N | N | R | `scheduler.failed:dispatcher:<TICK_EPOCH>:FAILED` (deterministic time bucket) | A:`/admin/jobs` |
| Repeated trigger failure | Consecutive failed ticks exceed a threshold | N | N | R (one escalating notice per streak) | `scheduler.failed_streak:dispatcher:<FIRST_FAILED_EPOCH>:ESCALATED` | A:`/admin/jobs` |
| Payment/refund review queue item | A case needs an administrator | N | N | R | `review.queue:payment_attempt:<attempt_id>:QUEUED` / `review.queue:refund:<refund_id>:QUEUED` | A:`/admin/reviews` |
| Destructive admin action performed | Admin closes/suspends/takes down something | R (only if affected) | R (only if affected) | N (audited; no admin notice) | `admin.action.<action>:<resource_type>:<resource_id>:<STATE>` | Target record on the affected surface |
| Admin account suspended / session revoked | Admin security action | N | N | R (affected admin visible if reinstated, plus remaining active admins) | `admin.suspended:admin_account:<id>:SUSPENDED` / `admin.session_revoked:admin_account:<id>:<SESSION_ID>` | A:`/admin/admins/<id>` |
| Gallery asset deleted | Admin deletes an asset (canonical event in §6.3) | N | R (each affected merchant) | N (audited; no admin notice) | `gallery_asset.deleted:gallery_asset:<id>:DELETED` (same key as §6.3; no second row) | M:`/workspace/products?galleryAssetId=<asset_id>`; A:`/admin/gallery` |
| Provider identity deletion exhausted | Firebase deletion job dead-letters | N | N | R | `identity.provider_deletion.dead_letter:identity:<id>:PROVIDER_DEAD_LETTER` | A:`/admin/identities/<id>` |
| Reconciliation resolved for a user | Payment reconciliation reaches a terminal outcome | R | R (if an order is affected) | N (audited) | `payment.reconciled:payment_attempt:<id>:<OUTCOME>` | C:`/orders/<id>`; M:`/workspace/orders/<id>` |

Specific rows take precedence over the generic destructive-action row: store actions use §6.2, and product takedown/reversal and gallery deletion use §6.3. The §6.5 gallery row is a cross-reference with the same dedupe key, so it cannot create a second row. Other administrators are not notified of routine admin actions; those are audited. Admin notifications are reserved for security events, operational failures/dead letters and review queues.

### 6.6 Explicitly not notified

These are deliberately silent. The list prevents "notify everything" drift:

- Sign-in, sign-out, token refresh, ordinary profile reads.
- Cart add/update/remove, browsing, search and wishlist-less catalogue views.
- A merchant editing their own store, product or inventory (their screen is the feedback).
- Every successful admin read or list view.
- Stock changes above zero, price edits, product image ordering.
- A payment attempt's intermediate `INITIATED → PENDING` dispatch marker.
- Job success, routine lease reaping and routine reconciliation with no user-visible outcome.
- Marketing, recommendations or "someone viewed your product".
- **Administrator provisioning** (creating the Firebase admin user or the `AdminAccount` row): audit-only, no notification (owner, 2026-12-09).

### 6.7 Missing feedback cases found

The matrix adds cases the current baseline does not communicate at all:

1. **Admin actions affecting merchants** (forced store pause/closure, product takedown) currently only appear in the audit log; the affected merchant is not told.
2. **Closure blockers** are returned as an API conflict only at the moment of the attempt; a reason-specific notification preserves why.
3. **Refund review outcomes** are not surfaced to the customer or merchant, even though money and shipment are blocked.
4. **Delivery disputes** are customer-visible only in the order; the merchant and an administrator need a durable notice.
5. **Payment `UNKNOWN`** risks being misread as failure; the customer needs an explicit "under confirmation" message.
6. **Gallery asset impact** is invisible to merchants whose product images reference the asset.
7. **Admin suspension/session revocation** needs a notice to the remaining administrators and a record for the affected admin.
8. **Dead-letter and scheduler failures** currently live only in logs/jobs; an admin inbox makes them actionable.

---

## 7. Read state, history and UI responsibilities

**[PROPOSED]** One shared inbox component (for example a notification bell plus an inbox route) is consumed by all three surfaces with surface-specific link resolution.

| Responsibility | Detail |
|---|---|
| Routes | Storefront and merchant workspace: `/notifications`; admin console: `/admin/notifications` (owner, 2026-12-09). Sub-routes may be finalised in the Phase 5/6 plans. |
| Unread badge | Count from `GET /api/v1/notifications/unread-count`; refreshed on app-shell load, route change, window focus and after any read/dismiss mutation. Without push it may be stale between refreshes; a bounded poll (for example 60 s while the tab is visible) or a manual refresh is optional. No background push. |
| Inbox list | Newest first, paginated. Shows title, short body, relative time, unread indicator and type. |
| Filters | `unreadOnly` and `type` in Stage 1. Changing a filter resets the cursor. No saved preferences. |
| Deep links | `link_path` is resolved inside the same surface. Unknown or foreign paths fall back to the inbox, never to an external URL. |
| Mark one read | On explicit action or when following the link. Idempotent. |
| Mark all read | One action, bounded by the principal's unread rows. |
| Dismiss | Optional in Stage 1. When shown, deletes the row via `DELETE`; confirm only if the UI already confirms destructive actions. |
| History | Read rows remain until retention expiry. No separate archive screen. |
| Empty state | "You're all caught up" with no error styling. |
| Error state | Retry affordance. `401` sends the user to sign-in; `403` shows an access-unavailable message (not a sign-in loop); a foreign/absent notification is a generic not-found, not "belongs to someone else"; `429` keeps the current list and shows a retry after the indicated delay with bounded backoff. |
| Accessibility | Semantic list and headings; keyboard reachable; visible focus; unread state is not conveyed by colour alone (text/`aria-label`); the badge is not an `aria-live` firehose; targets meet the project's touch-size guidance; responsive at narrow widths; respects reduced motion. |
| Preferences | None in Stage 1 beyond read/dismiss. `NOTF-03` remains deferred. |

The admin console uses the same component with admin routes. It must not reuse an ordinary user's session or inbox.

---

## 8. API operations

**[PROPOSED]** REST under `/api/v1`. The principal comes from the authenticated session; there is **no recipient parameter** on any operation. Administrators use the same endpoints with an admin principal.

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/v1/notifications` | `cursor?`, `limit?` (default 20, max 50), `unreadOnly?`, `type?` | `{ items: Notification[], nextCursor: string \| null }` | Principal-scoped. Sorted `created_at DESC, id DESC`. Cursor is opaque and bound to the filter set; `nextCursor` is `null` on the last page. |
| `GET` | `/api/v1/notifications/unread-count` | — | `{ count: number }` | Cheap count for the badge. |
| `PATCH` | `/api/v1/notifications/{id}/read` | empty body | `Notification` | Idempotent. Foreign/absent id → `404` (non-disclosing). |
| `POST` | `/api/v1/notifications/read-all` | empty body | `{ updated: number }` | Sets `read_at` on all unread rows for the principal. |
| `DELETE` | `/api/v1/notifications/{id}` | — | `204` | Optional in Stage 1; required if the inbox exposes dismiss. Foreign/absent id → `404`. |

`Notification` response fields: `id`, `type`, `title`, `body`, `resourceType`, `resourceId`, `linkPath`, `readAt`, `createdAt`. The response never includes `recipient_kind`, `recipient_id` or `dedupe_key`.

Administrator-only retention settings (separate from the inbox operations above):

| Method | Path | Request | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/v1/admin/settings` | — | `{ notificationsRetentionDays: number }` | Admin principal only. |
| `PATCH` | `/api/v1/admin/settings` | `{ notificationsRetentionDays: number }` | `{ notificationsRetentionDays: number }` | Integer **1–365**; `422` outside the bounds (`0` is invalid: there is no never-purge mode). Every change is written to `audit_events` with the old and new values, and invalidates the purge cache. |

Errors follow the API's sanitized envelope: `401` unauthenticated; `403` only when the shared auth guard denies the authenticated principal's account context (for example suspended or closed) on this known route — never for another principal's notification id; `404` foreign or absent notification; `422` invalid filter, `type` or cursor; `429` rate-limited, with `Retry-After`. Reads are rate-limited per principal.

Filters and cursor: `cursor` is opaque and bound to the filter set (`unreadOnly`, `type`) and ordering. The client drops the cursor whenever a filter changes; a cursor presented with different filters returns `422 INVALID_CURSOR`. `nextCursor` is `null` at the end. `type` is validated against the versioned creation allowlist; an unknown value returns `422`. `limit` is an integer from 1 to 50.

---

## 9. Reliability, security and privacy

**Reliability.**

- Idempotent creation via the unique `(recipient_kind, recipient_id, dedupe_key)` constraint and `ON CONFLICT DO NOTHING`; retries cannot duplicate.
- Small fan-out is transactional with the business change; large fan-out is a durable job written in the same transaction (transactional outbox).
- The job re-resolves recipients and is safe to replay. Dead-letter is visible.
- Read operations are idempotent. Dismiss is a delete; the dedupe key prevents accidental recreation.
- No exactly-once claim: at-least-once fan-out plus dedupe is the contract.

**Security and privacy.**

- Authorization is per recipient: every query includes the principal's `(recipient_kind, recipient_id)`. A notification id from another principal returns `404`, never data.
- Recipients are server-derived. No recipient field exists in the API.
- Admin is a separate principal with no identity link; admin and ordinary inboxes cannot cross.
- No cross-tenant content. Merchant notifications are scoped to their store; customer notifications to their account.
- Bodies and links contain no raw tokens, Firebase UIDs, provider payloads, secrets or another person's PII.
- `link_path` is server-generated and validated as an internal relative path. The UI never follows an arbitrary external URL from a notification.
- The table is not a cache of business records and has no FK that could block deletion or closure.
- Retention and context-closure deletion limit personal-data lifetime.
- No email/push means no third-party data sharing for notifications.
- Notification reads are not audited (they are not privileged actions); admin destructive actions remain audited in `audit_events`.

---

## 10. Reconciliation with the existing architecture and domain model

Most cross-document work is already reflected elsewhere: this document exists, `domain-model.md` has the notification entity with the canonical index shape, `system-architecture.md` has the Notifications module and the `NOTIFICATION_FANOUT` job, `flows.md` §14 covers the flow, and `README.md` is updated. `security-reliability.md` §3.10, `operations-cost.md` §4.3 and the ADR-018 row in `decisions/README.md` are also reconciled.

Reconciled: `.planning/REQUIREMENTS.md` now defines `NOTIF-01`–`NOTIF-05` (with `NOTF-01`–`NOTF-03` kept as v2 email/push/preferences) and the out-of-scope email row is narrowed. The ERD is maintained with the other diagram sources.

Still outstanding:

1. **Implementation follow-ups (not documentation):** add the inbox and admin-settings endpoints to the OpenAPI contract, the generated client, the three inbox routes (`/notifications` on the storefront and merchant surfaces, `/admin/notifications` in the admin console) and the `NOTIFICATION_FANOUT` / `NOTIFICATION_PURGE` job handlers.

---

## 11. Open points

| Point | Status / recommendation |
|---|---|
| Retention period and purge cadence | **[RESOLVED owner, 2026-12-09]:** 30-day default, admin-configurable 1–365 at runtime, persisted in `system_settings`, audited, purged on `created_at`; no `expires_at`. Not a legal period. |
| Welcome notifications | [PROPOSED] optional and low-noise; drop them if they feel like filler. |
| Exact inbox routes and `link_path` allowlist per surface | **[RESOLVED owner, 2026-12-09]:** `/notifications` on the storefront and merchant surfaces, `/admin/notifications` in the admin console; sub-routes and the `link_path` allowlist may be finalised in the Phase 5/6 plans. |
