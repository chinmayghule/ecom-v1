# System Architecture

**Status:** owner-approved architecture baseline (owner, 2026-12-08). This
document describes the **target** architecture; design details still labelled
**[PROPOSED]** remain open. It is not a description of the current Phase 1
implementation, which still uses Clerk (see README discrepancy D1).

**Legend:** **[CONFIRMED]** = owner decision or accepted requirement;
**[PROPOSED]** = technical recommendation awaiting approval;
**[UNRESOLVED]** = genuine owner decision or missing input (see
[`unresolved-decisions.md`](unresolved-decisions.md)).

---

## 1. Purpose, scope and non-goals

**Purpose.** Describe how the ecom-v1 marketplace-lite system is composed: its
actors, containers, API modules, trust boundaries, data ownership, request and
background paths, and deployment shape. It is the architecture map that the
other baseline documents reference.

**Scope.** Whole-system target architecture for the mandatory ecom-v0 Stage 1
(Complete Monolith) and Stage 2 (Hardened Monolith) scope plus the ecom-v1
requirements. It covers both the running system and the boundaries between
modules.

**Non-goals of this document.**

- It does not restate the entity/relationship detail of
  [`domain-model.md`](domain-model.md).
- It does not restate the threat model or control catalogue of
  [`security-reliability.md`](security-reliability.md).
- It does not restate free-tier limits or cost analysis of
  [`operations-cost.md`](operations-cost.md).
- It is not an implementation plan, migration plan, or Phase 1 conformity
  audit. No application code, Prisma schema, migration, dependency, deployment
  configuration or GSD state is changed by this baseline.

---

## 2. Architecture principles

| # | Principle | What it means | Label |
|---|---|---|---|
| P1 | **Modular monolith** | One NestJS API and one Next.js web application. Modules have explicit ownership and boundaries but deploy together. | **[PROPOSED]** |
| P2 | **PostgreSQL is authoritative for application authorization** | The Firebase token proves *who* the caller is. Local identity, account-context, capability and ownership rows decide *what* they may do. | **[CONFIRMED]** principle; concrete guard/scheme **[PROPOSED]** (see [ADR-001](decisions/ADR-001-firebase-authentication.md)) |
| P3 | **Firebase only for authentication** | Firebase supplies credentials, sign-in, token issuance and provider-side user operations. It is not an application database, and roles are never derived from token claims or mutable email; claims are UI convenience only. | **[CONFIRMED]** |
| P4 | **No Firestore, no dual-write** | PostgreSQL is the sole application database. Nothing is mirrored to another database. | **[CONFIRMED]** |
| P5 | **Zero spend** | Deployment and operation must fit free tiers: Vercel Hobby, Render Free (approved initial backend host), Neon Free, Firebase Spark. | **[CONFIRMED]** |
| P6 | **Explicit failure handling** | Every external call has a typed outcome. Unknown is not failure: a timeout or lost response is `UNKNOWN` and is reconciled, never silently restocked or reported as declined. | **[CONFIRMED]** |
| P7 | **Backend-derived money** | Integer paise; totals from server-side prices; flat ₹40 shipping, free at ₹500 subtotal. The browser never supplies a trusted total. | **[CONFIRMED]** |
| P8 | **Least disclosure** | Foreign or unauthorized resources return a non-disclosing 404. Errors carry stable codes, not provider messages, secrets or PII. | **[PROPOSED]** |

P1 does not mean "one unstructured codebase": each API module in §4 owns its
tables and use cases, and cross-module work goes through a module service or an
explicit job, not through another module's tables.

---

## 3. System context

![System context](diagrams/system-context.svg)

Source: [`diagrams/system-context.mmd`](diagrams/system-context.mmd) · rendered
[`system-context.svg`](diagrams/system-context.svg).

**Actors**

| Actor | Description | Primary surfaces |
|---|---|---|
| **Customer** | Authenticated ordinary person. Customer Account is the baseline shopping context. | Storefront, cart, checkout, orders |
| **Merchant** | Ordinary person who has self-onboarded a Merchant Account. May also be a customer. | Merchant workspace, store/order management |
| **Administrator** | Privileged operator with a separate Firebase user record and an AdminAccount record in PostgreSQL. Provisioned manually by a privileged process; no public signup and no ordinary-user escalation. | Admin console |

**External systems**

| System | Role | Trust |
|---|---|---|
| Browser (Next.js app) | Renders storefront, merchant workspace and admin console; holds Firebase client SDKs and the generated OpenAPI client. | Untrusted input; never an authorization boundary. |
| NestJS API | Sole server-side authority for business rules and access. | Trusted application boundary. |
| Neon PostgreSQL | Sole application database and durable job store. | Authoritative for application state. |
| Firebase Authentication | The identity provider for ordinary and admin users in one Firebase project. Administrators have separate Firebase user records and credentials. | Trusted for authentication evidence only; app authorization comes from local records. |
| Mock payment adapter | Deterministic in-process simulation of success, known failure, success-with-lost-response and unavailability. | Simulated; never handles card data. |
| cron-job.org (scheduler) | Sends an authenticated HTTPS POST with a secret custom header to a protected backend endpoint as a wake-up/dispatch trigger. | Untrusted network input; authenticated by the secret header. It does not process jobs. |
| External image hosts | Serve product image bytes from admin-curated URLs. | Untrusted content; app stores validated URLs only. |

There is one Firebase project for ordinary and admin authentication;
administrators have separate Firebase user records. Firebase as the IdP is
**[CONFIRMED]**, as is local (PostgreSQL) authorization from AdminAccount and
account-context records. Firebase custom claims and email are UI conveniences
only, never authorization inputs.

---

## 4. Container and component view

![Container architecture](diagrams/container-architecture.svg)

Source: [`diagrams/container-architecture.mmd`](diagrams/container-architecture.mmd)
· rendered [`container-architecture.svg`](diagrams/container-architecture.svg).

### 4.1 Web containers

| Container | Responsibility | Must not |
|---|---|---|
| Storefront routes | Catalogue, product detail, cart, checkout, order history UI. | Enforce ownership or totals; it displays server results. |
| Merchant workspace | Store/product/inventory/order management UI for the signed-in merchant. | Infer merchant scope from client state. |
| Admin console | Privileged management UI, including the background-processes dashboard (job and dead-letter visibility, audited manual trigger/retry, evidence-backed delivery corrections). | Share credentials or sessions with ordinary surfaces. |
| Shared notifications / inbox surface | One reusable inbox component on the storefront, merchant workspace and admin console: unread badge, list/filter, deep links, mark one/all read and dismiss. | Derive notifications from domain state, trust a client-supplied recipient, or act as an authorization check. |
| Firebase client SDKs | Sign-in, token refresh and sign-out against the single Firebase project, including passwordless email-link sign-in for administrators. | Hold authorization decisions or provider admin secrets. |
| Generated OpenAPI client | Typed access to `/api/v1`. | Contain hand-written business rules that diverge from the contract. |

The product gallery has a dedicated page/route. Clickable thumbnails select the
displayed image, "see more images" reveals and scrolls the thumbnails in place,
and zoom is available; there is no carousel.

Approved frontend tooling: the Vercel Labs UI SDK (official `vercel-labs/ui`;
`@ui-sdk/react` + `@ui-sdk/core`) and shadcn/ui are distinct approved tools, and
the Google Chrome Modern Web Guidance skill (official
`GoogleChrome/modern-web-guidance`) is approved for relevant frontend work.

### 4.2 API modules and boundaries

One NestJS modular monolith. Each module owns the listed concerns and **must
not** reach into another module's tables; it calls that module's service or
enqueues a job.

| Module | Owns | Must not own |
|---|---|---|
| **Authn + local authorization guards** | Firebase ID-token verification against the single Firebase project; identity lookup by `firebase_uid`; pending-deletion/lifecycle/suspension checks; account-context and capability checks; request principal. | Business use cases, role grants, Firebase user administration, account creation itself. |
| **Identity and account contexts** | Identity records; Customer and Merchant Account contexts; context creation/closure; root lifecycle and pending-deletion records; AdminAccount records in PostgreSQL (the authorization source for administrators); passwordless email-link admin sign-in; orphan Firebase identities left in place with an authenticated deletion path (M7). | Orders, payments, catalogue, store operations. |
| **Merchants and stores** | Merchant profile; Store profile; Store lifecycle (`ACTIVE`/`PAUSED`/`CLOSED`); store ownership. | Products, inventory, order money, customer identity. |
| **Catalogue and gallery** | Categories; products; product-image references (maximum 8 per product); admin-curated GalleryAsset metadata (alt text, source, creator, licence, attribution, categories) and URL validation; publish/archive. Gallery assets are **deleted**, not archived: deletion is the only removal operation, a deleted asset's URL may leave existing product references unavailable, and the frontend shows a fallback for a missing image. Product `ARCHIVED` status remains a product lifecycle state. | Inventory counts, image bytes, store ownership. |
| **Inventory** | Stock levels; the conditional decrement and restock primitives. | Cart reservations (adding to cart never reserves stock), pricing, order state. |
| **Cart** | Customer cart and items; quantity changes; server-side price/availability projection. | Stock holding, order creation, payment. |
| **Checkout** | Orchestration of price/availability revalidation, total derivation, T1/T2 boundaries, idempotency, stock hold, job enqueue; owns the per-customer placement lease and placement-operation record. | Gateway implementation, order fulfilment, refund processing. |
| **Payments and mock adapter** | PaymentAttempt and PaymentEvent ledger; charge/inquire/refund simulation; reconciliation decisions. | Order business state directly — it requests guarded order transitions through Orders. |
| **Orders and fulfilment** | Orders, order items, the order status as the fulfilment lifecycle, order state machine, merchant-scoped views, ship/deliver transitions. | Payment authorization, stock arithmetic (uses Inventory), customer profile. |
| **Notifications** | In-app notification rows, server-derived recipient resolution, read state, dedupe and the fan-out handler. No external delivery provider. | Email/SMS/push delivery, authorization decisions, business state. |
| **Administration** | Admin principal from the local AdminAccount record; the documented minimum operational scope (account/identity visibility and session revocation; merchant/store/obligation visibility; product take-down; category and gallery management; order/payment/job visibility; audit history) plus the background-processes dashboard. Explicit exceptions are narrow: manual job trigger/retry is audited, and delivery corrections require evidence and audit. | Ordinary user flows, shared credentials, public signup, or an email-allowlist/claim-based admin check. |
| **Jobs** | Durable job rows, the protected dispatch endpoint, claim/lease/reap/retry/dead-letter mechanics and the handler registry. Runs inside the API process as an ordinary internal service. One Jobs module with internal dispatcher/handler-registry/query services, with handler implementations owned by their domain modules (owner-approved 2026-12-09, U-20). | Business decisions; handlers call the owning module idempotently. It is not a separate background module or worker deployment. |
| **Audit** | Append-only audit and lifecycle events with actor, action, resource and non-PII detail. | Mutable business state, secrets, raw provider subjects, PII. |
| **OpenAPI assembler** | The single `/api/v1` contract document and generated-client drift gate. | Runtime business logic or a second handwritten schema. |

Cross-cutting platform pieces (global validation pipe, sanitized exception
filter, Pino logging, health endpoints) wrap every request but are not business
owners.

Shopping is per Store: one persistent cart per Customer per Store, and each
checkout creates one independent Order for that Store with its own payment
attempt and order-level fulfilment lifecycle (the order status). Checkout is
never combined across stores, and each Order belongs to exactly one Store and
one Merchant Account. Shipping is charged per Store order (₹40, free at ₹500
subtotal).

Store lifecycle is `ACTIVE` → `PAUSED` → `CLOSED` only (`PAUSED` → `ACTIVE` is
allowed); there is no direct `ACTIVE` → `CLOSED`. A paused store accepts no new
orders while existing obligations remain resolvable, and a store cannot close
while seller obligations remain. A Merchant Account closes only after every
store is `CLOSED` and no obligations remain. There is no automatic operational
work. A Merchant Account may own multiple stores.

The ERD in [`diagrams/erd.mmd`](diagrams/erd.mmd) is the reference for module
data relationships; entity detail lives in [`domain-model.md`](domain-model.md).

---

## 5. Trust boundaries

| Boundary | Untrusted side | Trusted side | Rule |
|---|---|---|---|
| Browser ⇄ API | Everything from the browser: paths, IDs, prices, quantities, role hints. | NestJS after validation and authorization. | Validate shape, then authorize from server state. Frontend guards are never a security boundary. |
| Firebase token ⇄ API | A bearer token that may be expired, copied, stale, or belong to a user whose provider identity no longer exists. | Guard after signature/issuer/audience verification. | The token is **evidence of authentication only**. It never carries app authorization; claims and email are UI conveniences. Admin authorization comes from the local AdminAccount record, never an email allowlist or custom claim. Administrators sign in passwordlessly with a Firebase email link; that proves authentication only, and the local AdminAccount still decides authorization. A valid token does not prove the external identity still exists. |
| API ⇄ PostgreSQL | Network/driver failures. | Local rows written by the application. | PostgreSQL is authoritative for identity lifecycle, contexts, capabilities and ownership. Deny when local state says deleted, pending deletion or suspended, even if the token is still valid. |
| Admin console ⇄ API | An ordinary identity, or a stale admin token, attempting admin access. | API after authentication plus local AdminAccount authorization. | Administrators have separate Firebase user records in the same project. An ordinary Identity is never an AdminAccount; there is no escalation path and no public admin signup. |
| cron-job.org ⇄ dispatch endpoint | Anyone on the network who can reach the endpoint. | API after verifying the secret custom header. | The endpoint is non-public and authenticated by a secret custom header (never a URL or repository secret). It accepts no job payload from the caller, only a wake-up tick, and starts bounded processing in the existing backend. |
| Checkout ⇄ mock gateway | Simulated responses. | Checkout/Payments modules. | The mock is deterministic and simulated. It never collects, stores or logs card data and never presents simulation as real processing. |
| Product images | Arbitrary external URL content. | GalleryAsset validation. | Only admin-curated, validated external URLs are stored. The app stores URLs, not bytes. A deleted asset may leave a product reference without a working image; the frontend shows a fallback. |
| Notifications ⇄ recipients | The inbox read API on any surface. | Notifications module after principal-scoped authorization. | In-app notifications are **not an authorization mechanism** and never grant access or carry cross-tenant data. Recipients are server-derived from the principal that owns the affected record; the API exposes no recipient parameter. |

---

## 6. Data ownership

| Data | Owner | Notes |
|---|---|---|
| Identities, Firebase UID mapping, pending-deletion records | PostgreSQL (Identity context) | `firebase_uid` is the only external identity key. Email is mutable profile data, never an identity key. |
| Customer and Merchant Account contexts, addresses | PostgreSQL | One active context of each type per identity at most; closed contexts retained with their IDs. A new context after closure gets a new ID. Closing one context does not delete the root identity while another remains; closing the final context deletes the Firebase identity. Email is never used to reconnect identities. |
| AdminAccount records | PostgreSQL | Separate admin records. An ordinary Identity is never an AdminAccount. Authorization is read from this local record; Firebase credentials are separate. |
| Stores, products, gallery metadata, inventory | PostgreSQL | Merchant-scoped queries are constrained by `merchant_account_id`; customer queries by `customer_account_id`. |
| Carts and cart items | PostgreSQL | Authenticated customers only. |
| Orders, order items, snapshots | PostgreSQL | Retained business records; `ON DELETE RESTRICT`; never cascade-deleted. |
| Payment attempts, events, refunds, idempotency keys | PostgreSQL | The ledger is the source of truth for payment outcomes. |
| Jobs | PostgreSQL | Durable, transactional, at-least-once execution. |
| Audit/lifecycle events | PostgreSQL | Append-only, non-PII. |
| Credentials, password hashes, provider sessions, refresh tokens | Firebase Authentication (single project) | Provider-owned. The app never stores passwords. Administrators use separate Firebase user records in the same project. |
| Product image bytes | External image hosts | The app stores only validated URLs. |

There is one Firebase project and no second application database. Firebase is
not used as a data store for profiles, orders, jobs or AdminAccount records.

---

## 7. Key request flow

Every authenticated request follows the same shape:

```text
Browser
  │  HTTPS + Authorization: Bearer <Firebase ID token>
  ▼
NestJS guard
  1. verify the Firebase ID token (single project), then apply hybrid
     revocation: local account-state checks on every protected request, and
     a Firebase revocation check on admin routes and sensitive operations
     (fail closed if that privileged check is unavailable)
  2. load local Identity by firebase_uid
     (never auto-provision on GET /me; missing identity is denied)
  3. deny if Identity is DELETED, has a pending-deletion marker or
     pending-deletion record, is suspended, or is missing
  4. load the required account context (customer / merchant / admin);
     admin authorization comes from the local AdminAccount record
  5. deny if the context is not ACTIVE, the capability is absent,
     or the resource is outside the caller's ownership scope
  ▼
Module use case
  ▼
PostgreSQL transaction (business change + audit + job row)
  ▼
Response (2xx) or stable error code (4xx/5xx)
```

**Stale-token denial.** Firebase ID tokens remain signature-valid until they
expire, and a valid token does not prove the external identity still exists.
After an account closure or deletion, local rows (context `CLOSED`, identity
`DELETED`, temporary pending-deletion record) are checked on every request. Local authorization therefore denies access immediately, independently
of whether Firebase has revoked the provider user or refresh tokens yet. No
request may cache a positive authorization decision past the local state change
without a fail-closed invalidation.

**Provisioning.** Automatic identity creation from `GET /me` is **not
approved**. Explicit provisioning with Firebase Admin user-existence
verification, UID uniqueness/race safety, no re-provision while external
deletion is pending, and fail-closed behaviour is **owner-approved** (2026-12-08,
U-18 resolved). There is no permanent HMAC tombstone: the pending-deletion record
and provider UID are retained only until Firebase deletion is confirmed, then the
UID is cleared, with no email-based reconnection.

**Admin sign-in.** Administrators authenticate with passwordless Firebase email-link sign-in; there is no TOTP/MFA/SMS or recovery-code store. The link proves authentication only. The local `AdminAccount` record still decides authorization, and last-admin protection still applies. Recovery is a fresh email link; for a single admin the mailbox is the authentication boundary, and a lost sole-admin mailbox requires out-of-band operator access (Firebase project owner console plus database) to provision a replacement identity. Another active administrator, where one exists, may provision the replacement instead. The single-admin bootstrap/recovery runbook is in [`operations-cost.md`](operations-cost.md) §10.1. Admin routes and sensitive operations also run the Firebase revocation check (U-12).

**Orphan identities (M7).** A Firebase identity whose local account context was never completed is allowed to remain. There is no automatic orphan-identity deletion; an authenticated deletion path lets the user remove an unwanted identity using the same fail-closed guards.

**Deletion.** A local PostgreSQL transaction denies access and writes a durable
pending-deletion marker. A synchronous Firebase delete is attempted outside the
transaction with limited retries; if it fails, a durable background job is the
fallback. Crash recovery covers the gap between the local transaction and
queueing. Access stays denied while deletion is pending. The external identity
may remain for roughly 24 hours or more if the provider or scheduler is
unavailable; that is accepted.

**Error mapping.** Validation failures are 400; unauthenticated is 401;
authenticated-but-forbidden is 403; foreign resources are non-disclosing 404;
state/stock/idempotency conflicts are 409; confirmed payment decline is 402;
uncertain payment is 202; unavailable dependency is 503. Exact codes are
**[PROPOSED]** unless a requirement fixes them.

**Payment outcomes.** The deterministic mock gateway stays. Payment attempts are
persistent, idempotent and protected against duplicates and out-of-order events.
An ambiguous outcome is explicit: `UNKNOWN` is never treated as `FAILED` merely
because an inquiry timed out or retries were exhausted. Reconciliation is
evidence-based. Owner decisions (2026-12-08): inquiry is capped at **six
attempts or 24 hours, whichever first**, then **audited manual review with
evidence** and **no additional administrator powers**; **inventory stays held
while the outcome is inconclusive and is released only on a proven failure,
never merely a timeout** (U-16 resolved). U-07 and U-15 are also resolved: a
proven pre-dispatch failure releases inventory while anything after dispatch
without proof is `UNKNOWN`; the evidence standard and the customer/merchant/admin
messaging are defined in [ADR-010](decisions/ADR-010-payment-attempt-ledger-unknown.md).
No admin powers or automatic inventory release are assumed.

---

## 8. Background work flow

There is no always-on worker, in-memory queue, message broker, paid queue or
separate worker deployment **[CONFIRMED]**. The Jobs service is an ordinary
internal module of the API process, not a separate background module or
deployment. Background work is durable PostgreSQL rows written in the same
transaction as the business change (transactional outbox):

```text
Business transaction
  └─ writes business rows + audit + jobs row(s)          (atomic)

Wake-up (either)
  ├─ request-triggered dispatch after commit             (low latency)
  └─ cron-job.org → HTTPS POST + secret header → protected endpoint
       (fallback wake-up; the trigger is not the processor)

Protected endpoint
  ├─ verify the secret custom header; reject otherwise
  ├─ start bounded processing in the existing backend
  └─ acknowledge promptly (202 Accepted or 200 OK)
       (accepted, not succeeded; never falsely claim acceptance)

Processing (bounded batch)
  ├─ reap expired leases
  ├─ claim due jobs: FOR UPDATE SKIP LOCKED, set lease
  ├─ run handler idempotently
  │    ├─ success → SUCCEEDED
  │    ├─ retryable → reschedule with capped backoff + jitter
  │    └─ exhausted → DEAD_LETTER (admin retry/manual)
  └─ return processed count
```

- **Trigger, not processor:** cron-job.org sends an authenticated HTTPS POST with
  a secret custom header (never in the URL or repository). The request is a
  wake-up/dispatch trigger only. Two daily scheduler requests are used, the
  second 2–5 minutes after the first; the exact clock times are an operational
  setting (U-08 resolved, 2026-12-08). No unnecessary polling.
- **Best effort, not guaranteed:** due work is persisted and processed in
  bounded batches. On a cold or unavailable free-tier host both scheduled
  requests may fail; later runs recover from the durable rows (M4 resolved).
  No execution is promised.
- **Truthful acknowledgement:** the protected endpoint responds 202 Accepted or
  200 OK once processing has been accepted. That response means accepted, not
  succeeded, and it must not be sent if the request was not actually accepted.
- **At-least-once:** a crash after the side effect but before commit may
  redeliver. Handlers use guarded state transitions and idempotency keys so
  duplicates are harmless. Concurrent or repeated ticks must not duplicate
  processing; leases/claims enforce that.
- **Lease/reaper:** a worker that dies leaves a lease; the reaper returns or
  dead-letters the job after expiry. The host may sleep, restart or terminate, so
  interrupted work must be recoverable from durable rows.
- **Bounded batches:** each tick processes a bounded amount of work so the
  endpoint can acknowledge promptly and stay within free-tier limits.
- **Request-triggered reconciliation:** a user request or post-commit dispatch
  may opportunistically run due jobs for low latency, alongside scheduled
  recovery. It is not required for correctness.
- **Manual:** the background-processes dashboard in the admin console shows jobs
  and dead letters; an administrator can trigger or retry manually, and the
  action is audited. Six attempts or 24 hours leads to evidence-backed manual
  review, with no extra powers beyond that review.

Background job inventory: `FIREBASE_DELETE_IDENTITY`, `PAYMENT_RECONCILE`
(including stale undispatched `INITIATED` attempts), `REFUND_PROCESS`,
`NOTIFICATION_FANOUT` (re-resolve recipients and insert notification rows
idempotently) and `NOTIFICATION_PURGE` (bounded deletion using the current
retention setting).
Synchronous work stays synchronous: cart mutation, checkout T1/T2, ordinary
order transitions, inventory adjustment, account/store closure transactions and
admin actions.

Job types and per-type steps are in [`flows.md`](flows.md) §12. Code organisation: one Jobs module with internal dispatcher, handler-registry and query services, with handler implementations owned by their domain modules (owner-approved 2026-12-09, U-20); there is no separate worker or background deployment.

### 8.1 In-app notifications

In-app notifications for customers, merchants and administrators are in scope
(owner, 2026-12-08); email, SMS and push remain out of scope. The `Notifications`
module writes persistent rows with unread/read state, history and deep links,
addressed to server-derived recipients only. Small fan-out is written in the same
transaction as the business change; larger fan-out writes a durable
`NOTIFICATION_FANOUT` job that re-resolves recipients and inserts idempotently.
Delivery is the row becoming visible through the read API; there is no push.
`link_path` is server-generated and validated against an allowlist (never a
client-supplied URL), and the notification endpoints are rate-limited per
principal.
Notifications are UI/operational state with an admin-configurable retention
(default 30 days, bounds 1–365, persisted in `system_settings`), not business
records, and audit remains the durable record of privileged actions. The design
is in [ADR-018](decisions/ADR-018-in-app-notifications.md).

---

## 9. Deployment view

No deployment diagram is provided in this baseline; the table below is the
source of truth for deployment shape.

| Piece | Target | Notes |
|---|---|---|
| Web | Next.js App Router on **Vercel Hobby** | Static/edge delivery; serverless functions cold-start. |
| API | NestJS in **Docker** on **Render Free** (approved initial backend host) **[CONFIRMED]** | Spins down after 15 minutes idle with roughly a 1 minute wake; 750 instance hours/month, 0.1 CPU/512MB, ephemeral filesystem, no one-off jobs or shell. No always-on worker. |
| Database | **Neon Free** PostgreSQL | Autosuspend when idle; pooled connections from the API. Jobs are normal rows. No backups, offsite storage or disaster recovery are implemented (U-14); Neon's 6 h PITR and one manual snapshot are residual provider capabilities, not relied upon or guaranteed. |
| Identity | **Firebase Authentication**, Spark plan, **one project** | Administrators have separate Firebase user records in the same project; app authorization comes from PostgreSQL. Tokens are verified against the single project. |
| Scheduler | **cron-job.org** | Sends an authenticated HTTPS POST with a secret custom header to the protected dispatch endpoint; the trigger is not the processor. |
| Payments | In-process mock adapter | No external payment dependency; no card data. |
| Images | External free-stock hosts | Linked, never uploaded or stored. |

**Operational consequence of free tiers.** Render Free spins down after 15
minutes idle (roughly a 1 minute wake) and provides 0.1 CPU/512MB with an
ephemeral filesystem; Neon autosuspends when idle. Cold starts and database
autosuspend add latency to the first request after idle. The checkout path must
tolerate a slow start without turning an uncertain payment into a failure; the
Jobs service must tolerate a missed wake-up and catch up from due rows. Exact
limits are provider behaviour and change: see
<https://render.com/docs/free>, <https://neon.com/docs/introduction/plans>,
<https://firebase.google.com/docs/auth/limits>, and the full source list in
[`README.md`](README.md#external-evidence).

Render Free as the initial backend host is owner-approved **[CONFIRMED]**; the
zero-spend constraint is **[CONFIRMED]**. Other deployment details remain
**[PROPOSED]**.

**Backups and disaster recovery.** No backups, offsite storage, retention
policies or disaster recovery are implemented (U-14, 2026-12-08). This is a
zero-spend personal portfolio project with no production data, so data loss is
an accepted risk. Neon's 6 h PITR and one manual snapshot are residual provider
capabilities, not relied upon or guaranteed. No RPO or RTO is claimed;
production backup strategies are informational only and not part of this
architecture.

**Versioning.** The public API contract is versioned in the URL (`/api/v1`), and
each application component (backend, frontend) carries its own Semantic
Versioning number independently; there is no project-wide version counter. See
[ADR-017](decisions/ADR-017-versioning-and-releases.md).

**Toolchain.** Node 24.22.2, npm 12.2.3 and pnpm 11.5.2. The repository uses a
pnpm frozen lockfile with `ignoreScripts: true`. Dependency/supply-chain policy
is an approved starting direction (full policy in ADR-016): minimise
dependencies, deterministic installs from a lockfile, a seven-day minimum
release age with documented security-fix exceptions, no unapproved lifecycle
scripts, verified package identity/source/maintainers/provenance,
vulnerability/signature checks where supported, isolated installs without
secrets, and no unreviewed `npx ...@latest` or remote shell installers.

---

## 10. Explicit non-goals

The architecture deliberately excludes:

- Microservices or independently deployed business services.
- A message broker or external queue (Kafka, RabbitMQ, SQS, Redis queue).
- Kubernetes or any extra orchestration layer.
- Firestore or any second application database / dual-write.
- Real payment processing or any real card data.
- Product image uploads or an image-storage platform.
- A merchant approval queue.
- Enterprise moderation, trust-and-safety, or a full admin platform.
- Fuzzy/typo-tolerant search (basic text match only; deferred to v2).
- An always-on worker process, or a separate background-job module or worker
  deployment (Jobs runs inside the API process).
- Email, SMS or push notifications and any third-party notification-delivery
  provider. In-app notifications are now in scope (ADR-018); the email/push
  channel remains excluded, and Firebase Authentication's essential sign-in and
  verification mail is the only outbound email.
- Backups, offsite backup storage and disaster recovery (excluded by the U-14
  owner decision; data loss is accepted for this portfolio project).
- Mobile clients, transactional email, product reviews and other deferred v2
  features.

These exclusions follow the accepted project requirements; adding any of them
would be a scope decision, not an implementation detail.
