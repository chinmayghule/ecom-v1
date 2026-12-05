# Requirements Traceability (Stage 1 baseline)

This matrix maps the v1 requirements in `.planning/REQUIREMENTS.md` to the target architecture. It is a design trace, not evidence that the current implementation conforms. The Phase 1 conformity audit is a separate, owner-approved stage.

Status legend: **Covered** = the target design addresses it; **Translated** = the confirmed architecture changes the original wording; **Deferred** = not in Stage 1.

| Requirement group | Target design | Status / notes |
|---|---|---|
| AUTH-01 registration with email + required display name | Firebase email/password; display name required at context creation, non-blank 1–80 characters; email verification is **[PROPOSED, U-09]**, not stated as required | Covered; Clerk wording translated to Firebase |
| AUTH-02 persistent sign-in | Firebase client SDK refresh tokens; API verifies ID tokens; no app session cookie by default | Covered |
| AUTH-03 sign-out | Firebase client sign-out; server stateless; optional refresh-token revocation | Covered |
| AUTH-04 first sign-in provisions local identity | First authenticated request verifies token and creates `identities` + requested context; no webhook | Covered; no Firestore/dual-write |
| AUTH-05 admin by email allowlist | Superseded: administrators are a separate Firebase project and `admin_accounts`; no allowlist escalation | Translated (confirmed decision) |
| AUTH-06 account deletion | Customer/Merchant context closure; root identity deletion when final context closes; local-first tombstone; order snapshots retained | Translated (confirmed context model) |
| CATL-01..07 storefront, detail, search, filter, sort, availability, static pages | Public catalogue reads only `ACTIVE` products in `ACTIVE` stores; basic text match; admin categories; server-derived availability; static terms/privacy pages are frontend deliverables | Covered; fuzzy search deferred; terms/privacy content owner TBD |
| CATL-08 unpublish/out-of-stock not purchasable | Checkout revalidates product/store/inventory in T1; conditional decrement | Covered |
| CART-01..03 authenticated cart, update/remove, persistence | Server cart keyed by Customer Account; unique cart per customer; no guest cart | Covered |
| CART-04 current price/availability, no reservation | Cart reads current server price/availability; no stock hold until checkout; stale items flagged | Covered |
| CHCK-01 backend totals, ₹40 shipping, free ≥₹500, paise | Order totals computed server-side; integer paise; shipping rule in one pricing function; free when subtotal ≥ 50000 paise (inclusive) | Covered; add a boundary test at exactly 50000 paise |
| CHCK-02 atomic stock decrement | T1 conditional `UPDATE ... WHERE quantity_on_hand >= n`; deterministic product order; rollback on any shortfall | Covered |
| CHCK-03 four mock scenarios | Deterministic mock adapter with success, known failure, lost response, pre-dispatch unavailability; simulation labelled | Covered |
| CHCK-04 unknown outcome distinct + inquiry | `UNKNOWN` attempt; order stays `PENDING_PAYMENT`; stock held; inquiry/read-repair + scheduled reconciliation | Covered |
| CHCK-05 same idempotency key reuses attempt | Idempotency scoped per customer (`checkout:<customer_account_id>`) and order; attempt/refund keys are not global; replay returns original; different request hash rejected | Covered |
| CHCK-06 confirmed failure restocks | Guarded `PENDING → FAILED` transition + restock in the same T2 transaction | Covered |
| CHCK-07 paid cancellation refund | Refund ledger + job; one live/succeeded refund per order (full-order amount); order stays `PAID` until refund succeeds, then `CANCELLED` only when every fulfilment is still `PENDING`; if a fulfilment has shipped, refund success sets `refund_review_required` and does not cancel or restock; pending/unknown refund blocks shipment; `UNKNOWN` refund retries and never restocks | Covered; proposed detail |
| ORDR-01 confirmation | Order response after payment terminal state; `PAID` confirmation page | Covered |
| ORDR-02 history | Orders scoped by `customer_account_id` | Covered |
| ORDR-03 purchase-time snapshots | `order_items` snapshots including `store_name_snapshot` (not only `store_id`) + shipping-address snapshot | Covered |
| ORDR-04 cancel until shipped | Cancellation only before any shipment (every fulfilment `PENDING`); unpaid cancellation only when no live/unknown attempt; paid cancellation via refund; shipped/delivered rejected; `SHIPPED` blocks customer closure until U-05 is resolved | Covered; proposed detail |
| ORDR-05 backend state machine | Enum + guarded transitions + service rules; invalid transitions 409; delivery actor is **[UNRESOLVED U-05]** | Covered; U-05 open |
| GALL-01..05 admin gallery CRUD, filters, ~200 seed | `gallery_assets`; admin-only validated HTTPS URLs; soft deactivate; seed script | Covered |
| GALL-06..07 merchant selects gallery images, multiple per product | `product_images` references active gallery assets; no uploads/arbitrary URLs; ordered many-to-many | Covered |
| GALL-08 deactivated image fallback | Product/cart/order rendering uses placeholder when asset inactive or missing | Covered |
| MERC-01 self-onboard | Customer creates Merchant Account, then Store(s); no approval | Translated to multi-store |
| MERC-02 store profile | Store profile fields; merchant owns multiple stores | Translated to multi-store |
| MERC-03..05 products, publish/archive, inventory | Product CRUD scoped to store; DRAFT/ACTIVE/ARCHIVED; inventory row; gallery-only images | Covered |
| MERC-06..07 merchant sees only own orders, marks shipped | `order_items.store_id` + `order_store_fulfilments`; merchant-scoped queries; shipment transition | Covered; multi-store model proposed |
| MERC-08 no cross-merchant access | Ownership predicate on every merchant query; foreign resource 404 | Covered |
| ADMN-01..02 view/manage users, merchants/stores | Admin console reads all accounts/stores; management scope is an unresolved decision (minimum vs suspension). Proposed minimum: view, revoke sessions, product takedown, category/gallery management, audited | Partial; U-06 |
| ADMN-03 categories | Admin CRUD categories; single source | Covered |
| ADMN-04 product takedown | Admin `takedown` flag distinct from merchant archive; product unavailable; audit | Covered |
| ADMN-05 order operations | Admin view all orders; support transitions/reconciliation; audit | Covered; exact actions proposed |
| ADMN-06 privileged and distinguishable | Separate admin Firebase project, `admin_accounts`, route guard, audit actor | Covered |
| OPS-01 server-side validation/authz/ownership | Global validation, authn guard, capability/ownership guards; frontend not a boundary | Covered |
| OPS-02 OpenAPI single source + generated client | NestJS OpenAPI document; generated client in web; drift check in CI | Covered |
| OPS-03 Pino + health | Existing Phase 1 logging/health retained | Covered (existing) |
| OPS-04 automated tests | Vitest/Supertest/React Testing Library/Playwright; payment and closure tests | Covered by later phases |
| OPS-05 Docker/Compose + GitHub Actions | Local Docker; CI on GitHub Actions free tier | Covered |
| OPS-06 zero-spend deployment | API host **[PROPOSED, U-08]** (Render Free proposed), Vercel Hobby web, Neon Free DB; local fallback | Covered; host choice proposed |
| OPS-07 seed/demo + walkthrough | Deterministic seed incl. ~200 gallery assets; reviewer walkthrough | Covered by later phases |
| OPS-08 Starlight docs | Docs site covers setup, architecture, API, decisions | Covered by later phases |
| OPS-09 mock labelled, no card data | Mock adapter stores no card data; UI labels simulation | Covered |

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
- Product reviews, notifications, guest checkout, fuzzy search, variants, uploads, merchant approval and enterprise moderation are out of Stage 1.
- Real payment processing and card data are forbidden.
