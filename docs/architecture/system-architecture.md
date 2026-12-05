# System Architecture

**Status:** proposed for owner review. This document describes the **target**
architecture. It is not a description of the current Phase 1 implementation,
which still uses Clerk (see README discrepancy D1).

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
| P2 | **PostgreSQL is authoritative for application authorization** | The Firebase token proves *who* the caller is. Local identity, account-context, capability and ownership rows decide *what* they may do. | **[PROPOSED]** |
| P3 | **Firebase only for authentication** | Firebase supplies credentials, sign-in, token issuance and provider-side user operations. It is not an application database, and roles are never derived from token claims or mutable email. | **[CONFIRMED]** (IdP choice); **[PROPOSED]** (claim handling) |
| P4 | **No Firestore, no dual-write** | PostgreSQL is the sole application database. Nothing is mirrored to another database. | **[CONFIRMED]** |
| P5 | **Zero spend** | Deployment and operation must fit free tiers: Vercel Hobby, Render Free **[PROPOSED, U-08]**, Neon Free, Firebase Spark. | **[CONFIRMED]** (constraint); **[PROPOSED]** (provider selection) |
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
| **Administrator** | Privileged operator in the separate admin Firebase project. No public signup, no ordinary-user escalation. | Admin console |

**External systems**

| System | Role | Trust |
|---|---|---|
| Browser (Next.js app) | Renders storefront, merchant workspace and admin console; holds Firebase client SDKs and the generated OpenAPI client. | Untrusted input; never an authorization boundary. |
| NestJS API | Sole server-side authority for business rules and access. | Trusted application boundary. |
| Neon PostgreSQL | Sole application database and durable job store. | Authoritative for application state. |
| Firebase Authentication (ordinary project) | Credentials for customers/merchants. | Trusted for authentication evidence only. |
| Firebase Authentication (admin project) | Credentials for administrators, isolated from ordinary identities. | Trusted for authentication evidence only; separate project. |
| Mock payment adapter | Deterministic in-process simulation of success, known failure, success-with-lost-response and unavailability. | Simulated; never handles card data. |
| Neon Function (invoked by a schedule trigger) | Periodic HMAC-authenticated heartbeat to the job dispatcher. | Untrusted network input; authenticated by HMAC. |
| External image hosts | Serve product image bytes from admin-curated URLs. | Untrusted content; app stores validated URLs only. |

The ordinary/admin Firebase split is **[PROPOSED]** (README §Proposed
architecture); the use of Firebase as the IdP is **[CONFIRMED]**.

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
| Admin console | Privileged management UI. | Share credentials or sessions with ordinary surfaces. |
| Firebase client SDKs | Sign-in, token refresh, sign-out for the appropriate project. | Hold authorization decisions or provider admin secrets. |
| Generated OpenAPI client | Typed access to `/api/v1`. | Contain hand-written business rules that diverge from the contract. |

### 4.2 API modules and boundaries

One NestJS modular monolith. Each module owns the listed concerns and **must
not** reach into another module's tables; it calls that module's service or
enqueues a job.

| Module | Owns | Must not own |
|---|---|---|
| **Authn + local authorization guards** | Firebase ID-token verification against the matching project; identity lookup by `firebase_uid`; tombstone/lifecycle/suspension checks; account-context and capability checks; request principal. | Business use cases, role grants, Firebase user administration, account creation itself. |
| **Identity and account contexts** | Identity records; Customer and Merchant Account contexts; context creation/closure; root lifecycle and HMAC tombstones; AdminAccount records. | Orders, payments, catalogue, store operations. |
| **Merchants and stores** | Merchant profile; Store profile; Store lifecycle (`ACTIVE`/`PAUSED`/`CLOSED`); store ownership. | Products, inventory, order money, customer identity. |
| **Catalogue and gallery** | Categories; products; product-image references; admin-curated GalleryAsset metadata and URL validation; publish/archive. | Inventory counts, image bytes, store ownership. |
| **Inventory** | Stock levels; the conditional decrement and restock primitives. | Cart reservations (adding to cart never reserves stock), pricing, order state. |
| **Cart** | Customer cart and items; quantity changes; server-side price/availability projection. | Stock holding, order creation, payment. |
| **Checkout** | Orchestration of price/availability revalidation, total derivation, T1/T2 boundaries, idempotency, stock hold, job enqueue. | Gateway implementation, order fulfilment, refund processing. |
| **Payments and mock adapter** | PaymentAttempt and PaymentEvent ledger; charge/inquire/refund simulation; reconciliation decisions. | Order business state directly — it requests guarded order transitions through Orders. |
| **Orders and fulfilment** | Orders, order items, per-store fulfilments, order state machine, merchant-scoped views, ship/deliver transitions. | Payment authorization, stock arithmetic (uses Inventory), customer profile. |
| **Administration** | Admin principal/context; privileged user, merchant, category, gallery, product take-down and order operations; privileged audit. | Ordinary user flows, shared credentials, public signup. |
| **Jobs** | Durable job rows, dispatch endpoint, claim/lease/reap/retry/dead-letter mechanics, handler registry. | Business decisions; handlers call the owning module idempotently. |
| **Audit** | Append-only audit and lifecycle events with actor, action, resource and non-PII detail. | Mutable business state, secrets, raw provider subjects, PII. |
| **OpenAPI assembler** | The single `/api/v1` contract document and generated-client drift gate. | Runtime business logic or a second handwritten schema. |

Cross-cutting platform pieces (global validation pipe, sanitized exception
filter, Pino logging, health endpoints) wrap every request but are not business
owners.

The ERD in [`diagrams/erd.mmd`](diagrams/erd.mmd) is the reference for module
data relationships; entity detail lives in [`domain-model.md`](domain-model.md).

---

## 5. Trust boundaries

| Boundary | Untrusted side | Trusted side | Rule |
|---|---|---|---|
| Browser ⇄ API | Everything from the browser: paths, IDs, prices, quantities, role hints. | NestJS after validation and authorization. | Validate shape, then authorize from server state. Frontend guards are never a security boundary. |
| Firebase token ⇄ API | A bearer token that may be expired, copied, stale or from the wrong project. | Guard after signature/issuer/audience verification. | The token is **evidence of authentication only**. It never carries app authorization. A token from the ordinary project cannot call admin routes, and vice versa. |
| API ⇄ PostgreSQL | Network/driver failures. | Local rows written by the application. | PostgreSQL is authoritative for identity lifecycle, contexts, capabilities and ownership. Deny when local state says deleted/tombstoned/suspended, even if the token is still valid. |
| Admin project ⇄ ordinary project | An ordinary identity attempting admin access. | Separate Firebase projects and separate AdminAccount records. | No shared credentials, no email-allowlist escalation, no cross-project acceptance. |
| Scheduler ⇄ dispatcher | Anyone on the network who can reach the endpoint. | API after HMAC verification. | `/internal/jobs/*` is non-public and HMAC-authenticated; it accepts no job payload from the caller, only a tick. |
| Checkout ⇄ mock gateway | Simulated responses. | Checkout/Payments modules. | The mock is deterministic and simulated. It never collects, stores or logs card data and never presents simulation as real processing. |
| Product images | Arbitrary external URL content. | GalleryAsset validation. | Only admin-curated, validated external URLs are stored. The app stores URLs, not bytes. |

---

## 6. Data ownership

| Data | Owner | Notes |
|---|---|---|
| Identities, Firebase UID mapping, tombstones | PostgreSQL (Identity context) | `firebase_uid` is the only external identity key. Email is mutable profile data, never an identity key. |
| Customer and Merchant Account contexts, addresses | PostgreSQL | One active context of each type per identity at most; closed contexts retained. |
| Stores, products, gallery metadata, inventory | PostgreSQL | Merchant-scoped queries are constrained by `merchant_account_id`; customer queries by `customer_account_id`. |
| Carts and cart items | PostgreSQL | Authenticated customers only. |
| Orders, order items, fulfilments, snapshots | PostgreSQL | Retained business records; `ON DELETE RESTRICT`; never cascade-deleted. |
| Payment attempts, events, refunds, idempotency keys | PostgreSQL | The ledger is the source of truth for payment outcomes. |
| Jobs | PostgreSQL | Durable, transactional, at-least-once execution. |
| Audit/lifecycle events | PostgreSQL | Append-only, non-PII. |
| Credentials, password hashes, provider sessions, refresh tokens | Firebase Authentication | Provider-owned. The app never stores passwords. |
| Product image bytes | External image hosts | The app stores only validated URLs. |

There is no second application database. Firebase is not used as a data store
for profiles, orders or jobs.

---

## 7. Key request flow

Every authenticated request follows the same shape:

```text
Browser
  │  HTTPS + Authorization: Bearer <Firebase ID token>
  ▼
NestJS guard
  1. verify ID token (ordinary or admin project, matching the route family)
  2. load local Identity by firebase_uid
  3. deny if Identity is DELETED, tombstoned, suspended, or missing
  4. load the required account context (customer / merchant / admin)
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
expire. After an account closure or deletion, local rows (context `CLOSED`,
identity `DELETED`, tombstone digest) are checked on every request. Local
authorization therefore denies access immediately, independently of whether
Firebase has revoked the provider user or refresh tokens yet. No request may
cache a positive authorization decision past the local state change without a
fail-closed invalidation.

**Error mapping.** Validation failures are 400; unauthenticated is 401;
authenticated-but-forbidden is 403; foreign resources are non-disclosing 404;
state/stock/idempotency conflicts are 409; confirmed payment decline is 402;
uncertain payment is 202; unavailable dependency is 503. Exact codes are
**[PROPOSED]** unless a requirement fixes them.

---

## 8. Background work flow

There is no always-on worker, in-memory queue, message broker or paid queue
**[PROPOSED]**. Background work is durable PostgreSQL rows in the same
transaction as the business change (transactional outbox):

```text
Business transaction
  └─ writes business rows + audit + jobs row(s)          (atomic)

Trigger (either)
  ├─ request-triggered dispatch after commit             (low latency)
  └─ Neon schedule trigger → Neon Function → HMAC tick → dispatcher (safety net)

Dispatcher
  ├─ reap expired leases
  ├─ claim due jobs: FOR UPDATE SKIP LOCKED, set lease
  ├─ run handler idempotently
  │    ├─ success → SUCCEEDED
  │    ├─ retryable → reschedule with capped backoff + jitter
  │    └─ exhausted → DEAD_LETTER (admin retry/manual)
  └─ return processed count
```

- **At-least-once:** a crash after the side effect but before commit may redeliver.
  Handlers use guarded state transitions and idempotency keys so duplicates are
  harmless.
- **Lease/reaper:** a worker that dies leaves a lease; the reaper returns or
  dead-letters the job after expiry.
- **Heartbeat:** the Neon Function invoked by the schedule trigger carries no
  payload and is only a tick; its request is HMAC-authenticated and non-public.
- **Request-triggered reconciliation:** a user request or post-commit dispatch may
  opportunistically run due jobs for low latency. It is not required for
  correctness.
- **Manual:** administrators can inspect and retry dead-lettered jobs; the action
  is audited.

Job types and per-type steps are in [`flows.md`](flows.md) §12.

---

## 9. Deployment view

No deployment diagram is provided in this baseline; the table below is the
source of truth for deployment shape.

| Piece | Target | Notes |
|---|---|---|
| Web | Next.js App Router on **Vercel Hobby** | Static/edge delivery; serverless functions cold-start. |
| API | NestJS in **Docker** on **Render Free** **[PROPOSED, U-08]** | Scales to zero / spins down when idle; cold start on the next request. No always-on worker. Host selection is unresolved (`master-document.md` says not to assume Render). |
| Database | **Neon Free** PostgreSQL | Autosuspend when idle; pooled connections from the API. Jobs are normal rows. |
| Identity | **Firebase Authentication**, Spark plan, **two projects** (ordinary/admin) | Admin project is separate; tokens are verified per project. |
| Scheduler | **Neon Function schedule trigger** | Invokes a Neon Function that sends an HMAC-authenticated heartbeat to the dispatcher endpoint; fires at scale-to-zero. |
| Payments | In-process mock adapter | No external payment dependency; no card data. |
| Images | External free-stock hosts | Linked, never uploaded or stored. |

**Operational consequence of free tiers.** Cold starts and database
autosuspend add latency to the first request after idle. The checkout path
must tolerate a slow start without turning an uncertain payment into a
failure; the job dispatcher must tolerate a missed tick and catch up from due
rows. Exact limits are provider behaviour and change: see
<https://render.com/docs/free>, <https://neon.com/docs/introduction/plans>,
<https://firebase.google.com/docs/auth/limits>, and the full source list in
[`README.md`](README.md#external-evidence).

The deployment selection is **[PROPOSED]**; the zero-spend constraint is
**[CONFIRMED]**.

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
- An always-on worker process.
- Mobile clients, transactional email, product reviews and other deferred v2
  features.

These exclusions follow the accepted project requirements; adding any of them
would be a scope decision, not an implementation detail.
