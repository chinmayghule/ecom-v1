# ADR-004: Local-First Identity Deletion with Keyed Tombstone

- **Status:** Confirmed rules; Proposed implementation
- **Date:** 2026-12-05
- **Decision owner:** project owner (rules) / architecture baseline (implementation)

## Context

Firebase deletion and a PostgreSQL commit cannot be atomic. A copied Firebase ID
token stays signature-valid until it expires even after the provider user is
deleted. The owner's 2026-11-17 resolutions, recorded in `.planning/PROJECT.md`,
chose a **keyed-permanent-tombstone-local-first** lifecycle with fail-closed
provider revocation. `docs/identity/account-deletion.md` documents the current
Clerk implementation of that shape (states `CLOSURE_REQUESTED`, `CLOSURE_ACCEPTED`,
`ANONYMIZED`; `clerk_subject`; `TOMBSTONE_SECRET`).

The target provider is Firebase, so the tombstone must key on the Firebase UID
and the provider call becomes Firebase `deleteUser`.

## Decision

- **Confirmed:** Local authorization denies access immediately on deletion, even
  while an old Firebase token is valid. The local tombstone is authoritative.
- **Confirmed:** Re-registration after deletion is a new lifecycle with a new
  Firebase UID, and is never reconnected by email.
- **Proposed:** In one transaction: mark the identity `DELETED`, write an HMAC
  tombstone (`identity_tombstones.subject_digest` = HMAC-SHA256 of the Firebase
  UID with a server-side secret), delete or anonymize the data the rules allow
  (customer profile and addresses; order delivery-address snapshots preserved),
  and enqueue a `FIREBASE_DELETE_IDENTITY` job.
- **Proposed:** The provider call runs **after commit**, driven by the durable
  `jobs` table (`FOR UPDATE SKIP LOCKED`, lease, idempotent completion).
- **Proposed:** Firebase `user-not-found` is treated as success. Transient errors
  are retried with capped exponential backoff and jitter, then dead-lettered and
  surfaced. A provider failure never restores local access.
- **Proposed:** After provider success, clear the identity's `firebase_uid`
  (retain the non-PII local ID and audit trail).
- **Proposed:** The global auth guard checks the tombstone digest before
  provisioning, so a stale token cannot recreate a local identity. Check and
  insert are atomic (one transaction guarded by `NOT EXISTS` on the digest, or a
  digest-scoped advisory lock); there is no check-then-insert window.
- **Proposed:** `firebase_uid` is retained until the provider deletion job
  succeeds and then cleared; the local email is cleared at the deletion
  transaction. The job payload carries `identity_id` only.

## Alternatives considered

- **Provider-first deletion then local commit:** rejected; a crash between the
  two leaves a live local account with no provider identity, and a stale token
  can still reach local state.
- **Synchronous dual-write (provider call inside the DB transaction):** rejected;
  holds a transaction open across a network call, cannot roll back the provider,
  and couples availability.
- **Firestore for tombstones:** rejected; Firestore is not used and would create
  a second application database with dual-write.

## Consequences and trade-offs

- A window exists where the tombstone exists locally but the provider user still
  exists; the local guard, not Firebase, closes that window.
- The tombstone secret is immutable key material: rotating or losing it
  invalidates every stored digest, so rotation needs a key-version migration that
  re-hashes existing tombstones. Never rotate in place.
- Tombstones are permanent and unreadable for identification.
- The job table must be reliable; provider deletion is eventually consistent.
- The current Clerk implementation (`clerk_subject`, Clerk SDK) is evidence for
  the shape, not the target, and must be migrated.

## Evidence

- `docs/identity/account-deletion.md`
- `docs/architecture/README.md` (confirmed deletion invariants; D4)
- `docs/architecture/diagrams/flow-account-closure.mmd`,
  `flow-background-jobs.mmd`, `identity-lifecycle.mmd`
- `apps/api/prisma/schema.prisma` (`IdentityTombstone`, `LifecycleEvent`)
- `.planning/PROJECT.md` (owner resolutions 2026-11-17)
- Firebase: <https://firebase.google.com/docs/auth/admin/manage-users>,
  <https://firebase.google.com/docs/auth/admin/manage-sessions>

## Follow-up / approval required

Owner approval for the implementation details: job retry/dead-letter policy,
tombstone secret management and rotation procedure, and the audit event set.
The `firebase_uid` timing is fixed by the retention rule (retained until
provider success, then cleared), not reopened. The local-first and
no-email-reconnection rules are confirmed and not reopened.
