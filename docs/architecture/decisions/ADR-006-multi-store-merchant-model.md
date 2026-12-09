# ADR-006: Merchant Account Owns Many Stores

- **Status:** Confirmed (multi-store); Proposed (no staff/membership roles)
- **Date:** 2026-12-05
- **Decision owner:** project owner (multi-store) / architecture baseline (no-staff)

## Context

Phase 1 has `Store.ownerUserId` pointing directly at a `User`
(`apps/api/prisma/schema.prisma`), with no merchant-account layer. Requirements
`MERC-01`/`MERC-02` are worded for a single store per merchant ("their store").
The owner has confirmed that a Merchant Account may own multiple Stores
(`docs/architecture/README.md`, discrepancy D2), which supersedes that wording.

## Decision

- **Confirmed:** A `MerchantAccount` owns **many** `Store` rows.
- **Confirmed:** A Store is `ACTIVE`, `PAUSED` or `CLOSED`; `CLOSED` is
  irreversible. A Merchant Account cannot close until every Store is `CLOSED`
  and no outstanding seller obligation exists (see
  [ADR-007](ADR-007-store-lifecycle-closure.md)).
- **Confirmed:** Store-scoped authorization is by ownership through the
  Merchant Account. Every merchant-owned query is filtered by
  `merchant_account_id`; a foreign resource is a non-disclosing 404.
- **Proposed:** No staff or membership roles. One Merchant Account equals one
  owner identity; do not add invitations, roles or multi-user access unless a
  requirement demands it.
- **Proposed:** One merchant workspace with a **store switcher**, and
  per-store dashboards and order views.
- **Confirmed:** Shopping is per Store: one persistent cart per Customer Account
  per Store, and each checkout creates one independent Order for that Store.
  There is no combined multi-Store checkout and no cross-merchant order
  splitting (see [ADR-009](ADR-009-cart-no-reservation-atomic-stock.md)).

## Alternatives considered

- **One store per merchant:** rejected by the confirmed multi-store decision;
  would force a merchant to hold multiple accounts to run multiple stores.
- **Staff/membership roles (multi-user per store):** postponed; adds invite,
  role and permission complexity with no confirmed requirement.
- **Separate merchant logins per store:** rejected; credentials belong to the
  root identity, and a merchant context is one account owning many stores.

## Consequences and trade-offs

- The schema adds a Merchant Account layer and moves ownership from
  `Store.ownerUserId` to `Store.merchantAccountId`; a migration concern for the
  audit, not done here.
- Per-store carts and orders keep each Store's payment and fulfilment lifecycle
  independent; the cost is that a customer shopping across Stores checks out
  once per Store and pays shipping per Store order.
- The store switcher is a UI concern; authorization stays server-side and
  per-store.
- Requirement text (`MERC-01`, `MERC-02`) should be updated to multi-store
  wording after owner approval; it is currently stale, not wrong in intent.
- Current Phase 1 has one `Order.storeId`; the target also keeps one Store per
  order, but adds per-Store carts and a Merchant Account layer (discrepancy D7).

## Evidence

- `docs/architecture/README.md` (confirmed direction; D2, D7)
- `docs/architecture/diagrams/erd.mmd`, `store-lifecycle.mmd`
- `apps/api/prisma/schema.prisma` (`Store.ownerUserId`, `Order.storeId`)
- `.planning/REQUIREMENTS.md` (`MERC-01`..`MERC-08`)
- `.planning/PROJECT.md` (merchants self-onboard and run their own store)

## Follow-up / approval required

Owner approval for the no-staff/membership-role policy and the workspace/store-
switcher UX. The multi-store ownership model is confirmed; requirement wording
and the order-splitting migration await the conformity audit.
