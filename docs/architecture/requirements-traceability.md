# Requirements Traceability (Stage 1 baseline)

This matrix maps the v1 requirements in `.planning/REQUIREMENTS.md` to the target architecture. It is a design trace, not evidence that the current implementation conforms. The Phase 1 conformity audit is Workstream A of Phase 1.2 (Baseline Reconciliation & Firebase Migration).

Status legend: **Covered** = the target design addresses it; **Translated** = the confirmed architecture changes the original wording; **Deferred** = not in Stage 1.

| Requirement group | Target design | Status / notes |
|---|---|---|
| AUTH-01 registration with email + required display name | Firebase email/password; display name required at context creation, non-blank 1–80 characters; email verification is required before protected account usage, with public browsing available (owner, 2026-12-08) | Covered; Clerk wording translated to the Firebase target (design trace, not the current implementation) |
| AUTH-02 persistent sign-in | Firebase client SDK refresh tokens; API verifies ID tokens; no app session cookie by default | Covered |
| AUTH-03 sign-out | Firebase client sign-out; server stateless; optional refresh-token revocation | Covered |
| AUTH-04 first sign-in provisions local identity | Explicit local provisioning per the baseline: the provisioning flow verifies the token and creates `identities` only; the requested context is created by the explicit onboarding action. `/me` does not auto-provision. No webhook. M7 resolved (2026-12-08): orphan Firebase identities may remain, there is no automatic orphan deletion, and an authenticated deletion path exists for users who never completed provisioning | Translated (confirmed decision); the confirmed design rejects automatic provisioning in favour of explicit fail-closed provisioning, so this is not Covered as originally worded. No Firestore/dual-write (U-18 resolved, 2026-12-08) |
| AUTH-05 admin by email allowlist | Superseded: one Firebase project, a separate administrator Firebase user record plus local `AdminAccount` authority; no email allowlist and no claims authority | Translated (confirmed decision) |
| AUTH-06 account deletion | Customer/Merchant context closure; root identity deletion when final context closes; local-first temporary pending-deletion record (no permanent HMAC tombstone; U-18 resolved, 2026-12-08); order snapshots retained; an authenticated deletion path covers users who never completed provisioning (M7 resolved, 2026-12-08) | Translated (confirmed context model) |
| CATL-01..07 storefront, detail, search, filter, sort, availability, static pages | Public catalogue reads only `ACTIVE` products in `ACTIVE` stores; basic text match; admin categories; server-derived availability; static terms/privacy pages are frontend deliverables; a public Image Credits page is required (owner, 2026-12-08) | Covered; fuzzy search deferred; terms/privacy content owner TBD |
| CATL-08 unpublish/out-of-stock not purchasable | Checkout revalidates product/store/inventory in T1; conditional decrement | Covered |
| CART-01..03 authenticated cart, update/remove, persistence | Per-Store cart keyed by Customer Account: exactly one persistent cart per (`customer_account_id`, `store_id`); no guest cart | Covered |
| CART-04 current price/availability, no reservation | Cart reads current server price/availability; no stock hold until checkout; stale items flagged | Covered |
| CHCK-01 backend totals, ₹40 shipping, free ≥₹500, paise | Order totals computed server-side per Store order; integer paise; shipping rule in one pricing function; ₹40 flat per Store order, free when that order's subtotal ≥ 50000 paise (inclusive) | Covered; add a boundary test at exactly 50000 paise |
| CHCK-02 atomic stock decrement | T1 conditional `UPDATE ... WHERE quantity_on_hand >= n`; deterministic product order; rollback on any shortfall | Covered |
| CHCK-03 four mock scenarios | Deterministic mock adapter with success, known failure, lost response, pre-dispatch unavailability; simulation labelled. U-07 resolved (2026-12-08): a proven failure is distinct from `UNKNOWN`; only a proven failure releases inventory; an ambiguous outcome keeps the hold; pre-dispatch non-delivery must be proven by the adapter (ADR-010) | Covered |
| CHCK-04 unknown outcome distinct + inquiry | `UNKNOWN` attempt; order stays `PENDING_PAYMENT`; stock held; inquiry/read-repair + scheduled reconciliation. U-15 resolved (2026-12-08): evidence standard and customer/merchant/admin messaging are in ADR-010; inquiry is capped at six attempts or 24 hours, then audited manual review | Covered |
| CHCK-05 same idempotency key reuses attempt | Idempotency scoped per customer (`checkout:<customer_account_id>`) and order; attempt/refund keys are not global; replay returns original; different request hash rejected. Checkout placement uses a DB-backed expiring lease (M6): one placement per Customer across Stores; `UNKNOWN` does not retain it (ADR-009) | Covered |
| CHCK-06 confirmed failure restocks | Guarded `PENDING → FAILED` transition + restock in the same T2 transaction | Covered |
| CHCK-07 paid cancellation refund | Refund ledger + job; one live/succeeded refund per Store order (full-order amount); order stays `PAID` until refund succeeds, then `CANCELLED` only if that order has not shipped; if it has shipped, refund success sets `refund_review_required` and does not cancel or restock; pending/unknown refund blocks shipment; `UNKNOWN` refund retries and never restocks | Covered; proposed detail |
| ORDR-01 confirmation | Per-Store Order response after its payment terminal state; `PAID` confirmation page | Covered |
| ORDR-02 history | Orders scoped by `customer_account_id`; each Store order listed independently | Covered |
| ORDR-03 purchase-time snapshots | `order_items` purchase-time line snapshots (product title, unit price) + `orders.store_id`/`store_name_snapshot` + shipping-address snapshot on the order | Covered |
| ORDR-04 cancel until shipped | Cancellation only before that Store order ships; unpaid cancellation only when no live/unknown attempt; paid cancellation via refund; shipped/delivered rejected; `SHIPPED` remains an outstanding obligation for customer closure until delivered or cancelled (ADR-019) | Covered; proposed detail |
| ORDR-05 backend state machine | Enum + guarded transitions + service rules per Store order; invalid transitions 409. U-05 resolved (2026-12-08): the system/simulated carrier confirms delivery; a customer may confirm receipt or report an issue; admin corrections need evidence and audit; the merchant cannot self-declare delivery (ADR-019) | Covered |
| GALL-01..05 admin gallery CRUD, filters, ~200 seed | `gallery_assets`; admin-only validated HTTPS URLs with alt/source/creator/licence/attribution; CRUD includes **hard DELETE**, not archive (GALL-03): the record is removed with an audit record, deletion is not prevented because products reference the asset, and deleted assets leave the picker; a "no image found" fallback is rendered; seed script | Covered |
| GALL-06..07 merchant selects gallery images, multiple per product | `product_images` references gallery assets; new assignments require an existing asset; no uploads/arbitrary URLs; ordered, max 8 per product; selected thumbnail | Covered |
| GALL-08 deleted image behaviour | A deleted image may be unavailable: existing products attempt the old URL and render the "no image found" fallback if it fails; the deleted asset cannot be newly assigned; there is no automatic reassignment | Covered |
| MERC-01 self-onboard | Customer creates Merchant Account, then Store(s); no approval | Translated to multi-store |
| MERC-02 store profile | Store profile fields; merchant owns multiple stores | Translated to multi-store |
| MERC-03..05 products, publish/archive, inventory | Product CRUD scoped to store; DRAFT/ACTIVE/ARCHIVED; inventory row; gallery-only images | Covered |
| MERC-06..07 merchant sees only own orders, marks shipped | One independent Order per Store checkout; `orders.store_id` and merchant-scoped queries; per-order shipment transition | Covered; per-Store order model |
| MERC-08 no cross-merchant access | Ownership predicate on every merchant query; foreign resource 404 | Covered |
| ADMN-01..02 view/manage users, merchants/stores | U-06 resolved (2026-12-08) to the minimum operational scope: account/identity visibility and session revocation; merchant/store/obligation visibility; product takedown; category management; image-gallery management; order/payment/job visibility; audit history. No broad arbitrary state overrides and no additional admin powers (ADR-002) | Covered |
| ADMN-03 categories | Admin CRUD categories; single source | Covered |
| ADMN-04 product takedown | Admin `takedown` flag distinct from merchant archive; takedown makes the product unavailable for **new purchases and listing only**; existing orders keep their purchase-time snapshots and remain fulfilable/refundable; audit | Covered |
| ADMN-05 order operations | Admin view all orders; order/payment/job visibility; evidence-backed, audited delivery corrections (U-05/U-15); plus the owner-requested background-processes dashboard with trigger history, queue health, manual trigger, job detail and audited retry (ADR-011). No broad arbitrary state overrides | Covered |
| ADMN-06 privileged and distinguishable | Same Firebase project with separate administrator Firebase user records; local `AdminAccount` authority; route guard; audit actor | Covered |
| OPS-01 server-side validation/authz/ownership | Global validation, authn guard, capability/ownership guards; frontend not a boundary | Covered |
| OPS-02 OpenAPI single source + generated client | NestJS OpenAPI document; generated client in web; drift check in CI | Covered |
| OPS-03 Pino + health | Existing Phase 1 logging/health retained | Covered (existing) |
| OPS-04 automated tests | Vitest/Supertest/React Testing Library/Playwright; payment and closure tests | Covered by later phases |
| OPS-05 Docker/Compose + GitHub Actions | Local Docker PostgreSQL (U-11 resolved: Docker for local dev/testing, Neon for deployed data); CI on GitHub Actions free tier | Covered |
| OPS-06 zero-spend deployment | Render Free is the owner-approved API host; Vercel Hobby web, Neon Free DB; cron-job.org scheduler with two daily best-effort requests (the second 2–5 minutes after the first); local fallback. Backups/DR are explicitly out of scope and data loss is accepted (U-14, ADR-013) | Covered (owner-approved) |
| OPS-07 seed/demo + walkthrough | Deterministic seed incl. ~200 gallery assets; reviewer walkthrough | Covered by later phases |
| OPS-08 Starlight docs | Docs site covers setup, architecture, API, decisions | Covered by later phases |
| OPS-09 mock labelled, no card data | Mock adapter stores no card data; UI labels simulation | Covered |

> **Implementation status (2026-12-09):** AUTH-01..06 are architecture-approved but **not implemented against Firebase**. The Phase 1 Clerk implementation is historical evidence only; delivery is **pending Phase 1.2 (Baseline Reconciliation & Firebase Migration)**. This table traces the target design, not current conformity.

## Architecture requirements and cross-cutting decisions

These owner-confirmed requirements were added or changed on 2026-12-08. Where a v1 requirement ID exists it is referenced; where none exists, none is invented.

| Architecture requirement | Target design | Status / notes |
|---|---|---|
| In-app notification module (Customers, Merchants, Admins) | In-app only: no email, SMS, push or third-party delivery provider; Firebase authentication emails are the only email. Persistent, with unread/read state, history and deep links; server-derived recipients; deduplicated creation; retention is a 30-day default, admin-configurable 1–365 at runtime, persisted in `system_settings` and audited, with a purge job. Inbox routes: `/notifications` (storefront, merchant), `/admin/notifications` (admin) | Covered; owner requirement 2026-12-08, retention/routes 2026-12-09; tracked as NOTIF-01..05 (backend Phase 3.1; inbox presentation Phase 5/6); see ADR-018 and notifications.md |
| Checkout placement concurrency | `POST /api/v1/checkout` with `storeId` + an idempotency key; customer identity only from the verified session; one placement per Customer across Stores; DB-backed expiring lease; `UNKNOWN` does not retain it | Covered; ADR-009 / M6 |
| Versioning policy | Independent backend/frontend SemVer; `/api/v1` URL contract; Prisma migration history as the schema version; Git release tags; no project-wide counter | Covered; ADR-017 |
| Store closure verification | Exact Store-name entry, explicit consequence-acknowledgement checkboxes and recent Firebase re-authentication, validated server-side and audited; no email OTP | Covered requirement; U-19 resolved 2026-12-09 |
| Admin background-processes dashboard | Trigger history, queue health, manual trigger, job detail and audited retry; payloads redacted | Covered; ADR-011 |
| Backups / disaster recovery | Explicitly out of scope; data loss accepted for this zero-spend portfolio project; production backup/DR guidance is informational only | Out of scope; ADR-013 / U-14 |

## ecom-v0 Stage 1 and Stage 2

Stage 1 (Complete Monolith) is the mandatory baseline represented above.

Stage 2 (Hardened Monolith) is also **mandatory** (`master-document.md` §3). It is not implemented or measured by this baseline; this table is the design trace only.

| Stage 2 item | Target design | Status / notes |
|---|---|---|
| Synthetic data at scale | Deterministic seed expanded to a reference target of ~50,000 products / 10,000 users | **Not implemented.** The figure is a reference target to evaluate, not an acceptance criterion (`master-document.md:100`). |
| Reproducible load tests | k6 scenarios for browse, search, cart, checkout success, checkout known failure, checkout `UNKNOWN` and concurrent last-unit checkout | **Not implemented.** Scenarios must be repeatable against the Docker Compose environment. |
| Documented baseline | Record p50/p95/p99 latency, error rate and DB metrics before changes | **Not implemented.** |
| Observability and correlation | Pino structured logs with request/job correlation IDs; Better Stack hosted logs/uptime only if a verified zero-spend cap exists, else local logs | **Not implemented.** Zero-spend conditions in `master-document.md` §4 apply. |
| Evidence-led diagnosis | Query plans, N+1 detection, index and pool pressure from measurements | **Not implemented.** |
| Targeted changes | Only where measurements justify them | **Not implemented.** |
| Repeated tests and before/after evidence | Same workload and environment for baseline and post-change runs | **Not implemented.** |
| Honest reporting | Environment, workload, limitations; synthetic load is not production-capacity proof | **Not implemented.** |

Load-testing must not add microservices, brokers, Kubernetes or paid infrastructure to Stage 1.

## Deliberate exclusions

- Phase 1.1 is deprecated and is not traced.
- Product reviews, email/push/SMS notification delivery and notification preferences, guest checkout, fuzzy search, variants, uploads, merchant approval and enterprise moderation are out of Stage 1. In-app notifications are in scope (owner, 2026-12-08; ADR-018).
- Real payment processing and card data are forbidden.
