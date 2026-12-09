# ADR-001: Firebase Authentication and Local Authorization

- **Status:** Confirmed (provider and policy); implementation details tracked as follow-ups
- **Date:** 2026-12-05 (corrected 2026-12-06; owner decisions 2026-12-08)
- **Decision owner:** project owner

## Context

Phase 1 shipped Clerk as the identity provider: `apps/api/package.json` depends on
`@clerk/backend`, `apps/api/prisma/schema.prisma` stores `users.clerk_subject`, and
`docs/identity/clerk-integration.md` documents the Clerk contract. The owner has
since confirmed Firebase Authentication as the target identity provider,
PostgreSQL as the sole application database, and no Firestore.

The application still needs a local source of truth for authorization. A
signature-valid Firebase ID token proves the provider authenticated the caller;
it does not prove the caller is still allowed to act in this application.
Firebase's default `verifyIdToken` checks signature, expiry, issuer and audience,
but it does **not** check whether the session was revoked. A deleted Firebase
user's already-issued ID token remains valid until it expires (about one hour)
unless `checkRevoked` is used.

## Decision

- **Confirmed:** Firebase Authentication is the identity provider. Ordinary
  users start with email/password; administrators use passwordless email-link
  sign-in (see [ADR-002](ADR-002-admin-identity-isolation.md)). PostgreSQL is the
  only primary application database; there is no Firestore and no dual-write.
- **Confirmed:** Firebase-sent authentication emails (address verification and
  the admin email link) are the only outbound email. There are no product
  emails.
- **Confirmed:** Application authorization is decided from local PostgreSQL
  state, not from Firebase claims. Every authenticated request verifies the ID
  token, then loads local identity/account state and denies if it is deleted,
  suspended, has a pending-deletion record or lacks the required context.
- **Confirmed:** Administrators authenticate in the same Firebase project as
  ordinary users but with separate user records; admin authorization comes from
  the local `AdminAccount` (see [ADR-002](ADR-002-admin-identity-isolation.md)).
- **Proposed:** The API verifies tokens with the Firebase Admin SDK
  (`verifyIdToken`, checking signature, expiry, issuer and audience) against the
  single Firebase project.
- **Confirmed (owner, 2026-12-08):** **Do not automatically create a local
  Identity from `GET /me`.** Use an explicit, fail-closed provisioning flow:
  1. Verify the Firebase ID token.
  2. Verify through the Firebase Admin SDK that the Firebase user exists.
  3. In one transaction, check the pending-deletion record and insert the
     local Identity with a unique `firebase_uid` constraint (or an equivalent
     race-safe guard).
  4. A deleted local identity whose external deletion is still pending must not
     be provisioned again.
  5. Firebase verification or provider outages fail closed (deny or 503); never
     provision on an unverified token.
  There is no permanent HMAC tombstone: the pending-deletion record and the
  provider UID are retained only until Firebase deletion is confirmed, and there
  is no email-based reconnection (U-18 resolved).
- **Proposed:** `firebase_uid` is the only external identity key. Email is a
  mutable profile attribute and is never used as an identity key.
- **Proposed:** Firebase does not enforce the product's required display name.
  The application collects and validates it when an account context is created,
  and stores it on that context.
- **Confirmed (owner, 2026-12-08, U-12 resolved):** Hybrid session revocation.
  Every protected request performs local account-state checks: the
  pending-deletion record, closed/suspended account context and required
  authorization context. Firebase revocation checks (`checkRevoked` or
  equivalent refresh-token revocation) are required for admin routes and
  sensitive operations: account closure/deletion, email/password change, admin
  mutations, session revocation, payment manual review and refund retry. When a
  required privileged revocation check is unavailable, the request fails
  closed. Ordinary requests do not pay the per-request Firebase revocation
  round-trip; local state remains the authoritative deny for them.

## Alternatives considered

- **Clerk (current Phase 1 implementation):** working today, but superseded by
  the owner's confirmed Firebase direction (discrepancy D1).
- **Custom credential store / self-issued JWTs:** rejected; re-implements
  password, verification and session security the provider already owns.
- **Supabase Auth or Auth0:** viable providers, but not the confirmed choice and
  would still need the same local-authorization layer.
- **Automatic provisioning on first `GET /me`:** the earlier proposal, now
  rejected (owner, 2026-12-08). It can recreate a local identity while external
  deletion is pending and does not prove the Firebase user still exists.

## Consequences and trade-offs

- The identity schema must move from `clerk_subject` to `firebase_uid`; this is a
  migration concern for the conformity audit, not done here.
- Firebase ID tokens remain valid until expiry after a provider-side deletion;
  local denial (pending-deletion record, guard) is what makes revocation
  immediate. This is why [ADR-004](ADR-004-local-first-identity-deletion.md)
  exists.
- Revocation is layered by cost: local state denies every request, while
  Firebase revocation checks add provider-side assurance only on admin and
  sensitive paths, where the extra round-trip is accepted.
- Email changes are profile updates, not identity changes; re-registration after
  deletion is never reconnected by email.
- Display-name validation becomes an application concern rather than a provider
  sign-up field.
- Phase 1 Clerk tests and docs become stale and must be reconciled after owner
  approval.

## Evidence

- `docs/architecture/README.md` (confirmed direction; discrepancy D1)
- `docs/architecture/diagrams/flow-registration-login.mmd`
- `apps/api/package.json` (`@clerk/backend`)
- `apps/api/prisma/schema.prisma` (`clerkSubject`, `identity_tombstones`)
- `docs/identity/clerk-integration.md`
- `.planning/REQUIREMENTS.md` (AUTH-01..AUTH-06, currently Clerk-worded)
- Firebase docs: <https://firebase.google.com/docs/auth/admin/verify-id-tokens>,
  <https://firebase.google.com/docs/auth/admin/manage-users>,
  <https://firebase.google.com/docs/auth/admin/manage-sessions>

## Follow-up / approval notes

The provider choice, explicit provisioning, sign-in methods and hybrid
revocation policy are owner-approved (2026-12-08) and not reopened. Remaining
follow-ups are the display-name collection point, session/refresh handling in
the web client, and the Clerk-to-Firebase migration plan.
