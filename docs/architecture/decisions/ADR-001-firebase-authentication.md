# ADR-001: Firebase Authentication as Identity Provider

- **Status:** Confirmed for provider; Proposed for integration details
- **Date:** 2026-12-05
- **Decision owner:** project owner (provider) / architecture baseline (integration details)

## Context

Phase 1 shipped Clerk as the identity provider: `apps/api/package.json` depends on
`@clerk/backend`, `apps/api/prisma/schema.prisma` stores `users.clerk_subject`, and
`docs/identity/clerk-integration.md` documents the Clerk contract. The owner has
since confirmed a different direction. The architecture brief
(`docs/architecture/README.md`) records that Firebase Authentication is the
target identity provider, PostgreSQL is the sole application database, and
Firestore is not used.

The application still needs a local source of truth for authorization. A
signature-valid Firebase ID token proves the provider authenticated the caller;
it does not prove the caller is still allowed to act in this application.

## Decision

- **Confirmed:** Firebase Authentication is the identity provider, starting with
  email/password. PostgreSQL is the only primary application database; there is
  no Firestore and no dual-write between application databases.
- **Confirmed:** Application authorization is decided from local PostgreSQL
  state, not from Firebase claims. Every authenticated request verifies the ID
  token, then loads local identity/account state and denies if it is deleted,
  suspended, tombstoned or lacks the required context.
- **Proposed:** The API verifies tokens with the Firebase Admin SDK
  (`verifyIdToken`, checking signature, expiry, issuer and audience) against the
  Firebase project that issued them. See
  [ADR-002](ADR-002-separate-admin-firebase-project.md) for the second project.
- **Proposed:** Provisioning happens on the first authenticated request
  (`GET /me` or equivalent): create the local `Identity` keyed by
  `firebase_uid`. No public webhook endpoint is used, preserving the Phase 1
  AUTH-04 approach.
- **Proposed:** Firebase does not enforce the product's required display name.
  The application collects and validates it during app-level account creation
  (first request or customer/merchant onboarding), stored locally.
- **Proposed:** `firebase_uid` is the only external identity key. Email is a
  mutable profile attribute and is never used as an identity key.

## Alternatives considered

- **Clerk (current Phase 1 implementation):** working today, but superseded by
  the owner's confirmed Firebase direction (discrepancy D1).
- **Custom credential store / self-issued JWTs:** rejected; re-implements
  password, verification and session security the provider already owns.
- **Supabase Auth or Auth0:** viable providers, but not the confirmed choice and
  would still need the same local-authorization layer.

## Consequences and trade-offs

- The identity schema must move from `clerk_subject` to `firebase_uid`; this is a
  migration concern for the conformity audit, not done here.
- Firebase ID tokens remain valid until expiry after a provider-side deletion;
  local denial (tombstone + guard) is what makes revocation immediate. This is
  why [ADR-004](ADR-004-local-first-identity-deletion.md) exists.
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
  <https://firebase.google.com/docs/auth/admin/manage-users>

## Follow-up / approval required

Owner approval is needed for the integration details: token-verification
configuration, first-request provisioning flow, display-name collection point,
session/refresh handling in the web client, and the Clerk-to-Firebase migration
plan. The provider choice itself is not reopened.
