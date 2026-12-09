# Account Deletion and Merchant Closure

> **Current behaviour (Phase 1.2, Firebase).** This document describes the
> shipped model. The Phase 1 Clerk-era contract — staged merchant closure, a
> permanent keyed HMAC tombstone and Clerk provider revocation — is historical
> only and is **not** followed. There is no permanent tombstone and no
> environment secret is used to deny a deleted account: local denial comes from
> the lifecycle state and the temporary pending-deletion record (ADR-004,
> ADR-012). Obligation-aware context-level closure for stores/merchants remains
> later-phase work (Phases 2–3); this phase ships identity deletion only.

## Lifecycle

```
ACTIVE ──delete request (local transaction)──> DELETION_PENDING
                                                     │ provider deletion confirmed
                                                     │ (or user-not-found)
                                                     v
                                                 ANONYMIZED
```

Verified-but-never-provisioned ("orphan") identities take the same path: a
minimal placeholder local user (Firebase UID only, no profile) is created in
`DELETION_PENDING` by the same transaction, so there is no separate orphan
code path and **no automatic orphan deletion** outside a signed-in owner's
request.

## Order of operations (local-first)

1. **Service-entry re-verification.** Before any transaction, the bearer token
   is re-verified with revoked-check (`checkRevoked`) and the Firebase user is
   confirmed to exist. Revoked/invalid → `401`; provider unavailable → `503`
   fail-closed. A failed pre-check writes nothing.
2. **One local transaction denies access first.** The user becomes
   `DELETION_PENDING`, `email`/`displayName` are cleared locally, and a
   `PendingDeletion` row keyed by the **local user id only** is upserted.
   `firebase_uid` is retained at this stage so the provider call and the sweep
   can still address the Firebase user.
3. **Exactly one synchronous provider attempt** (outside the transaction):
   - Success, or **user-not-found treated as success**, finalizes the deletion:
     the user becomes `ANONYMIZED`, `firebase_uid` is cleared, the pending row
     is removed, and any legacy `ADMIN` capability row is dropped — one
     transaction. Response: **204** (no body).
   - Any other provider failure records the attempt (count, sanitized error
     class, next attempt time) against the pending row. Response: **202**
     with code `DELETION_PENDING`. The local denial stands; a provider failure
     **never** rolls back, restores `ACTIVE`, or restores the profile.

The `DELETION_PENDING`/`ANONYMIZED` states are denied by the global guard
(`401`) before any provisioning or profile branch, so a copied token can never
re-provision over a pending or completed deletion. Repeat delete calls on a
`DELETION_PENDING` identity are safe: the pending upsert never duplicates the
row.

## Pending-deletion sweep

- An in-process sweep runs every **60 seconds** (single-flight, unref'd
  interval; also drained once at bootstrap), claiming due `PendingDeletion`
  rows by lease.
- Failed attempts retry with capped exponential backoff (60s base, doubling,
  capped) plus up to +25% jitter; only a sanitized stable error class is
  stored — never a provider message, UID, email, token or secret.
- On confirmed provider deletion or user-not-found the sweep finalizes exactly
  as the synchronous path does (`ANONYMIZED`, UID cleared, pending row removed).
- Until confirmation, `firebase_uid` remains on the `DELETION_PENDING` row;
  it is cleared only when provider deletion is confirmed — there is no other
  retention of the UID and no permanent marker left behind.

## Responses

| Status | `code` | Meaning |
|---|---|---|
| 204 | — (no body) | Local anonymization committed and provider deletion confirmed (or user-not-found) in the one synchronous attempt |
| 202 | `DELETION_PENDING` | Local denial committed; provider deletion pending and will be retried by the sweep |
| 401 | — | Token invalid/revoked, or the local identity is `DELETION_PENDING`/`ANONYMIZED` |
| 503 | `SERVICE_UNAVAILABLE` | Revoked-check unavailable at service entry; nothing was written |

Responses carry only a stable `code` and a non-sensitive `lifecycleStatus`.

## Anonymized and retained fields

Finalization sets `email` and `display_name` to `NULL` and clears
`firebase_uid`. No user, store, merchant or order row is deleted and there is
no cascade. Retained for referential/audit integrity: the stable local `id`,
`lifecycle_status`, store `owner_user_id`, order `buyer_user_id`/`store_id`,
and the append-only non-PII `lifecycle_events` trail. `NULL` profile fields
mean "anonymized", never "unknown".

## Historical note

The Phase 1 design (permanent keyed tombstone in the anonymization
transaction, up to three synchronous Clerk revocation attempts, `409` on
failure, staged `CLOSURE_REQUESTED`/`CLOSURE_ACCEPTED` user states) was
superseded 2026-12-08 (U-18) and removed by Phase 1.2. It is retained in git
history and in Phase 1 planning records as evidence only. No legal retention
period is invented by this document; if a legal requirement arises it must be
recorded as an owner decision before any behaviour is added.
