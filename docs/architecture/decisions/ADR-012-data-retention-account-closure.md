# ADR-012: Data Retention and Account Closure

- **Status:** Confirmed (rules) / Proposed (retention details) / Unresolved (legal jurisdiction)
- **Date:** 2026-12-05
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts); legal jurisdiction unresolved

## Context

One root identity may own a Customer Account, a Merchant Account, or both. Closing an account must remove personal data where possible without breaking orders, fulfilments, payment attempts, refunds or audit records that other parties depend on. Firebase Authentication is the target identity provider; the current Clerk-based `docs/identity/account-deletion.md` is implementation evidence, not the target design. Firebase deletion and PostgreSQL cannot be atomic, so local authorization must deny access immediately even while an issued Firebase token remains valid.

## Decision

Confirmed rules:

1. Customer Account closure is blocked while outstanding orders exist; the API returns an actionable conflict.
2. Merchant Account closure requires no `ACTIVE` Store and no outstanding seller obligations (see [ADR-007](ADR-007-store-lifecycle-closure.md)).
3. Closing a context does not delete the root identity while another context remains.
4. Closing the final context deletes the root Firebase identity.
5. A permanent keyed tombstone denies stale tokens immediately; a later registration is a new lifecycle with a new identity and is not reconnected by email.
6. Orders, order items, fulfilments, payment attempts and refunds are retained business records and are never cascade-deleted.
7. Audit records are retained and append-only.
8. No legal retention period is invented.

Proposed retention details:

- On Customer closure: delete addresses and cart, clear the Customer-context profile fields (for example display name/contact), and retain order records with an anonymized customer reference. Do not clear the shared root identity email or `firebase_uid` while another context is active.
- Order-owned delivery-address snapshots are retained with the order, even though the live address book is deleted.
- On Merchant closure: retain stores, products and orders; clear Merchant-context profile fields once obligations resolve. Do not clear the shared root identity while another context is active.
- On final-context closure the root email is cleared locally; `firebase_uid` is retained until the provider deletion job succeeds, then cleared. The job payload carries `identity_id` only.
- The tombstone stores only the HMAC digest, `key_version` and `created_at` (permanent, `expires_at = NULL`); no raw subject, email or provider-revocation state is kept there.
- Firebase Admin deletion is attempted after the local transaction commits and is retried through the durable job queue ([ADR-011](ADR-011-durable-postgres-job-queue.md)); a provider `user-not-found` is success and failure never restores local access.
- Audit detail payloads contain no PII.

## Alternatives considered

- **Hard-delete the account and cascade to orders.** Rejected: destroys buyers', merchants' and auditors' records and violates `ON DELETE RESTRICT`.
- **Cascade-delete only the closed context.** Rejected: orders reference the customer and store; deleting them would strand payment and refund history.
- **Timed retention (delete after N days).** Rejected: no legal duration was supplied, and inventing one could either violate a real obligation or destroy needed records.
- **Keep all profile data indefinitely.** Rejected: closure exists to remove personal data; only order-owned snapshots are deliberately retained.
- **Reconnect a returning user by email.** Rejected: a new registration is a new lifecycle and must not inherit the old identity.

## Consequences and trade-offs

- Order snapshots retain some personal data (for example a delivery address and recipient name) after closure. This is a deliberate retention trade-off for order integrity, not an oversight; it should be disclosed in the privacy notice.
- Local denial is authoritative even if Firebase revocation lags, so a copied token cannot regain access.
- Tombstones are permanent and unreadable, but key rotation requires re-hashing every digest.
- Without a jurisdiction decision, no statutory retention exception can be claimed.

## Evidence

- `docs/identity/account-deletion.md` — current lifecycle evidence: staged closure, anonymized fields, retained fields, tombstone, provider revocation. Clerk-specific details are superseded by Firebase in the target.
- `docs/architecture/README.md` — confirmed account-closure direction (lines 32-33).
- `docs/architecture/diagrams/flow-account-closure.mmd` and `identity-lifecycle.mmd`.
- `.planning/PROJECT.md` — owner resolutions of 2026-11-17 (`staged-closure`, `keyed-permanent-tombstone-local-first`).
- `.planning/REQUIREMENTS.md` — AUTH-06.
- Firebase user deletion and token revocation: <https://firebase.google.com/docs/auth/admin/manage-users>, <https://firebase.google.com/docs/auth/admin/manage-sessions>.

## Follow-up / approval required

- **Unresolved:** the applicable legal jurisdiction and any statutory retention or deletion periods. The owner must decide before a retention policy can be called compliant.
- Approve the exact anonymized fields, tombstone key management and the privacy-notice wording for retained order snapshots.
