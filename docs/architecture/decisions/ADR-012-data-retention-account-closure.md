# ADR-012: Data Retention and Account Closure

- **Status:** Confirmed (rules and project scope) / Proposed (retention details)
- **Date:** 2026-12-08
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts). Project scope confirmed by the owner on 2026-12-08 (U-03 resolved).

## Context

One root identity may own a Customer Account, a Merchant Account, or both. Closing an account must remove personal data where possible without breaking orders, order items, payment attempts, refunds or audit records that other parties depend on. Firebase Authentication is the target identity provider; the current Clerk-based `docs/identity/account-deletion.md` is implementation evidence, not the target design. Firebase deletion and PostgreSQL cannot be atomic, so local authorization must deny access immediately even while an issued Firebase token remains valid.

## Decision

Confirmed rules:

1. Customer Account closure is blocked while outstanding orders exist; the API returns an actionable conflict.
2. Merchant Account closure requires every Store to be `CLOSED` and no outstanding seller obligations (see [ADR-007](ADR-007-store-lifecycle-closure.md)).
3. Closing a context does not delete the root identity while another context remains.
4. Closing the final context deletes the root Firebase identity.
5. A local pending-deletion record denies stale tokens immediately **[CONFIRMED owner decision, 2026-12-08]**: there is no permanent HMAC tombstone; the pending-deletion record and provider UID are kept only until Firebase deletion is confirmed, then the retained UID is cleared. A later registration is a new lifecycle with a new identity and is not reconnected by email **[CONFIRMED]**.
6. Orders, order items, payment attempts and refunds are retained business records and are never cascade-deleted.
7. Audit records are retained and append-only.
8. No legal retention period is invented.

Project scope **[CONFIRMED owner decision, 2026-12-08]**: this is a personal portfolio project, not a commercial product. No jurisdiction-specific legal-retention policy or legal-compliance implementation is required, and no jurisdiction or statutory retention period is assumed. The retention model below is a technical design; it is not a claim of regulatory compliance. The technical retention model itself is unchanged by this scope decision: business records are kept for referential integrity, personal data is removed at closure, and the pending-deletion record is temporary.

Proposed retention details:

- On Customer closure: delete addresses and cart, clear the Customer-context profile fields (for example display name/contact), and retain order records with an anonymized customer reference. Do not clear the shared root identity email or `firebase_uid` while another context is active.
- Order-owned delivery-address snapshots are retained with the order, even though the live address book is deleted.
- On Merchant closure: retain stores, products and orders; clear Merchant-context profile fields once obligations resolve. Do not clear the shared root identity while another context is active.
- On final-context closure the root email is cleared locally; `firebase_uid` is retained until the provider deletion job succeeds, then cleared. The job payload carries `identity_id` only.
- The pending-deletion record is temporary: it exists only while provider deletion is outstanding and is not a permanent pseudonymous tombstone. No raw subject, email or provider-revocation state is kept there (U-18 resolved).
- Firebase Admin deletion is attempted after the local transaction commits and is retried through the durable job queue ([ADR-011](ADR-011-durable-postgres-job-queue.md)); a provider `user-not-found` is success and failure never restores local access.
- Audit detail payloads contain no PII.
- Notification rows are UI/operational state, not business records: they are purged under an admin-configurable retention (default 30 days, bounds 1–365, persisted in `system_settings`) and deleted when their account context closes. The purge rule is authoritative on `created_at`; this is operational retention, not a legal period ([notifications.md](../notifications.md) §3.4, [ADR-018](ADR-018-in-app-notifications.md)).

## Alternatives considered

- **Hard-delete the account and cascade to orders.** Rejected: destroys buyers', merchants' and auditors' records and violates `ON DELETE RESTRICT`.
- **Cascade-delete only the closed context.** Rejected: orders reference the customer and store; deleting them would strand payment and refund history.
- **Timed retention (delete after N days).** Rejected: no legal duration was supplied, and inventing one could either violate a real obligation or destroy needed records.
- **Keep all profile data indefinitely.** Rejected: closure exists to remove personal data; only order-owned snapshots are deliberately retained.
- **Reconnect a returning user by email.** Rejected: a new registration is a new lifecycle and must not inherit the old identity.

## Consequences and trade-offs

- Order snapshots retain some personal data (for example a delivery address and recipient name) after closure. This is a deliberate integrity trade-off for order records, not a compliance position or an oversight; it should be disclosed in the privacy notice.
- Local denial is authoritative even if Firebase revocation lags, so a copied token cannot regain access.
- With no permanent tombstone (U-18 resolved), there are no stored digests to re-hash on key rotation; the pending-deletion record ends when provider deletion is confirmed.
- As a personal portfolio project with no jurisdiction-specific legal-retention requirement, no statutory retention exception is claimed or needed. The privacy and terms pages should describe the portfolio/demo nature of the project and how data is handled, rather than claim regulatory compliance.

## Evidence

- `docs/identity/account-deletion.md` — current lifecycle evidence: staged closure, anonymized fields, retained fields, tombstone, provider revocation. Clerk-specific details are superseded by Firebase in the target.
- `docs/architecture/README.md` — confirmed account-closure direction (lines 32-33).
- `docs/architecture/diagrams/flow-account-closure.mmd` and `identity-lifecycle.mmd`.
- `.planning/PROJECT.md` — owner resolutions of 2026-11-17 (`staged-closure`, `keyed-permanent-tombstone-local-first`).
- `.planning/REQUIREMENTS.md` — AUTH-06.
- Firebase user deletion and token revocation: <https://firebase.google.com/docs/auth/admin/manage-users>, <https://firebase.google.com/docs/auth/admin/manage-sessions>.

## Follow-up / approval required

- **Resolved (scope, U-03):** the project is a personal portfolio project, so no jurisdiction-specific retention policy or legal-compliance implementation is required. Do not invent a jurisdiction or a retention period.
- Word the privacy and terms pages to describe the portfolio/demo nature of the project and its data handling; they must not claim regulatory compliance.
- Approve the exact anonymized fields and the privacy-notice wording for retained order snapshots.
