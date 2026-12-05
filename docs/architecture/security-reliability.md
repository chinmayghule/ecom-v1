# Security, Integrity and Reliability

**Status:** proposed for owner review. This document is part of the [architecture baseline](README.md) and is not approved. It describes the **target** architecture; the current implementation is Phase 1 evidence, not proof of the target.

**Date:** 2026-12-05
**Labels:** **[CONFIRMED]** owner decision or accepted requirement; **[PROPOSED]** technical recommendation awaiting owner approval; **[UNRESOLVED]** genuine owner decision or missing input.

**Scope:** authentication, authorization, administrator isolation, account-lifecycle security, payment integrity, data integrity/concurrency, threats, audit, failure recovery, secrets and residual risk. No application code, schema, migration, dependency or deployment change is made here.

The current Phase 1 implementation uses Clerk, not Firebase ([README](README.md) discrepancy D1; `docs/identity/account-deletion.md`, `docs/architecture/phase-01-journeys.md`). Its guard, tombstone, self-only deletion and append-only audit patterns are cited below as **evidence**; Clerk-specific mechanisms are not the target.

---

## 1. Security objectives and trust boundaries

### 1.1 Objectives

1. **Correct authorization.** A principal can act only on its own customer, merchant/store or administrator resources. **[CONFIRMED]** (`OPS-01`, `MERC-08`, `ADMN-06`).
2. **Fail closed.** If identity, local state or a security dependency cannot be verified, deny rather than allow. **[PROPOSED]**
3. **No double charge and no oversell.** Money and stock transitions are idempotent, ledger-backed and guarded by conditional database updates. **[CONFIRMED]** (`CHCK-02`, `CHCK-04`, `CHCK-05`, `CHCK-06`).
4. **Honest uncertainty.** An unknown payment outcome is never reported as a failure or a success. **[CONFIRMED]** (`CHCK-04`).
5. **Immediate local revocation.** Closure denies access locally even while an issued token remains valid. **[CONFIRMED]** (README confirmed direction; `docs/identity/account-deletion.md`).
6. **Privilege separation.** Administrator access is isolated from customer and merchant identities. **[CONFIRMED]** (README confirmed direction).
7. **Auditability and data minimisation.** Privileged and lifecycle actions are recorded append-only with non-PII detail. **[PROPOSED]** with **[CONFIRMED]** retention invariants (README key invariants).
8. **No real payment data.** The mock gateway never collects, stores or logs card data. **[CONFIRMED]** (`OPS-09`, `CHCK-03`).

### 1.2 Trust boundaries

| Boundary | Trust level | What crosses it | Rule |
|---|---|---|---|
| Browser / Next.js client | **Untrusted** | Tokens, JSON bodies, query/path parameters, idempotency keys, image URLs rendered into the page | Never a security boundary. Every value is validated server-side. **[CONFIRMED]** `OPS-01` |
| Firebase ID token | **Evidence, not authority** | Signed claims (`sub`, `aud`, `iss`, `exp`, `email`, `email_verified`) | Verified cryptographically, then checked against **local** state. A valid token alone grants nothing. **[PROPOSED]** |
| PostgreSQL | **Authoritative local state** | Identity, account contexts, ownership, lifecycle, stock, orders, payment ledger, jobs, audit | Authorization decisions read from here. **[PROPOSED]** |
| Admin Firebase project | **Separate privileged boundary** | Admin ID tokens | Verified against the admin project only; never accepted on ordinary routes. **[PROPOSED]** |
| Scheduler endpoint | **Non-public machine boundary** | HMAC-authenticated heartbeat | Not in the public OpenAPI document; HMAC is mandatory. **[PROPOSED]** |
| Mock payment gateway | **Simulated** | Deterministic outcomes | Labelled simulation; no card data; not a real processor. **[CONFIRMED]** |
| External image hosts | **Untrusted content** | Images referenced by admin-curated gallery URLs | Rendered as passive images under a host allowlist and CSP; never executed or proxied blindly. **[PROPOSED]** |
| Firebase Admin SDK / provider | **External dependency** | Token verification keys, user deletion, revocation | Verified results trusted; provider outage fails closed. **[PROPOSED]** |
| Neon PostgreSQL provider | **External dependency** | Database availability | No partial writes; outage yields 503. **[PROPOSED]** |

The browser is the only party that supplies attacker-controlled input. Tokens are attacker-controllable strings; even a correctly signed token is only evidence of who signed in, not of current entitlement.

---

## 2. Authentication

### 2.1 Firebase ID token verification

**[PROPOSED]** Every protected request carries `Authorization: Bearer <Firebase ID token>`. The API verifies it with the Firebase Admin SDK before any handler logic:

- **Signature** against Firebase's public keys (the SDK caches and refreshes them).
- **Issuer** `https://securetoken.google.com/<project-id>` matches the expected project.
- **Audience** equals the expected project ID.
- **Expiry** (`exp`) is in the future and **issued-at** (`iat`/`auth_time`) is not in the future.
- **Subject** (`sub`/`uid`) is present and non-empty.

The Admin SDK's `verifyIdToken` performs these checks; do not hand-decode the token. See [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens). **[CONFIRMED]** provider choice; verification details **[PROPOSED]**.

### 2.2 Two Firebase projects

**[PROPOSED]** Two projects: an **ordinary** project for customer/merchant identities and a **admin** project for administrators. Each route declares which project it accepts. Because Firebase sets `aud`/`iss` to the project ID, an ordinary token presented to an admin route fails audience/issuer verification, and vice versa. Never try one project and then the other on the same route; that is the admin-token-confusion path in §5.

### 2.3 Ordinary vs administrator routes

| Route class | Project verified | Additional local check |
|---|---|---|
| Public storefront/catalogue | None (unauthenticated) | Public data only |
| Customer/merchant API | Ordinary | Local identity + account context + ownership |
| Admin API | Admin | `admin_accounts` row active, capability, MFA posture |
| Internal job dispatcher | Neither (HMAC) | HMAC over request, timestamp window |

### 2.4 Email verification

**[PROPOSED]** Provisioning and all privileged actions require `email_verified === true`. Unverified identities may sign in but cannot create account contexts or perform purchases until verified. Email is a mutable profile attribute, never an identity key (README invariant). Firebase's token exposes `email_verified`; see [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens).

### 2.5 Session model and CSRF

**[PROPOSED]** Default is **no server cookie session**: the client sends a short-lived ID token in the `Authorization` header and refreshes it with the Firebase client SDK. Consequences:

- Classic CSRF does not apply to header-borne bearer tokens because a browser does not attach them automatically to cross-site requests.
- If a cookie-based refresh/session is ever introduced, it must use `SameSite=Lax`/`Strict`, `Secure`, `HttpOnly`, and a CSRF token or double-submit check. That is conditional, not part of this baseline.
- Token storage in the browser is an XSS trade-off: `localStorage` survives reloads but is readable by injected script; in-memory storage reduces exposure but loses it on reload. **[UNRESOLVED]** exact client storage is a frontend implementation choice; the mitigation is strict CSP, escaping and short token lifetime.
- CORS uses an explicit origin allowlist; no wildcard with credentials.

### 2.6 Token lifetime and revocation

Firebase ID tokens are short-lived (about one hour) and refreshed by the client SDK; refresh tokens persist until revoked or expired. See [Manage sessions](https://firebase.google.com/docs/auth/admin/manage-sessions) and [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens).

**[PROPOSED] `checkRevoked` trade-off.** `verifyIdToken(token, true)` additionally checks whether the token/session was revoked, at the cost of a network round-trip to Firebase on **every** request. That adds latency, couples every request to provider availability and consumes provider quota. Recommendation:

- Do **not** enable `checkRevoked` on every request.
- Rely on the **local deny** (tombstone, closed/disabled account state) as authoritative, plus the ~1h token lifetime.
- On closure, revoke refresh tokens and delete the Firebase user via the Admin SDK so the client cannot mint new ID tokens.
- Enable `checkRevoked` only on high-risk admin/sensitive actions if the owner accepts the cost. **[UNRESOLVED]** owner may choose per-route.

The local deny is what makes a still-valid copied token useless (§6).

### 2.7 Provider outage during authentication

**[PROPOSED]** If Firebase cannot be reached to verify a token (after bounded retry/backoff), return a sanitized `503` (service unavailable) rather than `401` for a token that could not be checked, and never allow the request. If the token is present but invalid/expired, return `401`. Do not disclose which check failed. Public catalogue routes remain available without Firebase.

---

## 3. Authorization

### 3.1 Deny by default

**[PROPOSED]** A global authentication guard protects every route except explicitly marked public ones (`@Public()` on health, catalogue, docs where intended). A global authorization guard then enforces required account context/capability. Adding a route without metadata must fail closed, not be public by accident. Current Phase 1 evidence: deny-by-default guard with explicit public markers (`docs/architecture/phase-01-journeys.md`; `.planning/codebase/CONCERNS.md` "well-handled").

### 3.2 Server-derived context

**[PROPOSED]** The request context is derived only from the verified token and local database:

```
verified uid -> local identity (firebase_uid) -> active customer account? / active merchant account?
             -> admin_accounts (admin project only)
```

DTOs never accept `role`, `ownerId`, `userId`, `merchantAccountId` or `storeId` as an ownership claim. The current implementation rejects client-supplied identity fields (`AccountDeletionRequestDto` `@IsEmpty userId` plus whitelist/forbidNonWhitelisted; `docs/architecture/phase-01-journeys.md`).

### 3.3 Customer / merchant / admin boundaries

- Customer routes require an `ACTIVE` Customer Account and scope every query by `customer_account_id`.
- Merchant routes require an `ACTIVE` Merchant Account and scope by `merchant_account_id`, then by owned `store_id` for store resources. A `CLOSED` Store keeps restricted order-completion/refund access through its still-active Merchant Account.
- Admin routes require an active `admin_accounts` record in the admin project; they are not granted by customer/merchant capability.
- A root identity may hold both customer and merchant contexts; the selected context is explicit in the request (e.g. route namespace), not inferred from a client claim.

### 3.4 Resource ownership predicates

**[PROPOSED]** Ownership is part of the SQL `WHERE` clause, not a post-fetch `if`:

```
WHERE order.id = :id AND order.customer_account_id = :currentCustomer
WHERE product.id = :id AND product.store_id IN (SELECT id FROM store WHERE merchant_account_id = :currentMerchant)
```

A foreign resource returns the same non-disclosing **404** as a missing one (README invariant; `MERC-08`). Never 403 for a resource that exists but is foreign, because that discloses existence. (403 is reserved for an authenticated principal lacking a capability on a known route.)

### 3.5 Multi-store scoping

A Merchant Account owns many Stores. Every merchant query is scoped by `merchant_account_id`; a merchant acting on a specific store is additionally checked against that store's `merchant_account_id`. An order spanning several stores yields per-store `order_store_fulfilment` rows; a merchant sees only its own items and fulfilment, never another store's rows or the whole order's other items.

### 3.6 Admin isolation

Admin authorization comes only from `admin_accounts` in the admin project. An ordinary user can never gain admin by editing a profile, email, Firebase custom claim or client field. The current email-allowlist bootstrap (`AUTH-05`, `ADMIN_EMAILS`) is superseded as a target ([README](README.md) D3); it is current evidence only.

### 3.7 Stale token after closure

**[CONFIRMED]** Closure and Firebase deletion cannot be atomic, so every authenticated request must re-read local lifecycle state. A token issued before closure is still cryptographically valid, but the local identity is `DELETED`/tombstoned (or the current Phase 1 `ANONYMIZED` equivalent), so the guard denies with `401`. Do not cache "authorized" decisions across requests or trust token claims for account status.

### 3.8 Tombstone check before provisioning

**[PROPOSED]** Guard order is fixed:

1. Verify token (project, signature, claims).
2. Compute the keyed digest of the Firebase UID with `TOMBSTONE_SECRET` (HMAC-SHA256).
3. Look up `identity_tombstones.subject_digest`. If present, return `401` and stop.
4. Only then load or provision local identity.

This prevents a copied, still-valid token from re-creating a deleted identity. The current implementation follows this order for Clerk subjects (`docs/identity/account-deletion.md`; `.planning/codebase/ARCHITECTURE.md`).

### 3.9 Target invariants recorded from the baseline review

These are **[PROPOSED]** target rules, not current Phase 1 behaviour. Phase 1 differences are deviations for the later conformity audit.

- **Atomic tombstone check and provisioning.** The digest check and identity insert happen in one transaction guarded by `NOT EXISTS` on the digest, or under a digest-scoped advisory lock. No check-then-insert window (§3.8, §5.2).
- **Restricted closure capabilities.** A `CLOSED` account context grants no capabilities and cannot authenticate for new work; outstanding obligations must be resolved before closure. A `CLOSED` Store retains restricted order-completion/refund access through its active Merchant Account. Capabilities are an explicit allow-list, never the full `CUSTOMER`/`MERCHANT` set.
- **Versioned tombstone key.** Tombstones store `key_version`; rotation dual-reads old and new versions and re-hashes atomically (§5.3).
- **Last-admin protection.** The last active administrator cannot be disabled or demoted (§4).
- **Capability grants are audited.** Every admin/capability grant or revocation writes an append-only audit event with actor, target and result (§9).
- **Rate limits.** Auth verification, checkout, refund and the internal dispatcher have per-principal/IP limits, bounded body sizes and timeouts. In-memory limits are per instance on the single free instance (§8 T16).
- **Production API docs disabled.** Swagger/OpenAPI UI is served only in non-production environments; the contract document is still generated in CI.
- **Provider `404`/user-not-found is success.** A missing Firebase user already satisfies the deletion goal (§5.4).
- **No automatic store closure.** Closing a Merchant Account never closes its stores; the merchant must pause/close them first (ADR-007).

---

## 4. Administrator isolation

**[PROPOSED]** (admin project and admin_accounts are in the README proposed architecture; the specifics below are recommendations).

- **Separate Firebase project** with **public sign-up disabled**. Administrators exist only because an operator creates them.
- **Provisioning through the Admin SDK** by an already-authorized operator or an offline runbook. No self-service admin registration, no shared admin login, no "become admin" link.
- **`admin_accounts`** stores the admin Firebase UID, status, role/capability, created-by, created-at, last-login and MFA posture. It has **no link** to customer/merchant `Identity` rows; the same human may hold separate accounts, but they are not the same principal.
- **Last-admin protection:** an admin cannot disable/delete the last active admin, and cannot remove their own last privileged capability. Enforced transactionally under a lock/unique invariant.
- **TOTP MFA for administrators:** **[PROPOSED], unverified and conditional.** MFA is a strong recommendation for a privileged console. Whether TOTP is available on the free Firebase/Identity Platform tier, and how it is enforced at sign-in, must be verified with Firebase/Identity Platform documentation before it is treated as a requirement ([Firebase MFA](https://firebase.google.com/docs/auth/web/multi-factor); [Identity Platform quotas](https://cloud.google.com/identity-platform/quotas)). It is not an approved decision.
- **Recovery:** **[UNRESOLVED]** admin recovery is an owner policy. A proposed safe default is an out-of-band, audited process performed by another operator through the Admin SDK and a short-lived reset link; no security questions and no shared mailbox. Self-service password reset to an admin email is a takeover vector and should not be the only path.
- **Audit:** every admin action records actor admin ID, action, target, result and correlation ID, append-only (§8).
- **No impersonation:** admins do not "log in as" a customer/merchant, do not share accounts, and do not reuse customer credentials. Read-only support views, if any, are explicitly audited. **[PROPOSED]**

---

## 5. Account lifecycle security

### 5.1 Closure gating

**[CONFIRMED]** Customer closure is blocked while outstanding orders exist (README confirmed direction). Merchant closure requires no `ACTIVE` Store and no outstanding seller obligations, and performs no automatic cancellation, fulfilment or refund. Closure is a lifecycle transition, not a cascade delete: orders, order items, fulfilments and payment attempts are retained with `ON DELETE RESTRICT`.

### 5.2 Local-first tombstone

**[CONFIRMED]** The tombstone is written in the same PostgreSQL transaction as final anonymization, before any provider call. It is a permanent keyed HMAC digest of the UID, with no raw UID or email. Local authorization is authoritative; provider revocation is best-effort/durable retry. The current contract (`docs/identity/account-deletion.md`) documents the same design for Clerk.

### 5.3 HMAC secret rotation risk

`TOMBSTONE_SECRET` is immutable key material. Rotating or losing it invalidates every stored digest: a deleted subject with a still-valid token would no longer match and could be re-provisioned. **[PROPOSED]** Rotation requires a key-version migration that re-hashes all existing tombstones atomically; never rotate in place. Key versioning is **not implemented** in the current code (`.planning/codebase/CONCERNS.md`), so this remains a **[UNRESOLVED]** operational gap.

### 5.4 Firebase deletion and retry

**[PROPOSED]** After the local commit, enqueue a durable `FIREBASE_DELETE_IDENTITY` job:

- Success → mark job done.
- **User-not-found → success** (the desired end state already holds).
- Transient/network/5xx/rate-limit → retry with capped exponential backoff and jitter.
- Exhausted attempts → dead-letter for manual reconciliation.
- Revoke refresh tokens where supported so the client cannot mint new ID tokens.

### 5.5 Local deny even if the provider call fails

**[CONFIRMED]** A failed Firebase delete/revoke never restores access and never rolls back the local tombstone. The user is denied locally; the job retries or is reconciled manually. Return a truthful status (closed locally; provider cleanup pending) without leaking provider details (current contract: `204/202/409/401`, `docs/identity/account-deletion.md`).

### 5.6 Re-registration is a new identity

**[CONFIRMED]** `firebase_uid` is the only external identity key; email is mutable profile data. After deletion, a new registration gets a new Firebase UID and a new local identity. It must **not** be reconnected to the old account by email, even if the same email is reused. Existing orders keep the old anonymized stable local buyer reference.

### 5.7 No email-based reconnection

An email match is never used to merge, restore or grant access to an old identity. Email-change flows must verify the new address and must not transfer account contexts.

---

## 6. Payment integrity

### 6.1 Rules

- **Backend totals** are derived from server-side prices, quantities and shipping (flat ₹40, free at ≥ ₹500). Browser-submitted totals are ignored. **[CONFIRMED]** `CHCK-01`.
- **Integer paise** everywhere; no floating point for money. **[CONFIRMED]** (README).
- **Idempotency keys** are client-supplied per checkout intent, scoped to the customer, with a unique constraint. Same key + same payload → original attempt/response. Same key + different payload → `409`. **[CONFIRMED]** `CHCK-05`.
- **Attempt ledger:** `PaymentAttempt` (`INITIATED → PENDING → SUCCEEDED/FAILED/UNKNOWN`, plus `INITIATED → FAILED` only for proven pre-dispatch non-delivery or the guarded unpaid/stale cancellation) plus append-only `PaymentEvent`. `INITIATED → PENDING` is committed with `dispatched_at` **before** the gateway call, and there is no direct `INITIATED → SUCCEEDED`. A partial unique constraint allows at most one live or succeeded attempt per order. The gateway is never trusted to be the only record.
- **UNKNOWN is not FAILED.** A timeout or lost response sets `UNKNOWN` and leaves the order `PENDING_PAYMENT` with stock still held; a reconcile job inquires by idempotency key. **[CONFIRMED]** `CHCK-04`.
- **No double charge:** the unique idempotency record, the per-order live/succeeded attempt constraint and the gateway's own idempotency key ensure one charge per intent; retries return the existing attempt.
- **Conditional stock decrement** in the order transaction: `UPDATE inventory SET quantity_on_hand = quantity_on_hand - :n WHERE product_id = :p AND quantity_on_hand >= :n`; zero rows affected aborts the order. **[CONFIRMED]** `CHCK-02`.
- **Restock only on proven failure**, never on `UNKNOWN`, and only in the same transaction as the guarded hold-release transition. A later order cancellation does not restock an attempt that is already `FAILED`.
- **Refund idempotency:** a refund is a ledgered, keyed operation with a guarded terminal transition; a retry returns the original refund, and `UNKNOWN` refund outcomes reconcile rather than duplicate. A partial unique constraint allows at most one live or succeeded refund per order in Stage 1, and the Stage 1 refund is full-order (`amount_paise = order total = succeeded attempt amount`, `amount_paise > 0`). `FAILED` is terminal for that row; a retry is a new row with a new key.
- **Stale `INITIATED`:** a reconciler never charges without `dispatched_at`; after a grace period it cancels atomically (fail, restock, cancel order) with bounded retries and escalation.
- **Refund after shipment:** a refund that succeeds while a fulfilment has shipped is not restocked; the order keeps its derived status, `refund_review_required` is set and an administrator resolves it. Pending/unknown refunds block shipment.
- **Mock only, no card data:** the mock adapter never accepts/stores/logs PAN, CVV, expiry or cardholder data; UI and receipts clearly say **simulated payment**. **[CONFIRMED]** `OPS-09`.
- **[PROPOSED]** Mock scenario selection is a test/demo control (env or explicitly labelled simulator UI), not a customer-supplied "force success" flag that could be mistaken for real behaviour.

### 6.2 Two transaction boundaries

**[PROPOSED]** (README proposed):

- **T1** (database transaction): create order `PENDING_PAYMENT`, order items with price snapshots, attempt `INITIATED`, idempotency row, conditional stock hold, resolve/reconcile job enqueue. Commit.
- **Gateway call** outside any database transaction.
- **T2** (guarded transaction): apply the terminal transition (`SUCCEEDED`→`PAID`, or `FAILED`→`PAYMENT_FAILED` + restock) only if the attempt is still in the expected state. A timeout/lost response writes `UNKNOWN` and enqueues reconciliation.

No database connection is held across the network call; no external call happens inside a transaction.

---

## 7. Data integrity and concurrency

### 7.1 Transaction boundaries

Each business invariant is enforced inside one database transaction: order creation + stock hold + idempotency + outbox job (T1), and terminal payment transition + order update + restock/refund + audit + job completion (T2). Lifecycle finalization (anonymize + tombstone + events) is a single transaction. Jobs are written in the same transaction as the business change (transactional outbox). See [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html).

### 7.2 Locking and conditional updates

- Prefer **conditional `UPDATE ... WHERE state = expected`** with an affected-row check for state machines (payment attempt, order, job, refund).
- Use `SELECT ... FOR UPDATE` for read-modify-write sets (inventory lines, admin last-admin check, closure obligation check).
- Acquire locks in a **deterministic order** (e.g. ascending product ID, then order ID) to prevent deadlocks. On a deadlock/serialization failure, retry the whole transaction with a bounded retry.
- Default `READ COMMITTED` is sufficient when every invariant uses row locks or conditional updates; do not rely on snapshot reads for write decisions. See [PostgreSQL SELECT locking](https://www.postgresql.org/docs/current/sql-select.html).

### 7.3 Constraints

- Unique: `identity.firebase_uid`, tombstone `subject_digest`, one cart per customer, checkout idempotency key scoped per customer, `payment_attempts(order_id, idempotency_key)`, `refunds(order_id, idempotency_key)` (not global), job dedupe key where applicable.
- Partial unique: `payment_attempts(order_id) WHERE status IN ('INITIATED','PENDING','UNKNOWN','SUCCEEDED')` (one live/succeeded charge per order); `refunds(order_id) WHERE status IN ('PENDING','UNKNOWN','SUCCEEDED')` (one live/succeeded refund per order in Stage 1).
- Check: `inventory.quantity_on_hand >= 0`, line `quantity > 0`, `price_paise >= 0`, non-negative totals, valid state enums.
- Foreign keys: `ON DELETE RESTRICT` for order history; no cascade that destroys business records.

### 7.4 No oversell, no lost updates

Stock is never negative: the conditional decrement plus the check constraint is the last line of defence. Two concurrent checkouts for the last unit: one decrements, the other gets zero rows and fails cleanly with an out-of-stock response. No read-then-write on stock without a lock or condition.

### 7.5 Jobs

`jobs` rows are created in the business transaction. Workers claim with `FOR UPDATE SKIP LOCKED`, take a **lease** (`lease_expires_at`, `locked_by`, attempt count), and process **at-least-once**. Therefore every handler must be **idempotent** (guarded transition or dedupe key). Expired leases are reaped. After max attempts a job moves to **dead-letter** and is surfaced for manual reconciliation; it is never silently dropped. The scheduler is a safety net; request-triggered reconciliation provides low latency.

---

## 8. Threat table

| # | Threat | Example | Mitigation | Residual risk |
|---|---|---|---|---|
| T1 | Token replay / stale token | Copied bearer token used after closure | Local tombstone + lifecycle check every request; ~1h expiry; refresh-token revocation; no cross-request auth cache | Up to ~1h window if local state is somehow not checked; mitigated by local deny |
| T2 | IDOR | `GET /orders/{otherId}` | Ownership predicate in SQL; non-disclosing 404 | None expected if every query is scoped; test coverage is the control |
| T3 | Privilege escalation | Body sends `role: ADMIN` | DTO whitelist/forbid unknown; server-derived context; no client role/owner | Misconfigured new route could skip guard; deny-by-default default mitigates |
| T4 | Admin token confusion | Ordinary token sent to admin route | Per-route project verification (aud/iss); separate admin project | Shared browser storage of two tokens could confuse UI; server still rejects |
| T5 | Account takeover via email re-registration | Attacker registers the deleted email | New UID is a new identity; no email-based merge; tombstone keyed by UID; email verification | Email address itself can be reused by whoever controls it; old data never reattaches |
| T6 | Oversell / race | Two buyers, last unit | Conditional decrement + check constraint + transaction | None expected; deadlock retries must be correct |
| T7 | Double charge | Client retries checkout | Idempotency unique key + gateway idempotency + attempt ledger | Gateway outage during reconcile; manual reconciliation |
| T8 | Lost response | Gateway charged, response lost | Mark `UNKNOWN`, keep hold, reconcile by inquiry | Delayed resolution; stock held longer |
| T9 | Job duplication | Lease expires while worker still runs | Idempotent handlers + guarded transitions + dedupe | Two workers may do duplicate external calls; gateway idempotency absorbs |
| T10 | Scheduler spoofing | Attacker POSTs to `/internal/jobs/run` | HMAC over method/path/timestamp/body, constant-time compare, timestamp window, nonce/replay cache, non-public route, rate limit | If `JOB_HMAC_SECRET` leaks, attacker can trigger jobs (not create them); rotate |
| T11 | SQL injection | Search `' OR 1=1` | Prisma parameterized queries; raw SQL only with bound parameters; no string interpolation | Third-party raw query mistakes |
| T12 | XSS via product text/images | Merchant text or malicious image URL | React escaping; plain-text fields; URL scheme/host allowlist; CSP `img-src`; no arbitrary merchant URLs | External host could serve malicious content; images render as passive `<img>`, not HTML |
| T13 | CSRF | Cross-site form posts | Bearer header (not auto-attached); CORS allowlist; if cookies added, SameSite + CSRF token | Token in `localStorage` is XSS-exposed, not CSRF-exposed |
| T14 | Secret leakage | Service account in client bundle or logs | Server-only env; never `NEXT_PUBLIC`; log redaction; no secrets in errors/audit | Operator misconfiguration; secret scanning in CI is a control |
| T15 | Enumeration via errors | "email already registered", 403 vs 404 | Uniform auth errors; 404 for foreign resources; generic registration responses | Timing differences; low impact |
| T16 | Denial of service / rate limits | Flood auth or checkout | Body size limits, per-IP/per-user rate limits, bounded DB pool, timeouts, backoff | Free tier is single-instance; in-memory limits are per-instance; no WAF |
| T17 | Provider outage | Firebase down | Fail closed (503/401), bounded retry, local state still authoritative for denial | Users cannot sign in during outage |
| T18 | DB outage | Neon unavailable | Readiness 503; no partial writes; jobs durable after recovery | Full service outage; no SLA |
| T19 | API host sleep / cold start (Render Free is the proposed host, U-08) | Free instance spun down | Durable jobs; scheduler wakes instance; client retries; health checks | First-request latency; delayed reconciliation; no SLA |
| T20 | Audit tampering | App or admin edits audit rows | Append-only trigger, no update/delete API, restricted DB role | A DB superuser/owner can still alter data; no external WORM store |

---

## 9. Auditability

**[PROPOSED]** Record, in an append-only audit table with a database trigger rejecting `UPDATE`/`DELETE`:

- **Privileged actions:** admin login outcome, admin mutations, capability grants/revocations, last-admin changes.
- **Lifecycle:** closure requested/accepted, obligations resolved, anonymization, tombstone written, provider revocation attempted/succeeded/failed, Firebase delete job outcome.
- **Payments:** attempt state transitions, order paid/failed/cancelled, refund requested/succeeded/failed, reconciliation outcomes.
- **Jobs:** dead-letter and manual reconciliation actions.
- **Auth anomalies:** repeated invalid tokens or ownership denials (rate-limited, non-PII).

Each event has: stable actor ID (local, not email), action, target type/ID, result, stable error code, timestamp, and a **correlation/request ID**. Detail is non-PII: no raw token, UID digest, email, card data, provider message or secret. Logs use structured redaction (Pino `redact`) and never log headers, cookies or bodies. The current Phase 1 implementation already has an append-only `lifecycle_events` trigger and sanitized error envelopes (`docs/identity/account-deletion.md`; `.planning/codebase/CONCERNS.md`).

Correlation IDs flow from the HTTP boundary into jobs (stored on the job/outbox row) so a payment or closure can be traced end-to-end.

---

## 10. Reliability and failure recovery

| Failure | Expected behaviour | Manual work |
|---|---|---|
| **DB failure during closure** | Transaction rolls back; no partial anonymization/tombstone; client gets 503; retry is safe | Retry after recovery; inspect audit |
| **Firebase failure during closure** | Local closure/tombstone commits; delete job retries with backoff; user stays denied locally; truthful response | Reconcile dead-letter; verify user deleted |
| **Job failure** | Lease expires; retried; after max attempts dead-letter + alert | Operator inspects and replays/repairs |
| **Scheduler failure** | Request-triggered reconciliation still runs on activity; the safety net resumes when the schedule fires | Check Neon schedule; manual dispatcher call with HMAC |
| **Payment UNKNOWN** | Order stays `PENDING_PAYMENT`, stock held, reconcile job inquires; capped backoff | If inconclusive after cap: operator reconciles against gateway ledger |
| **Refund failure** | Refund stays pending/`UNKNOWN`; retried; order not falsely marked refunded | Manual reconciliation; never double refund |
| **Store closure with open orders** | New sales stop; products retained; restricted completion/refund continues; Merchant Account cannot close until obligations clear | Merchant completes/refunds; then close |
| **Customer closure blocked** | 409/202-style truthful response with actionable reasons; no data destroyed | Customer completes/cancels orders, then retries |
| **Admin access during lifecycle changes** | Admin routes use admin project + local admin state; they do not depend on the customer's Firebase user | Review audit; avoid editing the same rows concurrently |
| **Provider token verification outage** | Fail closed; public catalogue still serves | Wait/retry; no bypass |
| **API host cold start** (Render Free proposed, U-08) | Health check wakes instance; durable jobs run after wake | None; accept latency |

No statement here is a production SLA. Free-tier components can sleep, be rate-limited or be unavailable.

---

## 11. Secrets and configuration

| Secret/config | Where | Notes |
|---|---|---|
| Firebase Admin service account (ordinary project) | Server env only | Full admin power; never in client, logs or repo; rotate via new key + revoke old |
| Firebase Admin service account (admin project) | Server env only | Separate credential; compromise is a full admin compromise |
| `TOMBSTONE_SECRET` | Server env only | Immutable HMAC key; rotation requires re-hash migration (§5.3); strong random value; reject placeholders and production-mode defaults |
| `JOB_HMAC_SECRET` (scheduler) | Server env, shared with the Neon Function/trigger | Rotate with overlap; constant-time compare; not a user secret |
| `DATABASE_URL` | Server env | Pooled connection for the API runtime |
| `DIRECT_URL` | Server env | Unpooled/direct connection for migrations |
| Firebase client config (`apiKey`, `authDomain`, `projectId`, ...) | Client | **Public by design**; the API key is not a secret. Security comes from rules/verification and server authorization, not from hiding it |
| Admin Firebase client config | Admin console client | Public config too; the admin project's signup is disabled and server authorization is local |

Rules: `.env*` files are never read by tooling; only `.env.example` with empty values is committed. Secrets are validated at startup (presence, format, strength); errors name the key, never the value. CI uses disposable placeholders, never real secrets. Log redaction covers tokens, secrets, cookies and PII.

---

## 12. Residual risks and accepted compromises

Accepted for a portfolio project, explicitly **not** production-grade:

- **Single-instance free hosting** (Render Free is proposed, U-08) with cold starts and no HA; in-memory rate limiting is per instance.
- **Free-tier Firebase/Neon quotas**; no paid SLA, no multi-region failover.
- **Mock payments** prove ledger/idempotency design but not real PSP integration or PCI scope.
- **No WAF/bot management**; basic rate limiting only.
- **No external WORM audit store**; a database owner could tamper with audit data.
- **`TOMBSTONE_SECRET` key versioning is not implemented**; rotation is currently unsafe without a migration.
- **TOTP MFA availability** on the free tier is unverified; admin isolation is stronger on paper until it is tested.
- **Browser token storage** (localStorage vs memory) remains a frontend trade-off.
- **External image hosts** are outside our control; CSP/host allowlist reduces but does not eliminate risk.
- **[UNRESOLVED]** admin recovery policy, exact `checkRevoked` usage, and MFA tier are owner decisions.

These compromises are acceptable for a demo/portfolio system only if the README, UI and docs do not claim production security or availability.

---

## 13. References

- [Architecture baseline README](README.md) (confirmed direction, external evidence list)
- [Account deletion and merchant closure](../identity/account-deletion.md) (current evidence; Clerk)
- [Phase 1 journeys](phase-01-journeys.md) (current evidence)
- Firebase: [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens), [Manage users](https://firebase.google.com/docs/auth/admin/manage-users), [Manage sessions](https://firebase.google.com/docs/auth/admin/manage-sessions), [Auth limits](https://firebase.google.com/docs/auth/limits), [MFA](https://firebase.google.com/docs/auth/web/multi-factor)
- Identity Platform: [Multi-tenancy](https://cloud.google.com/identity-platform/docs/multi-tenancy), [Quotas](https://cloud.google.com/identity-platform/quotas), [Pricing](https://cloud.google.com/identity-platform/pricing)
- PostgreSQL: [Transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html), [SELECT locking](https://www.postgresql.org/docs/current/sql-select.html)
- Stripe (idempotency/error patterns): [Idempotent requests](https://docs.stripe.com/api/idempotent_requests), [Error handling](https://docs.stripe.com/error-handling)
- Neon: [Plans](https://neon.com/docs/introduction/plans), [Connection pooling](https://neon.com/docs/connect/connection-pooling), [Functions triggers](https://neon.com/docs/compute/functions/triggers/overview)
- Render: [Free tier](https://render.com/docs/free)
- Transactional outbox: <https://microservices.io/patterns/data/transactional-outbox.html>
