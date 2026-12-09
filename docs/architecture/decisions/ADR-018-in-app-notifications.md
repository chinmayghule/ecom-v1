# ADR-018: In-App Notifications for Customers, Merchants and Administrators

- **Status:** Confirmed capability, channel constraint, retention setting and inbox routes (owner, 2026-12-08/09) / Proposed design details
- **Date:** 2026-12-08
- **Decision owner:** project owner (capability, channel constraint) / architecture baseline (design details)

## Context

Meaningful events and state changes already happen without informing the people they affect: an order ships, a payment becomes `UNKNOWN`, a refund needs review, a store is paused or closed by an administrator, a gallery asset that products reference is deleted, or a durable job is dead-lettered. Today the only feedback is the screen that happened to make the request, or an administrator reading logs and the `jobs` table.

The owner requires a robust **in-app** notification module for Customers, Merchants and Administrators (2026-12-08). The constraints are deliberately narrow:

- **In-app only.** No email, SMS, push or third-party notification-delivery provider. The only email in the product is Firebase Authentication's essential mail (address verification, passwordless admin email-link sign-in). Routine events such as order placement must not send email. The existing v2 email requirements `NOTF-01`–`NOTF-03` stay deferred.
- Notifications must be **persistent**, accessible through the UI, and carry **unread/read state, history and links** to the relevant record or screen.
- Creation must be **reliable**, with **no duplicates during retries** and **correct recipients**.
- Notifications must be **meaningful, not noisy**. Not every internal operation deserves one.
- The design must be **proportionate to a personal portfolio project**: no elaborate preference matrix and no extra infrastructure.
- **Recipients are server-derived.** A client-supplied recipient is never trusted.

The application already has a modular-monolith API, a durable PostgreSQL job table woken by cron-job.org ([ADR-011](ADR-011-durable-postgres-job-queue.md)), three separate principals (`CustomerAccount`, `MerchantAccount`, `AdminAccount`), and account-context closure rules ([ADR-012](ADR-012-data-retention-account-closure.md)). Notifications must fit that model rather than adding a broker, a worker service or a provider.

Gallery entries are **deleted, not archived** (owner, 2026-12-08). A deleted image URL may leave product references unavailable; the frontend renders a "no image found" fallback. There is no automatic reassignment, and deletion is not prevented merely because products reference the asset. This makes the merchant-facing gallery-deletion notice a required event, fanned out one row per affected merchant with a count of affected products.

## Decision

### Confirmed constraints

1. **[CONFIRMED]** The notification channel is in-app only. No email, SMS, push, webhook or third-party delivery provider is used for notifications. Firebase Authentication's essential verification and admin sign-in emails are the only emails.
2. **[CONFIRMED]** Notifications are persistent and available in the UI for `CustomerAccount`, `MerchantAccount` and `AdminAccount`, with unread/read state, history and links to the relevant record or screen.
3. **[CONFIRMED]** Creation is reliable, deduplicated on retry, and addressed to server-derived recipients only.
4. **[CONFIRMED]** Only meaningful events are notified. Minor internal operations are not.
5. **[CONFIRMED]** The design stays proportionate: no elaborate preferences and no additional infrastructure.

### Proposed design

6. **[PROPOSED]** A `Notifications` API module owns one `notifications` table, the recipient-scoped read API, read/dismiss state, and the fan-out handler. Business modules call its service; they do not write the table directly. It is not a generic event bus.
7. **[PROPOSED]** Each row is addressed by `(recipient_kind, recipient_id)` where `recipient_kind` is `CUSTOMER`, `MERCHANT` or `ADMIN` and `recipient_id` is the local UUID of the corresponding principal table. `AdminAccount` is a separate principal with no identity link, so admin notifications never resolve through an ordinary identity. There is no polymorphic foreign key; recipient validity is enforced by the service that derives it.
8. **[PROPOSED]** The table carries `type`, `title`, `body`, optional `resource_type`/`resource_id`, `link_path`, `dedupe_key`, `read_at` and `created_at`. A unique constraint on `(recipient_kind, recipient_id, dedupe_key)` makes creation idempotent. There is no per-row `expires_at`: a single global retention setting is the only source of truth. The full shape, retention and matrix are in [`../notifications.md`](../notifications.md).
9. **[PROPOSED]** For small fan-out the notification row is written in the **same transaction** as the business change. For larger fan-out (for example a gallery asset referenced by many merchants, or an all-administrator operational alert) the business transaction writes a durable `NOTIFICATION_FANOUT` job; the worker re-resolves recipients from the database and inserts rows idempotently with `ON CONFLICT DO NOTHING`.
10. **[PROPOSED]** Delivery means the row becomes visible to its recipient through the read API. There is no push. Read state is `UNREAD` (`read_at IS NULL`) → `READ` (`read_at` set once); dismiss deletes the row.
11. **[PROPOSED]** The API exposes principal-scoped REST operations under `/api/v1`: list, unread count, mark one read, mark all read, and optional dismiss. There is no recipient parameter. Administrators use the same endpoints with an admin principal.
12. **[PROPOSED]** Each surface (storefront, merchant workspace, admin console) uses one shared inbox component: unread badge, list/filter, deep links, mark one/all read and dismiss. Stage 1 has no notification preferences beyond read/dismiss.
13. **[PROPOSED]** Notifications are UI/operational state, not business records: they have no foreign keys into business history, are purged under the admin-configurable retention (§14), and are deleted when their account context closes. Audit records remain the durable record of privileged actions.

### Confirmed owner refinements (2026-12-09)

14. **[CONFIRMED owner, 2026-12-09]** Retention is **30 days by default**, **configurable at runtime by an administrator**, and persisted in the database: a single-row `system_settings` table with `notifications_retention_days` seeded to 30, constrained to **1–365**. There is no "never purge" (`0`) value. The admin-only `GET`/`PATCH` settings API is validated, and every change is audited in `audit_events` with the old and new values. The purge job reads the current value (an in-process cache is invalidated on update) and deletes rows where `created_at < now() - retention_days`; `expires_at` is not used, so there is no second source of truth.
15. **[CONFIRMED owner, 2026-12-09]** Inbox routes are `/notifications` on the storefront and merchant surfaces and `/admin/notifications` in the admin console. Exact sub-routes may be finalised in the Phase 5/6 plans.

## Alternatives considered

- **External notification provider, email or push.** Rejected: the owner constrained the channel to in-app; it would add a dependency, cost and personal-data processing, and `NOTF-01`–`NOTF-03` are deferred to v2. Firebase Authentication email is limited to essential authentication mail.
- **Email-only notifications.** Rejected: order and operational events must not generate email, and email cannot carry the required persistent in-app read state.
- **Notification preferences (channels, per-type opt-in/out).** Rejected for Stage 1: `NOTF-03` remains deferred, and a preference matrix is disproportionate. Read and dismiss are the only controls.
- **A generic event bus or message broker.** Rejected: the architecture is a modular monolith, the existing `jobs` table already provides durable asynchronous work, and a broker adds operational cost with no Stage 1 benefit. Modules call a notification service with an explicit event.
- **Trusting a client-supplied recipient or recipient list.** Rejected: it enables cross-tenant delivery and impersonation. Recipients are always derived on the server from the aggregate being changed.
- **Letting the frontend derive notifications by polling domain state.** Rejected: it duplicates business rules in the client, cannot represent one-off events, loses read/dismissed history, and risks showing another principal's data.
- **Keeping notifications forever as business records.** Rejected: they are UI state, would grow without bound, and would retain personal data after context closure. The append-only `audit_events` record is the durable history.
- **Real-time WebSocket/SSE delivery in Stage 1.** Rejected as unnecessary infrastructure: fetching on navigation, focus and after a mutation is sufficient for this product.
- **Notifying every internal state change.** Rejected: creates noise and trains users to ignore the inbox.

## Consequences and trade-offs

- A new table, module, OpenAPI surface and inbox UI on three surfaces are added. The deployment topology does not change and no provider is added.
- Business transactions gain a small write (or a job row). Fan-out must stay bounded; large recipient sets go through the job path so checkout and closure transactions stay short.
- In-app only means users who never sign in do not learn about events. That is accepted under the owner's channel constraint; the inbox is still the authoritative feedback surface.
- Dedupe keys become a compatibility surface. A changed key format can recreate historical notices; keys are therefore derived from stable event, aggregate and state/version values, never random values or timestamps.
- Administrators are a separate principal, so the admin inbox is isolated from customer and merchant inboxes. Operational alerts may need to fan out to every active administrator; dedupe is per recipient and the actor may be excluded.
- Retention is an operational choice, not a legal period: a 30-day default, admin-configurable within 1–365 days and persisted in `system_settings`. No legal retention claim is made, consistent with [ADR-012](ADR-012-data-retention-account-closure.md).
- Cross-document updates are required before the baseline is internally consistent; they are listed in [`../notifications.md`](../notifications.md) §10 and deliberately not made here.

## Evidence

- `docs/architecture/README.md` — principals, per-store orders, admin isolation, durable jobs, zero-spend constraint.
- `docs/architecture/domain-model.md` — `CustomerAccount`, `MerchantAccount`, `AdminAccount`, order ownership, jobs, retention.
- `docs/architecture/system-architecture.md` — principals, web containers, API module boundaries, authorization, trust boundaries and operational constraints.
- `docs/architecture/flows.md` — registration/login, store lifecycle, checkout/payment, account closure and background jobs.
- `docs/architecture/security-reliability.md` — principal resolution, tenant scoping, audit, job reliability.
- `docs/architecture/decisions/ADR-002-admin-identity-isolation.md`, [ADR-003](ADR-003-root-identity-account-contexts.md), [ADR-011](ADR-011-durable-postgres-job-queue.md), [ADR-012](ADR-012-data-retention-account-closure.md).
- `.planning/REQUIREMENTS.md` — `NOTF-01`–`NOTF-03` are v2; transactional email is deferred (owner, 2026-11-16).
- `docs/architecture/requirements-traceability.md` — notifications were previously out of Stage 1; the 2026-12-08 owner requirement adds in-app notifications without reviving email notifications.

## Follow-up / approval required

- **Resolved (owner, 2026-12-09):** retention is a 30-day default, admin-configurable at runtime within 1–365 days, persisted in `system_settings`, and purged on `created_at` (no `expires_at`).
- Confirm the merchant-facing copy and affected-product count for the gallery-deletion notification.
- Confirm whether operational admin alerts go to all active administrators or a narrower role set.
- Complete the cross-document updates listed in [`../notifications.md`](../notifications.md) §10, then add the notification endpoints to the OpenAPI contract and the inbox routes (`/notifications`, `/admin/notifications`) to each web surface.
