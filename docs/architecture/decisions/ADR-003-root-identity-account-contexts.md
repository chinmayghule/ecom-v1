# ADR-003: Root Identity with Separate Customer and Merchant Account Contexts

- **Status:** Confirmed
- **Date:** 2026-12-05
- **Decision owner:** project owner

## Context

Phase 1 models one `User` row with additive `UserCapability` rows
(`CUSTOMER`, `MERCHANT`, `ADMIN`) in `apps/api/prisma/schema.prisma`. That makes a
person's customer and merchant activity facets of one record, with no separate
account IDs, lifecycle or closure boundary. The owner has confirmed a different
target: one root identity may own a Customer Account, a Merchant Account, or
both, as separate account contexts (`docs/architecture/README.md`).

This matters for closure: closing a customer context must not silently destroy a
merchant context, and vice versa.

## Decision

- **Confirmed:** There is one root `Identity` (keyed by `firebase_uid`).
- **Confirmed:** `CustomerAccount` and `MerchantAccount` are separate contexts
  with **separate account IDs** (UUIDs), not separate credentials.
- **Confirmed:** An identity has at most one `ACTIVE` Customer Account and at
  most one `ACTIVE` Merchant Account, enforced by partial unique indexes on the
  active status.
- **Confirmed:** Closed contexts are retained as records. A **new context gets a
  new ID**; a closed context is never reopened.
- **Confirmed:** Closing one context does not delete the root identity while
  another context remains. Closing the **final** context deletes the root
  Firebase identity (see [ADR-004](ADR-004-local-first-identity-deletion.md)).
- **Confirmed:** Administrators are a separate category with no `Identity` link
  (see [ADR-002](ADR-002-separate-admin-firebase-project.md)).
- **Proposed:** Account context type is `CUSTOMER` or `MERCHANT`; lifecycle
  status is `ACTIVE` or `CLOSED`, with closure preconditions per
  `docs/architecture/README.md` (customer: no outstanding orders; merchant: no
  `ACTIVE` Store and no outstanding seller obligations).

## Alternatives considered

- **Single `users` table plus roles (current Phase 1):** simplest, but cannot
  express independent closure, separate IDs, or "final context deletes root"
  without overloading one row's lifecycle.
- **Separate logins per context:** rejected; forces a person to hold two
  credentials for one identity and contradicts "not separate credentials".
- **One account with a type enum:** rejected; a person can legitimately be both
  customer and merchant, and a type field cannot represent two concurrent
  contexts.
- **Separate root identities per context:** rejected; loses the shared identity
  and the "final context" deletion rule.

## Consequences and trade-offs

- More tables and joins (`Identity`, `CustomerAccount`, `MerchantAccount`) than a
  single users+roles model.
- Partial unique indexes encode the "one active context" invariant in the
  database, not only in application code.
- Order and store references point at stable account IDs that survive closure,
  preserving history.
- The Phase 1 `User`/`UserCapability`/`Store.ownerUserId` model must migrate.
- A person with both contexts needs explicit UI affordances (storefront plus
  "Open merchant workspace"), per `flow-registration-login.mmd`.

## Evidence

- `docs/architecture/README.md` (confirmed direction; key invariants)
- `docs/architecture/diagrams/identity-lifecycle.mmd`
- `docs/architecture/diagrams/erd.mmd`
- `apps/api/prisma/schema.prisma` (`User`, `UserCapability`, `Store.ownerUserId`)
- `.planning/REQUIREMENTS.md` (AUTH-*, MERC-*)
- `.planning/PROJECT.md` (three user groups; a person may be customer then merchant)

## Follow-up / approval required

None for the model itself; it is confirmed. Migration sequencing and the exact
status enums are implementation details to be planned in the conformity audit and
downstream phases.
