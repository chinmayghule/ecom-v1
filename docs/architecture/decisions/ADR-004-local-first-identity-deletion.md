# ADR-004: Local-First Identity Deletion and Provider Cleanup

- **Status:** Confirmed workflow, deletion-record model and orphan-identity policy (owner, 2026-12-08); Proposed implementation
- **Date:** 2026-12-05 (corrected 2026-12-06; owner decisions 2026-12-08)
- **Decision owner:** project owner (workflow) / architecture baseline (implementation)

## Context

Firebase deletion and a PostgreSQL commit cannot be atomic. A copied Firebase ID
token stays signature-valid until it expires even after the provider user is
deleted, because default `verifyIdToken` does not check revocation. The owner
previously chose a keyed-permanent-tombstone-local-first shape. On 2026-12-08 the
owner resolved that there is **no permanent HMAC tombstone**: the local
pending-deletion record and the provider UID are retained only until Firebase
deletion is confirmed, then the retained UID is cleared, with no email-based
identity reconnection.

`docs/identity/account-deletion.md` documents the current Clerk implementation
(states `CLOSURE_REQUESTED`, `CLOSURE_ACCEPTED`, `ANONYMIZED`; `clerk_subject`;
`TOMBSTONE_SECRET`) as evidence, not as the target.

## Decision

Confirmed workflow:

1. **Deny locally first.** In a PostgreSQL transaction, immediately deny local
   access and write a durable pending-deletion marker.
2. **Attempt provider deletion synchronously** outside that transaction, with
   limited retries.
3. **Record durable background work** if synchronous deletion fails.
4. **Crash recovery:** there must be a durable path that finds a pending deletion
   recorded but not yet queued (a crash between the local transaction and
   queueing the background job) and queues or retries it.
5. **Keep access denied** while external deletion is pending.
6. **Do not assume** that a cryptographically valid Firebase ID token proves the
   external identity has not been deleted. The default token-verification
   behaviour and any revocation-check strategy must be documented accurately:
   `verifyIdToken` checks signature, expiry, issuer and audience, and checks
   revocation only when `checkRevoked` is explicitly enabled.
7. **Provider failure never restores local access** and never rolls back the
   local decision. `user-not-found` is success.
8. **Accepted reliability trade-off:** failed Firebase deletion may leave the
   external identity present until the next scheduled processing attempt,
   normally up to approximately 24 hours plus delay, and potentially longer if
   the scheduler, hosting service or provider is unavailable. This is accepted
   for a portfolio project and is not a production-grade guarantee.
9. **Orphan identities (owner, 2026-12-08, M7 resolved):** Firebase identities
   that never completed local account provisioning are allowed to remain; there
   is no automatic orphan-identity sweep or deletion. Such a user can still
   delete their identity through an authenticated deletion path (for example
   `DELETE /api/v1/me/identity`) that writes the local pending-deletion record
   and deletes the provider user. Provider failure never restores access, and
   `user-not-found` is success.

Proposed implementation (needs owner approval):

- The local transaction writes a deletion marker on the identity/account
  records and enqueues (or makes recoverable) the provider-deletion work.
- The synchronous provider attempt is bounded; on failure the durable job is
  responsible for retry with capped backoff and jitter.
- The job payload carries `identity_id` only, never the raw Firebase UID,
  email or provider subject.
- `firebase_uid` is retained while provider deletion is pending and cleared
  after provider deletion is confirmed.
- **Deletion-record model (owner, 2026-12-08, U-18 resolved):** explicit,
  fail-closed provisioning (see [ADR-001](ADR-001-firebase-authentication.md))
  with:
  - UID uniqueness and transaction/race safety;
  - a deleted local identity with pending external deletion never
    re-provisioned;
  - fail-closed provider verification;
  - the retained UID cleared after external deletion is confirmed.
  There is **no permanent HMAC tombstone**. The retained local record is a
  temporary pending-deletion record, not a permanent pseudonymous tombstone, and
  it lasts only while provider deletion is outstanding. No email-based identity
  reconnection is permitted.

## Alternatives considered

- **Provider-first deletion then local commit:** rejected; a crash between the
  two leaves a live local account with no provider identity, and a stale token
  can still reach local state.
- **Synchronous dual-write (provider call inside the DB transaction):** rejected;
  holds a transaction open across a network call, cannot roll back the provider,
  and couples availability.
- **Background-only deletion:** rejected as the only path; it leaves a longer
  window where the external identity remains. A bounded synchronous attempt
  reduces that window.
- **Firestore for deletion markers/tombstones:** rejected; Firestore is not used
  and would create a second application database with dual-write.

## Consequences and trade-offs

- A window exists where local access is denied but the provider user still
  exists; the local guard, not Firebase, closes that window.
- With no permanent HMAC tombstone, there is no immutable tombstone secret to
  rotate; the pending-deletion record plus explicit provisioning must still
  prevent re-provisioning a deleted subject while external deletion is pending.
- The pending-deletion record is cleared after confirmed deletion. Legal
  retention (U-03) is resolved (owner, 2026-12-08): this is a personal
  portfolio project, not a commercial product, so no jurisdiction-specific
  legal-retention policy or legal-compliance implementation is required; no
  jurisdiction or retention period is invented.
- Provider deletion is eventually consistent; the accepted worst case is
  roughly a day or longer.
- A Firebase identity that never provisioned locally may persist indefinitely.
  The authenticated deletion path is the only removal route; there is no
  automatic sweep, and deleting it still writes the local pending-deletion
  record first.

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

- Owner approval for the retry/dead-letter policy and the audit event set.
- The provisioning, deletion-record and orphan-identity policies are
  owner-approved (2026-12-08; U-18 and M7). Legal retention (U-03) is resolved
  (owner, 2026-12-08): personal portfolio project, so no jurisdiction-specific
  legal-retention policy or legal-compliance implementation is required.
- The local-first, no-email-reconnection, fail-closed and no-automatic-sweep
  rules are confirmed and not reopened.
