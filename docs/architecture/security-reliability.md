# Security, Integrity and Reliability

**Status:** owner-approved architecture baseline (owner, 2026-12-08). This document is part of the [architecture baseline](README.md); details still labelled [PROPOSED] remain open. It describes the **target** architecture; the current implementation is Phase 1 evidence, not proof of the target.

**Date:** 2026-12-05 (corrected 2026-12-06; owner decisions applied 2026-12-08)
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
| Admin Firebase user records | **Separate privileged identity, same provider** | Admin ID tokens | Verified against the one Firebase project, then authorized only by an active local `AdminAccount` in PostgreSQL; never accepted on ordinary routes. **[CONFIRMED]** boundary; implementation details **[PROPOSED]**. |
| Scheduler endpoint | **Non-public machine boundary** | Authenticated wake-up request from cron-job.org | Not in the public OpenAPI document; a secret custom header is mandatory and never appears in the URL or repository. **[PROPOSED]** |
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

The Admin SDK's `verifyIdToken` performs these checks; do not hand-decode the token. It does **not** check revocation unless `checkRevoked: true` is passed (§2.6). See [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens). **[CONFIRMED]** provider choice; verification details **[PROPOSED]**.

### 2.2 One Firebase project, separate admin records

**[CONFIRMED]** There is **one Firebase project** for ordinary and administrator authentication. Administrators have separate Firebase user records and credentials (separate email identities using passwordless email-link sign-in); they are not ordinary identities. Admin authorization is decided from the local PostgreSQL `AdminAccount` record, never from an email allowlist and never from Firebase custom claims. Custom claims may be a UI convenience only. Firebase Auth is the identity provider; PostgreSQL is the sole application database, with no Firestore and no dual-write.

Because both kinds of principal share one project, `aud`/`iss` cannot distinguish an administrator from an ordinary user. Every admin route must therefore load the local `AdminAccount` by `firebase_uid` and require it to be active; an ordinary token has no such row. An ordinary Identity must never also be an `AdminAccount`. That disjointness is a confirmed invariant, but the current schema (two independent unique `firebase_uid` keys) does not enforce it; the required cross-guards and database control are **[PROPOSED]** (§3.9, [ADR-002](decisions/ADR-002-admin-identity-isolation.md)). Never fall back from an admin check to an ordinary identity check (or the reverse) on the same route; that is the admin-token-confusion path in §8 T4.

### 2.3 Ordinary vs administrator routes

| Route class | Firebase project verified | Additional local check |
|---|---|---|
| Public storefront/catalogue | None (unauthenticated) | Public data only |
| Customer/merchant API | Single project | Local identity + account context + ownership; an admin UID has no ordinary Identity |
| Admin API | Single project | Active `admin_accounts` row, capability; never an ordinary Identity |
| Internal job dispatcher | Neither (secret header) | Secret custom header, timestamp/replay window |

### 2.4 Email verification

**[CONFIRMED owner decision, 2026-12-08]** Email verification is required before protected account usage; public browsing remains available. Provisioning and privileged actions require `email_verified === true`. Unverified identities may sign in and browse publicly but cannot use protected account features until verified. Email is a mutable profile attribute, never an identity key (README invariant). Firebase's token exposes `email_verified`; see [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens). The exact list of protected routes is an implementation detail.

### 2.5 Session model and CSRF

**[PROPOSED]** Default is **no server cookie session**: the client sends a short-lived ID token in the `Authorization` header and refreshes it with the Firebase client SDK. Consequences:

- Classic CSRF does not apply to header-borne bearer tokens because a browser does not attach them automatically to cross-site requests.
- If a cookie-based refresh/session is ever introduced, it must use `SameSite=Lax`/`Strict`, `Secure`, `HttpOnly`, and a CSRF token or double-submit check. That is conditional, not part of this baseline.
- Token storage in the browser is an XSS trade-off: `localStorage` survives reloads but is readable by injected script; in-memory storage reduces exposure but loses it on reload. **[UNRESOLVED]** exact client storage is a frontend implementation choice; the mitigation is strict CSP, escaping and short token lifetime.
- CORS uses an explicit origin allowlist; no wildcard with credentials.

### 2.6 Token lifetime and revocation

Firebase ID tokens are short-lived (about one hour) and refreshed by the client SDK; refresh tokens persist until revoked or expired. See [Manage sessions](https://firebase.google.com/docs/auth/admin/manage-sessions) and [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens).

**Default verification behaviour (accurate).** `verifyIdToken` checks the token signature, expiry, issuer and audience by default. It does **not** check whether the token or session was revoked unless `checkRevoked: true` is passed. Consequently a deleted or suspended Firebase user's already-issued ID token can remain signature-valid until it expires (about one hour). A valid token proves the provider signed it; it does **not** prove the account still exists.

**[PROPOSED] `checkRevoked` trade-off.** `verifyIdToken(token, true)` additionally checks revocation, at the cost of a network round-trip to Firebase on **every** request where it is enabled. That adds latency, couples those requests to provider availability and consumes provider quota. The owner-approved policy (2026-12-08, **U-12 resolved**) is **hybrid**:

- Enable **local account-state checks on every protected request** (pending-deletion record, closed/disabled account state) as the authoritative deny.
- Enable **Firebase revocation checks for admin routes and sensitive operations**, where a privileged action must not rely on a stale token.
- **Fail closed** when a required privileged revocation check is unavailable: deny the privileged request rather than proceeding on local state alone.
- On closure, deny locally first, then revoke refresh tokens and delete the Firebase user via the Admin SDK so the client cannot mint new ID tokens.

The local deny is what makes a still-valid copied token useless for ordinary routes (§5, §8).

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
             -> admin_accounts (local PostgreSQL authority; same Firebase project)
```

DTOs never accept `role`, `ownerId`, `userId`, `merchantAccountId` or `storeId` as an ownership claim. The current implementation rejects client-supplied identity fields (`AccountDeletionRequestDto` `@IsEmpty userId` plus whitelist/forbidNonWhitelisted; `docs/architecture/phase-01-journeys.md`).

### 3.3 Customer / merchant / admin boundaries

- Customer routes require an `ACTIVE` Customer Account and scope every query by `customer_account_id`.
- Merchant routes require an `ACTIVE` Merchant Account and scope by `merchant_account_id`, then by owned `store_id` for store resources. A `CLOSED` Store leaves read-only history access through its still-active Merchant Account: it can view orders but cannot complete them, refund or sell. Closure requires every seller obligation to be resolved first.
- Admin routes require an active `admin_accounts` record in PostgreSQL, resolved by `firebase_uid`; the Firebase token identifies the uid but grants no admin authority by itself. An ordinary Identity is never also an `AdminAccount` (confirmed invariant; enforcement is [PROPOSED], §3.9).
- A root identity may hold both customer and merchant contexts; the selected context is explicit in the request (e.g. route namespace), not inferred from a client claim.

### 3.4 Resource ownership predicates

**[PROPOSED]** Ownership is part of the SQL `WHERE` clause, not a post-fetch `if`:

```
WHERE order.id = :id AND order.customer_account_id = :currentCustomer
WHERE product.id = :id AND product.store_id IN (SELECT id FROM store WHERE merchant_account_id = :currentMerchant)
```

A foreign resource returns the same non-disclosing **404** as a missing one (README invariant; `MERC-08`). Never 403 for a resource that exists but is foreign, because that discloses existence. (403 is reserved for an authenticated principal lacking a capability on a known route.)

### 3.5 Multi-store scoping

A Merchant Account owns many Stores. Every merchant query is scoped by `merchant_account_id`; a merchant acting on a specific store is additionally checked against that store's `merchant_account_id`.

Shopping is per Store: there is one persistent cart per Customer per Store, and each checkout creates one independent Order for that Store with its own payment attempt and order-level fulfilment lifecycle (the order status). There is no combined multi-store checkout and no cross-merchant order splitting. Shipping is calculated per Store order (flat ₹40, free at or above a ₹500 subtotal). A merchant sees only orders for its own Stores; a single order never spans several Stores.

### 3.6 Admin isolation

Admin authorization comes only from an active `admin_accounts` row in PostgreSQL, resolved by the verified `firebase_uid`. There is one Firebase project; administrators are separate Firebase user records with separate credentials, provisioned manually or by a privileged operator. There is no public admin signup. An ordinary user can never gain admin by editing a profile, email, Firebase claim or client field, and an ordinary Identity must never also be an `AdminAccount`. The current schema does not enforce that disjointness; the admin guard rejecting an ordinary UID and provisioning rejecting an admin UID are **[PROPOSED]** controls (§3.9). The current email-allowlist bootstrap (`AUTH-05`, `ADMIN_EMAILS`) is superseded as a target ([README](README.md) D3); it is current evidence only. See [ADR-002](decisions/ADR-002-admin-identity-isolation.md).

**Admin scope (U-06 resolved, 2026-12-08).** Administrator capabilities are limited to a minimum operational list: account/identity visibility and session revocation; merchant/store/obligation visibility; product takedown; category management; image-gallery management; order/payment/job visibility; and audit history. There are no broad arbitrary state overrides (for example free-form order or payment mutation). Any correction outside this list requires a documented, audited process and is not implied by an admin role.

### 3.7 Stale token after closure

**[CONFIRMED]** Closure and Firebase deletion cannot be atomic, so every authenticated request must re-read local lifecycle state. A token issued before closure is still cryptographically valid, but the local identity is deletion-marked (pending-deletion record; or the current Phase 1 `ANONYMIZED` equivalent), so the guard denies with `401`. Do not cache "authorized" decisions across requests or trust token claims for account status.

### 3.8 Provisioning guard and deletion marker

**[CONFIRMED owner decision, 2026-12-08, U-18 resolved]** Automatic identity creation from `GET /me` is **not approved**. Provisioning is explicit and fail-closed:

1. Verify the Firebase ID token (signature, expiry, issuer, audience).
2. Verify through the Firebase Admin SDK that the Firebase user exists; a provider outage fails closed.
3. In one PostgreSQL transaction, check the pending-deletion record (`pending_identity_deletions`; `domain-model.md` §2.3), reject a UID that already exists in `admin_accounts` **[PROPOSED control]**, and insert the local Identity with UID uniqueness/race safety.
4. A deleted local identity whose external deletion is still pending must **not** be re-provisioned.

There is **no permanent keyed HMAC tombstone**. The local pending-deletion record and the provider UID are retained until Firebase deletion is confirmed, then the retained UID is cleared. There is no email-based identity reconnection. This prevents a copied, still-valid token from re-creating a deleted identity and additionally checks that the external user still exists. The current implementation follows a digest-first order for Clerk subjects (`docs/identity/account-deletion.md`; `.planning/codebase/ARCHITECTURE.md`); that is Clerk-era evidence, not the target. See [ADR-001](decisions/ADR-001-firebase-authentication.md) and [ADR-004](decisions/ADR-004-local-first-identity-deletion.md).

### 3.9 Target invariants recorded from the baseline review

These are **[PROPOSED]** target rules, not current Phase 1 behaviour. Phase 1 differences are deviations for the later conformity audit.

- **Race-safe provisioning.** The pending-deletion check and identity insert happen in one transaction guarded by `NOT EXISTS` or a scoped advisory lock, plus the unique `firebase_uid` constraint. No check-then-insert window (§3.8, §5.2). There is no permanent tombstone (U-18 resolved, 2026-12-08).
- **Admin/ordinary UID disjointness.** An ordinary Identity is never an `AdminAccount` **[CONFIRMED]**. The current schema does not enforce it; required **[PROPOSED]** controls are: provisioning rejects a UID present in `admin_accounts`; the admin guard rejects a UID with an ordinary identity; plus a database-level option (a shared UID registry with a type discriminator and unique constraint, an exclusion constraint, or a trigger) and tests.
- **Restricted closure capabilities.** A `CLOSED` account context grants no capabilities and cannot authenticate for new work; outstanding obligations must be resolved before closure. A `CLOSED` Store leaves read-only history access through its active Merchant Account; it cannot complete orders, refund or sell. Capabilities are an explicit allow-list, never the full `CUSTOMER`/`MERCHANT` set.
- **No tombstone key management.** With no permanent HMAC tombstone (U-18 resolved), there are no stored digests to rotate (§5.3).
- **Last-admin protection.** The last active administrator cannot be disabled or demoted (§4).
- **Capability grants are audited.** Every admin/capability grant or revocation writes an append-only audit event with actor, target and result (§9).
- **Rate limits.** Auth verification, checkout, refund and the internal dispatcher have per-principal/IP limits, bounded body sizes and timeouts. In-memory limits are per instance on the single free instance (§8 T16).
- **Production API docs disabled.** Swagger/OpenAPI UI is served only in non-production environments; the contract document is still generated in CI.
- **Provider `404`/user-not-found is success.** A missing Firebase user already satisfies the deletion goal (§5.4).
- **No automatic store closure.** Closing a Merchant Account never closes its stores; the merchant must pause and close them first, and every Store must be `CLOSED` before merchant closure (ADR-007).

### 3.10 Notifications

**[CONFIRMED]** Notifications are **in-app only**, for Customers, Merchants and Administrators. There is no email, SMS, push or third-party notification provider (Firebase authentication emails are the sole exception). Recipients are derived server-side from ownership or authority, never from client-supplied identity. Creation is idempotent with a dedupe key. Notification rows must not leak cross-tenant data and must not contain raw tokens, UIDs or provider payloads. Read state is per recipient. Notifications are **not** an authorization mechanism. Notification read endpoints are rate-limited per principal. Notification retention is operational and admin-configurable (default 30 days, bounds 1–365, persisted in `system_settings`, audited on change), and rows are deleted at context closure. Notifications are not an audit substitute: `audit_events` remains the durable record. See [ADR-018](decisions/ADR-018-in-app-notifications.md) and [notifications](notifications.md).

---

## 4. Administrator isolation

**[CONFIRMED]** for the isolation model ([ADR-002](decisions/ADR-002-admin-identity-isolation.md)); implementation details below are **[PROPOSED]**.

- **One Firebase project**, with administrator accounts as **separate Firebase user records and credentials** from ordinary users. There is no public admin signup; administrators exist only because an operator provisions them.
- **Provisioning through the Admin SDK** by an already-authorized operator or an offline runbook. No self-service admin registration, no shared admin login, no "become admin" link.
- **`admin_accounts`** lives in PostgreSQL and stores the admin Firebase UID, status, role/capability, created-by, created-at and last-login. It is the **authorization authority**; Firebase claims are not. It has **no link** to customer/merchant `Identity` rows; the same human may hold separate accounts, but they are not the same principal. An ordinary Identity must never also be an `AdminAccount`.
- **No email allowlist and no custom-claim authority.** Custom claims may be a UI convenience only; the server always reads the local `AdminAccount`.
- **Last-admin protection:** an admin cannot disable/delete the last active admin, and cannot remove their own last privileged capability. Enforced transactionally under a lock/unique invariant.
- **Passwordless administrator sign-in:** administrators authenticate with email-link sign-in through Firebase. There is no TOTP, MFA, SMS or recovery-code factor. The admin Firebase identity stays separate from the local `AdminAccount`, and the local record remains the authorization authority.
- **Recovery:** a fresh email link sent to the registered admin address. For a single-admin arrangement the mailbox is the authentication boundary; there is no TOTP or recovery code. If the sole administrator loses the mailbox, recovery requires out-of-band operator access (Firebase project owner console plus database) to provision a replacement identity; where another administrator exists, that administrator may provision the replacement instead (audited, through the Admin SDK/runbook). The single-admin bootstrap/recovery runbook is documented in [`operations-cost.md`](operations-cost.md) §10.1. No security questions and no shared mailbox; there is no MFA/TOTP reset path because no such factor exists.
- **Audit:** every admin action records actor admin ID, action, target, result and correlation ID, append-only (§9).
- **No impersonation:** admins do not "log in as" a customer/merchant, do not share accounts, and do not reuse customer credentials. Read-only support views, if any, are explicitly audited. **[PROPOSED]**

---

## 5. Account lifecycle security

### 5.1 Closure gating

**[CONFIRMED]** Customer closure is blocked while outstanding orders exist (README confirmed direction). Store lifecycle is `ACTIVE → PAUSED → CLOSED` only, with `PAUSED → ACTIVE` allowed; there is no direct `ACTIVE → CLOSED`. A `PAUSED` Store accepts no new orders but existing obligations can still be resolved. A Store cannot close while seller obligations remain. Merchant Account closure requires **every** Store to be `CLOSED` and no obligations to remain, and performs no automatic pausing, closing, cancellation, fulfilment or refunding ([ADR-007](decisions/ADR-007-store-lifecycle-closure.md)). Closure is a lifecycle transition, not a cascade delete: orders, order items, payment attempts and refunds are retained with `ON DELETE RESTRICT`.

### 5.2 Local-first deletion marker

**[CONFIRMED]** The owner-approved deletion workflow is local-first:

1. In a PostgreSQL transaction, deny local access and write a durable pending-deletion marker.
2. Attempt Firebase deletion synchronously **outside** the transaction, with limited retries.
3. If that fails, record durable background work.
4. Include crash recovery for a process crash between the local transaction and queueing the background job.
5. Keep access denied while external deletion is pending.
6. Do not assume a valid ID token proves the external identity still exists.

**Owner decision (2026-12-08, U-18 resolved):** there is **no permanent keyed HMAC tombstone**. The pending-deletion record is written in the same transaction as the local denial/anonymization, stores no raw UID or email, and lasts only while provider deletion is outstanding; the retained UID is cleared once deletion is confirmed. It is represented by a `pending_identity_deletions` row with `provider_deletion_confirmed_at` (`domain-model.md` §2.3): on confirmation the retained UID is cleared and the row is deleted in one transaction. Local authorization is authoritative; provider revocation is best-effort plus durable retry. The current contract (`docs/identity/account-deletion.md`) documents the Clerk-era design as evidence. See [ADR-004](decisions/ADR-004-local-first-identity-deletion.md).

### 5.3 HMAC secret rotation risk (not applicable)

The owner resolved that no permanent HMAC tombstone is retained (2026-12-08), so the `TOMBSTONE_SECRET` rotation risk and its key-version migration no longer apply. The pending-deletion marker must still prevent re-provisioning while external deletion is pending.

### 5.4 Firebase deletion and retry

**[PROPOSED]** After the local commit, the synchronous deletion attempt runs outside the transaction with limited retries. On failure, a durable `FIREBASE_DELETE_IDENTITY` job is recorded (or recovered by a crash-recovery scan if the process died before enqueueing):

- Success → mark job done.
- **User-not-found → success** (the desired end state already holds).
- Transient/network/5xx/rate-limit → retry with capped exponential backoff and jitter.
- Exhausted attempts → dead-letter for manual reconciliation.
- Revoke refresh tokens where supported so the client cannot mint new ID tokens.

A failed Firebase deletion may leave the external identity until the next scheduled attempt, normally up to about 24 hours plus delay, and potentially longer if the scheduler, host or provider is unavailable. This is an **accepted portfolio trade-off**, not a production guarantee.

### 5.5 Local deny even if the provider call fails

**[CONFIRMED]** A failed Firebase delete/revoke never restores access and never rolls back the local deletion decision. The user is denied locally; the job retries or is reconciled manually. Return a truthful status (closed locally; provider cleanup pending) without leaking provider details (current contract: `204/202/409/401`, `docs/identity/account-deletion.md`). Access stays denied for the whole pending period, even though a still-issued token may remain cryptographically valid.

### 5.6 Re-registration is a new identity

**[CONFIRMED]** `firebase_uid` is the only external identity key; email is mutable profile data. After deletion, a new registration gets a new Firebase UID and a new local identity. It must **not** be reconnected to the old account by email, even if the same email is reused. A deleted local identity whose external deletion is still pending must not be re-provisioned. Existing orders keep the old anonymized stable local buyer reference.

### 5.7 No email-based reconnection

An email match is never used to merge, restore or grant access to an old identity. Email-change flows must verify the new address and must not transfer account contexts.

---

## 6. Payment integrity

### 6.1 Rules

- **Backend totals** are derived from server-side prices, quantities and shipping (flat ₹40, free at ≥ ₹500). Browser-submitted totals are ignored. **[CONFIRMED]** `CHCK-01`.
- **Integer paise** everywhere; no floating point for money. **[CONFIRMED]** (README).
- **Idempotency keys** are client-supplied per checkout intent, scoped to the customer, with a unique constraint. Same key + same payload → original attempt/response. Same key + different payload → `409`. **[CONFIRMED]** `CHCK-05`.
- **Attempt ledger:** `PaymentAttempt` (`INITIATED → PENDING → SUCCEEDED/FAILED/UNKNOWN`, plus `INITIATED → FAILED` only for proven pre-dispatch non-delivery or the guarded unpaid/stale cancellation) plus append-only `PaymentEvent`. `INITIATED → PENDING` is committed with `dispatched_at` **before** the gateway call, and there is no direct `INITIATED → SUCCEEDED`. A partial unique constraint allows at most one live or succeeded attempt per order. The gateway is never trusted to be the only record. The pre-dispatch-versus-ambiguous boundary is resolved (2026-12-08, **U-07 resolved**): only a **proven failure** releases the hold; an **ambiguous/UNKNOWN** outcome keeps it.
- **UNKNOWN is not FAILED.** A timeout or lost response sets `UNKNOWN` and leaves the order `PENDING_PAYMENT` with stock still held; a reconcile job inquires by idempotency key. `UNKNOWN` is never converted to `FAILED` merely because inquiry timed out or retries ran out. **[CONFIRMED]** `CHCK-04`.
- **No double charge:** the unique idempotency record, the per-order live/succeeded attempt constraint and the gateway's own idempotency key ensure one charge per intent; retries return the existing attempt.
- **Event integrity:** `PaymentEvent` is append-only; duplicate or out-of-order gateway events are deduplicated and can only move state through a guarded transition, never by blind overwrite. Reconciliation is evidence-based, not inferred from a single late event.
- **Conditional stock decrement** in the order transaction: `UPDATE inventory SET quantity_on_hand = quantity_on_hand - :n WHERE product_id = :p AND quantity_on_hand >= :n`; zero rows affected aborts the order. **[CONFIRMED]** `CHCK-02`.
- **Restock only on proven failure**, never on `UNKNOWN`, and only in the same transaction as the guarded hold-release transition. A later order cancellation does not restock an attempt that is already `FAILED`.
- **Refund idempotency:** a refund is a ledgered, keyed operation with a guarded terminal transition; a retry returns the original refund, and `UNKNOWN` refund outcomes reconcile rather than duplicate. A partial unique constraint allows at most one live or succeeded refund per order in Stage 1, and the Stage 1 refund is full-order (`amount_paise = order total = succeeded attempt amount`, `amount_paise > 0`). `FAILED` is terminal for that row; a retry is a new row with a new key.
- **Stale `INITIATED`:** a reconciler never charges without `dispatched_at`. After a grace period the reconcile job may fail, restock and cancel only where the outcome is **proven**; an inconclusive outcome keeps the hold (U-16 resolved, 2026-12-08). The evidence standard is defined in [ADR-010](decisions/ADR-010-payment-attempt-ledger-unknown.md) (U-15 resolved): success evidence is a terminal inquiry `SUCCEEDED` with amount, provider reference, timestamp and a matching idempotency key, corroborated by the ledger; failure evidence is a terminal `FAILED`/declined with no successful charge, or provider confirmation of no charge. A timeout, missing inquiry or `UNKNOWN` is **not** evidence, and administrators cannot manufacture an outcome. No automatic restock on timeout is asserted here.
- **Refund after shipment:** a refund that succeeds after the order has shipped is not restocked; the order keeps its status and `refund_review_required` is set. Pending/unknown refunds block shipment. Payment inquiry is capped at six attempts or 24 hours, whichever first, then audited manual review with evidence, and **no additional administrator powers are authorised** (owner, 2026-12-08); this document does not grant retry, inspect, annotate or escalate powers.
- **Mock only, no card data:** the mock adapter never accepts/stores/logs PAN, CVV, expiry or cardholder data; UI and receipts clearly say **simulated payment**. **[CONFIRMED]** `OPS-09`.
- **[PROPOSED]** Mock scenario selection is a test/demo control (env or explicitly labelled simulator UI), not a customer-supplied "force success" flag that could be mistaken for real behaviour.

**Payment policy status.** Owner decisions (2026-12-08): inquiry is capped at **six attempts or 24 hours, whichever first**, then **audited manual review with evidence**, with **no additional administrator powers**; **inventory stays held while the outcome is inconclusive and is released only on a proven failure, never merely a timeout** (U-16 resolved). The proven-failure-versus-`UNKNOWN` boundary (**U-07**) and the evidence standard plus customer/merchant messaging (**U-15**) are **resolved** in [ADR-010](decisions/ADR-010-payment-attempt-ledger-unknown.md): only proven failure releases inventory, ambiguous outcomes hold it, and administrators cannot manufacture outcomes. While an outcome is unresolved, the customer sees "payment being confirmed, do not retry", the merchant sees the order as "not fulfilable", and administrators work an aged review queue.

### 6.2 Two transaction boundaries

**[PROPOSED]** (README proposed):

- **T1** (database transaction): create order `PENDING_PAYMENT`, order items with price snapshots, attempt `INITIATED`, idempotency row, conditional stock hold, resolve/reconcile job enqueue. Commit.
- **Gateway call** outside any database transaction.
- **T2** (guarded transaction): apply the terminal transition (`SUCCEEDED`→`PAID`, or `FAILED`→`PAYMENT_FAILED` + restock) only if the attempt is still in the expected state. A timeout/lost response writes `UNKNOWN` and enqueues reconciliation.

No database connection is held across the network call; no external call happens inside a transaction.

---

## 7. Data integrity and concurrency

### 7.1 Transaction boundaries

Each business invariant is enforced inside one database transaction: order creation + stock hold + idempotency + outbox job (T1), and terminal payment transition + order update + restock/refund + audit + job completion (T2). Lifecycle finalization (anonymize + temporary pending-deletion record + events) is a single transaction. Jobs are written in the same transaction as the business change (transactional outbox). See [PostgreSQL transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html).

### 7.2 Locking and conditional updates

- Prefer **conditional `UPDATE ... WHERE state = expected`** with an affected-row check for state machines (payment attempt, order, job, refund).
- Use `SELECT ... FOR UPDATE` for read-modify-write sets (inventory lines, admin last-admin check, closure obligation check).
- Acquire locks in a **deterministic order** (e.g. ascending product ID, then order ID) to prevent deadlocks. On a deadlock/serialization failure, retry the whole transaction with a bounded retry.
- Default `READ COMMITTED` is sufficient when every invariant uses row locks or conditional updates; do not rely on snapshot reads for write decisions. See [PostgreSQL SELECT locking](https://www.postgresql.org/docs/current/sql-select.html).

### 7.3 Constraints

- Unique: `identity.firebase_uid`, one cart per customer **per Store**, checkout idempotency key scoped per customer, `payment_attempts(order_id, idempotency_key)`, `refunds(order_id, idempotency_key)` (not global), job dedupe key where applicable. There is no permanent tombstone digest (U-18 resolved).
- Partial unique: `payment_attempts(order_id) WHERE status IN ('INITIATED','PENDING','UNKNOWN','SUCCEEDED')` (one live/succeeded charge per order); `refunds(order_id) WHERE status IN ('PENDING','UNKNOWN','SUCCEEDED')` (one live/succeeded refund per order in Stage 1).
- Check: `inventory.quantity_on_hand >= 0`, line `quantity > 0`, `price_paise >= 0`, non-negative totals, valid state enums.
- Foreign keys: `ON DELETE RESTRICT` for order history; no cascade that destroys business records.

### 7.4 No oversell, no lost updates

Stock is never negative: the conditional decrement plus the check constraint is the last line of defence. Two concurrent checkouts for the last unit: one decrements, the other gets zero rows and fails cleanly with an out-of-stock response. No read-then-write on stock without a lock or condition.

**Checkout placement concurrency.** `POST /api/v1/checkout` takes `storeId` and the idempotency key in the request body; identity comes from the session, never the body. A Customer has **one placement operation at a time across all Stores**, enforced by a database-backed atomic expiring lease. The lease is released at T1 commit or on a definitive failure; an `UNKNOWN` payment outcome does **not** retain it. Because the operation's state and idempotency are persisted, lease expiry alone cannot duplicate an order. See [ADR-009](decisions/ADR-009-cart-no-reservation-atomic-stock.md).

### 7.5 Jobs

`jobs` rows are created in the business transaction. cron-job.org makes an authenticated HTTPS POST with a secret custom header to a protected endpoint; it is a **wake-up/dispatch trigger**, not the processor. The endpoint starts bounded processing in the existing backend and acknowledges promptly (`202`/`200`); the response means **accepted**, not succeeded, and it must not falsely claim acceptance (bad secret → `401`/`403`, rate limit → `429`, cannot process → `503`). There is no queue plugin, separate worker service or architectural `bg-module`.

Workers claim with `FOR UPDATE SKIP LOCKED`, take a **lease** (`lease_expires_at`, `locked_by`, attempt count), and process **at-least-once**. Therefore every handler must be **idempotent** (guarded transition or dedupe key). Expired leases are reaped. After max attempts a job moves to **dead-letter** and is surfaced for manual reconciliation; it is never silently dropped. The host may sleep, restart or terminate, so interrupted work must be recoverable from PostgreSQL; concurrent or repeated ticks must not duplicate processing. Render Free (the approved initial host, as of 2026-12-06) spins down after 15 minutes idle with about a 1-minute wake, provides 750 instance hours/month at 0.1 CPU/512 MB, has an ephemeral filesystem and offers no one-off jobs or shell. Job inventory: `FIREBASE_DELETE_IDENTITY`, `PAYMENT_RECONCILE` (including stale undispatched `INITIATED`), `REFUND_PROCESS`, `NOTIFICATION_FANOUT` (bounded recipient re-resolution for in-app notifications) and `NOTIFICATION_PURGE` (bounded retention purge). Job code is one Jobs module with dispatcher, handler registry and query services; handlers are owned by their domain modules and there is no separate worker (U-20 resolved, 2026-12-09). Request-triggered reconciliation provides low latency; the cron tick is the safety net. See [ADR-011](decisions/ADR-011-durable-postgres-job-queue.md).

**Scheduling and recovery (U-08 and M4 resolved, 2026-12-08).** cron-job.org makes **two daily requests**, the second **2–5 minutes after** the first. Request-triggered reconciliation runs alongside scheduled recovery. Due work is persisted in PostgreSQL and processed in **bounded batches**. A job gets **six attempts within 24 hours**, then moves to evidence-backed manual review. There is **no guaranteed execution**: on a cold start **both** scheduled requests may fail to wake the host, and later runs (or request-triggered work) recover the persisted jobs. The operational surface is a dedicated **admin background-processes dashboard** with trigger history, queue health, a manual trigger, job detail and audited retry; it is visibility and controlled retry, not arbitrary job mutation.

---

## 8. Threat table

| # | Threat | Example | Mitigation | Residual risk |
|---|---|---|---|---|
| T1 | Token replay / stale token | Copied bearer token used after closure | Local deletion marker/pending-deletion record + lifecycle check every request; hybrid revocation (U-12): Firebase revocation check on admin/sensitive operations, fail closed if unavailable; ~1h expiry; refresh-token revocation; no cross-request auth cache | Up to ~1h window on ordinary routes if local state is somehow not checked; mitigated by local deny |
| T2 | IDOR | `GET /orders/{otherId}` | Ownership predicate in SQL; non-disclosing 404 | None expected if every query is scoped; test coverage is the control |
| T3 | Privilege escalation | Body sends `role: ADMIN` | DTO whitelist/forbid unknown; server-derived context; no client role/owner | Misconfigured new route could skip guard; deny-by-default default mitigates |
| T4 | Admin token confusion | Ordinary token sent to admin route | One Firebase project, so `aud`/`iss` cannot distinguish; admin routes require an active local `AdminAccount` by uid; passwordless email-link admin sign-in with no MFA factor; ordinary Identity and AdminAccount must be disjoint (confirmed invariant; cross-guards are [PROPOSED], §3.9); no fallback between checks | Shared browser storage of two tokens could confuse the UI; the server still checks the local record |
| T5 | Account takeover via email re-registration | Attacker registers the deleted email | New UID is a new identity; no email-based merge; temporary pending-deletion record; email verification | Email address itself can be reused by whoever controls it; old data never reattaches |
| T6 | Oversell / race | Two buyers, last unit | Conditional decrement + check constraint + transaction | None expected; deadlock retries must be correct |
| T7 | Double charge | Client retries checkout | Idempotency unique key + gateway idempotency + attempt ledger | Gateway outage during reconcile; manual reconciliation |
| T8 | Lost response | Gateway charged, response lost | Mark `UNKNOWN`, keep hold, reconcile by inquiry | Delayed resolution; stock held longer |
| T9 | Job duplication | Lease expires while worker still runs | Idempotent handlers + guarded transitions + dedupe key + persisted job state; expired leases reaped safely because handlers are idempotent | Two workers may do duplicate external calls; gateway idempotency absorbs |
| T10 | Scheduler spoofing | Attacker POSTs to `/internal/jobs/run` | Secret custom header from cron-job.org over HTTPS, constant-time compare, timestamp/replay window, non-public route, rate limit; secret never in URL or repository | If `CRON_SECRET` leaks, attacker can trigger jobs (not create them); rotate |
| T11 | SQL injection | Search `' OR 1=1` | Prisma parameterized queries; raw SQL only with bound parameters; no string interpolation | Third-party raw query mistakes |
| T12 | XSS via product text/images | Merchant text or malicious image URL | React escaping; plain-text fields; URL scheme/host allowlist; CSP `img-src`; no arbitrary merchant URLs | External host could serve malicious content; images render as passive `<img>`, not HTML |
| T13 | CSRF | Cross-site form posts | Bearer header (not auto-attached); CORS allowlist; if cookies added, SameSite + CSRF token | Token in `localStorage` is XSS-exposed, not CSRF-exposed |
| T14 | Secret leakage | Service account in client bundle or logs | Server-only env; never `NEXT_PUBLIC`; log redaction; no secrets in errors/audit | Operator misconfiguration; secret scanning in CI is a control |
| T15 | Enumeration via errors | "email already registered", 403 vs 404 | Uniform auth errors; 404 for foreign resources; generic registration responses | Timing differences; low impact |
| T16 | Denial of service / rate limits | Flood auth or checkout | Body size limits, per-IP/per-user rate limits, bounded DB pool, timeouts, backoff | Free tier is single-instance; in-memory limits are per-instance; no WAF |
| T17 | Provider outage | Firebase down | Fail closed (503/401), bounded retry, local state still authoritative for denial | Users cannot sign in during outage |
| T18 | DB outage | Neon unavailable | Readiness 503; no partial writes; jobs durable after recovery | Full service outage; no SLA |
| T19 | API host sleep / cold start (Render Free is the approved initial host) | Free instance spun down | Durable persisted jobs; two daily cron-job.org requests (second 2–5 min later); client retries; health checks; later runs recover because both scheduled requests may fail on cold start | First-request latency; delayed reconciliation; no guaranteed execution; no SLA |
| T20 | Audit tampering | App or admin edits audit rows | Append-only trigger, no update/delete API, restricted DB role | A DB superuser/owner can still alter data; no external WORM store |

---

## 9. Auditability

**[PROPOSED]** Record, in an append-only audit table with a database trigger rejecting `UPDATE`/`DELETE`:

- **Privileged actions:** admin login outcome, admin mutations, capability grants/revocations, last-admin changes.
- **Lifecycle:** closure requested/accepted, obligations resolved, anonymization, temporary pending-deletion record written, provider revocation attempted/succeeded/failed, Firebase delete job outcome.
- **Payments:** attempt state transitions, order paid/failed/cancelled, refund requested/succeeded/failed, reconciliation outcomes.
- **Jobs:** dead-letter and manual reconciliation actions.
- **Auth anomalies:** repeated invalid tokens or ownership denials (rate-limited, non-PII).

Each event has: stable actor ID (local, not email), action, target type/ID, result, stable error code, timestamp, and a **correlation/request ID**. Detail is non-PII: no raw token, UID digest, email, card data, provider message or secret. Logs use structured redaction (Pino `redact`) and never log headers, cookies or bodies. The current Phase 1 implementation already has an append-only `lifecycle_events` trigger and sanitized error envelopes (`docs/identity/account-deletion.md`; `.planning/codebase/CONCERNS.md`).

Correlation IDs flow from the HTTP boundary into jobs (stored on the job/outbox row) so a payment or closure can be traced end-to-end.

---

## 10. Reliability and failure recovery

| Failure | Expected behaviour | Manual work |
|---|---|---|
| **DB failure during closure** | Transaction rolls back; no partial deletion marker; client gets 503; retry is safe | Retry after recovery; inspect audit |
| **Firebase failure during closure** | Local denial/marker commits; synchronous delete retried briefly; durable job records the remainder; user stays denied locally; truthful response | Reconcile dead-letter; verify user deleted |
| **Crash between local commit and job enqueue** | Crash-recovery scan finds a pending deletion with no queued job and queues or retries it; access stays denied | Inspect pending markers and jobs |
| **Job failure** | Lease expires; retried; after six attempts within 24 hours it moves to evidence-backed manual review | Operator inspects the admin background-processes dashboard and performs an audited retry or repair |
| **Scheduler failure** | Request-triggered reconciliation still runs on activity; the two daily cron requests (second 2–5 min after the first) resume the safety net when they can wake the host. Both scheduled requests may fail on cold start; later runs recover persisted work. No guaranteed execution | Check the cron-job.org schedule; use the dashboard's manual trigger (or a dispatcher call with the secret header) |
| **Payment UNKNOWN** | Order stays `PENDING_PAYMENT`, stock held, reconcile job inquires; capped backoff. Inquiry stops at six attempts or 24 hours, whichever first, then audited manual review with evidence in an aged review queue; no additional admin powers (owner, 2026-12-08). Stock is released only on a proven failure (U-16 resolved). Evidence standard and messaging are resolved in ADR-010 (U-07/U-15): customer "payment being confirmed, do not retry"; merchant "not fulfilable" | Administrator reviews evidence; administrators cannot manufacture an outcome |
| **Refund failure** | Refund stays pending/`UNKNOWN`; retried; order not falsely marked refunded | Manual reconciliation; never double refund |
| **Store closure with open orders** | New sales stop; products retained; merchant access becomes read-only history. A Store cannot close until seller obligations clear; the Merchant Account cannot close until every Store is `CLOSED` and obligations clear | Merchant resolves obligations first; then closes each Store and the account |
| **Customer closure blocked** | 409/202-style truthful response with actionable reasons; no data destroyed | Customer completes/cancels orders, then retries |
| **Admin access during lifecycle changes** | Admin routes use the single Firebase project plus the local `AdminAccount`; they do not depend on the customer's Firebase user | Review audit; avoid editing the same rows concurrently |
| **Provider token verification outage** | Fail closed; public catalogue still serves | Wait/retry; no bypass |
| **API host cold start** (Render Free is the approved initial host) | Health check or cron tick wakes the instance; durable jobs run after wake | None; accept latency |

No statement here is a production SLA. Free-tier components can sleep, be rate-limited or be unavailable.

---

## 11. Secrets and configuration

| Secret/config | Where | Notes |
|---|---|---|
| Firebase Admin service account (single project) | Server env only | Full admin power over ordinary and admin user records; never in client, logs or repo; rotate via new key + revoke old |
| `TOMBSTONE_SECRET` | Not needed | No permanent HMAC tombstone is retained (U-18 resolved, 2026-12-08), so this key is not part of the target environment |
| `CRON_SECRET` (scheduler custom header) | Server env, shared with the cron-job.org job configuration | Sent as a secret custom header over HTTPS; never in the URL or repository; rotate with overlap; constant-time compare; not a user secret |
| `DATABASE_URL` | Server env | Pooled connection for the API runtime |
| `DIRECT_URL` | Server env | Unpooled/direct connection for migrations |
| Firebase client config (`apiKey`, `authDomain`, `projectId`, ...) | Client | **Public by design**; the API key is not a secret. Security comes from rules/verification and server authorization, not from hiding it |
| Admin console client config | Admin console client | Same single project's public config; there is no second project. Admin authorization is server-side and local |

Rules: `.env*` files are never read by tooling; only `.env.example` with empty values is committed. Secrets are validated at startup (presence, format, strength); errors name the key, never the value. CI uses disposable placeholders, never real secrets. Log redaction covers tokens, secrets, cookies and PII.

---

## 12. Residual risks and accepted compromises

Accepted for a portfolio project, explicitly **not** production-grade:

- **Single-instance free hosting** (Render Free is the approved initial host) with cold starts and no HA; in-memory rate limiting is per instance.
- **Free-tier Firebase/Neon quotas**; no paid SLA, no multi-region failover.
- **Mock payments** prove ledger/idempotency design but not real PSP integration or PCI scope.
- **No WAF/bot management**; basic rate limiting only.
- **No external WORM audit store**; a database owner could tamper with audit data.
- **No tombstone key management is needed**; the owner resolved that no permanent HMAC tombstone is retained (2026-12-08).
- **Administrator email-link sign-in** depends on the security of the registered admin mailbox; there is no second factor (no TOTP, MFA, SMS or recovery codes).
- **Browser token storage** (localStorage vs memory) remains a frontend trade-off.
- **External image hosts** are outside our control; CSP/host allowlist reduces but does not eliminate risk.
- **External identity may outlive local deletion** for roughly a day or longer when the scheduler, host or provider is unavailable; accepted for a portfolio project.
- **Backups and disaster recovery are out of scope** (U-14 resolved, 2026-12-08): data loss from provider/database failure is an accepted portfolio risk. Application-caused data loss (bugs, cascade deletes) remains unacceptable.
- **[RESOLVED 2026-12-08]** The previously open items are closed: admin recovery (U-02), hybrid `checkRevoked` policy (U-12), payment evidence/messaging (U-15) and pre-dispatch semantics (U-07). MFA is not part of the design.

**Supply chain.** Dependency controls follow [ADR-016](decisions/ADR-016-dependency-supply-chain-security.md): minimisation, lockfile plus deterministic install, a seven-day release age with security-fix exceptions, no unapproved lifecycle scripts, verified package identity/provenance, vulnerability and signature checks, isolated installs without secrets, and no unreviewed `npx latest` or remote installers.

These compromises are acceptable for a demo/portfolio system only if the README, UI and docs do not claim production security or availability.

---

## 13. References

- [Architecture baseline README](README.md) (confirmed direction, external evidence list)
- [Administrator identity isolation](decisions/ADR-002-admin-identity-isolation.md)
- [Local-first identity deletion](decisions/ADR-004-local-first-identity-deletion.md)
- [Store lifecycle and merchant closure](decisions/ADR-007-store-lifecycle-closure.md)
- [Cart, no reservation and atomic stock](decisions/ADR-009-cart-no-reservation-atomic-stock.md)
- [Payment attempt ledger and UNKNOWN](decisions/ADR-010-payment-attempt-ledger-unknown.md)
- [Durable PostgreSQL jobs](decisions/ADR-011-durable-postgres-job-queue.md)
- [Versioning and releases](decisions/ADR-017-versioning-and-releases.md)
- [In-app notifications](decisions/ADR-018-in-app-notifications.md)
- [Order delivery confirmation](decisions/ADR-019-order-delivery-confirmation.md)
- [Account deletion and merchant closure](../identity/account-deletion.md) (current evidence; Clerk)
- [Phase 1 journeys](phase-01-journeys.md) (current evidence)
- [Notifications architecture](notifications.md)
- Firebase: [Verify ID tokens](https://firebase.google.com/docs/auth/admin/verify-id-tokens), [Manage users](https://firebase.google.com/docs/auth/admin/manage-users), [Manage sessions](https://firebase.google.com/docs/auth/admin/manage-sessions), [Auth limits](https://firebase.google.com/docs/auth/limits)
- Identity Platform: [Multi-tenancy](https://cloud.google.com/identity-platform/docs/multi-tenancy), [Quotas](https://cloud.google.com/identity-platform/quotas), [Pricing](https://cloud.google.com/identity-platform/pricing)
- PostgreSQL: [Transaction isolation](https://www.postgresql.org/docs/current/transaction-iso.html), [SELECT locking](https://www.postgresql.org/docs/current/sql-select.html)
- Stripe (idempotency/error patterns): [Idempotent requests](https://docs.stripe.com/api/idempotent_requests), [Error handling](https://docs.stripe.com/error-handling)
- Neon: [Plans](https://neon.com/docs/introduction/plans), [Connection pooling](https://neon.com/docs/connect/connection-pooling)
- Render: [Free tier](https://render.com/docs/free)
- cron-job.org: [FAQ](https://cron-job.org/en/faq), [Creating cron jobs](https://docs.cron-job.org/creating-cron-jobs.html)
- Transactional outbox: <https://microservices.io/patterns/data/transactional-outbox.html>
