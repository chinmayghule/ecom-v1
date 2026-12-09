# Requirements: ecom-v1 (Stage 1 — Complete Monolith)

**Defined:** 2026-11-16
**Core Value:** A customer can buy a merchant's product through a safe, backend-enforced checkout (authoritative totals, validated inventory, deterministic mock payment with honest unknown-outcome handling), and the order is correctly visible and actionable to the right merchant — with ownership and authorization enforced server-side throughout.

**Scope note:** This roadmap covers Stage 1 only. Stage 2 (Hardened Monolith) is planned as a follow-on milestone after Stage 1 ships.

## v1 Requirements

### Identity & Accounts

> **Target provider note (2026-12-08, updated 2026-12-09):** these requirements are stated against the **Firebase Authentication** target. Phase 1 delivered a **Clerk** prototype as historical evidence only; it does not satisfy these requirements. The boxes are therefore **unchecked**, with status **"Architecture approved; implementation pending Phase 1.2"**. See the Phase 1.2 entry in `ROADMAP.md` (Baseline Reconciliation & Firebase Migration).

- [ ] **AUTH-01**: Visitor can register through Firebase Authentication with email and a required display name; email verification is required before protected account usage (public browsing remains available)
- [ ] **AUTH-02**: User can sign in and remain signed in across browser sessions
- [ ] **AUTH-03**: User can sign out from the application
- [x] **AUTH-04**: Explicit, fail-closed provisioning creates a local application identity from a verified Firebase identity (no automatic provisioning on `GET /me`, no webhooks)
- [x] **AUTH-05**: Administrator identity is a separate Firebase user record authorized by a local `AdminAccount` (no email allowlist, no custom-claims authority)
- [ ] **AUTH-06**: User can delete their account; personal profile data is anonymized while order records are retained with an anonymized buyer reference, using the pending-deletion model (local access denied first, provider cleanup afterwards)

**Status (AUTH-01..06):** Architecture approved (owner, 2026-12-08); implementation pending **Phase 1.2 (Baseline Reconciliation & Firebase Migration)**. The Phase 1 Clerk prototype is superseded and is not a completion claim.

### Storefront & Catalogue

- [ ] **CATL-01**: Visitor can browse the public storefront of published products
- [ ] **CATL-02**: Visitor can view a product detail page (description, images, price, merchant, availability)
- [ ] **CATL-03**: Visitor can search products by text (basic match; fuzzy deferred)
- [ ] **CATL-04**: Visitor can filter products by category (admin-managed category list)
- [ ] **CATL-05**: Visitor can sort product listings (e.g. price, newest)
- [ ] **CATL-06**: Visitor can see current availability/stock status on product pages and listings
- [ ] **CATL-07**: Storefront provides terms and privacy static placeholder pages
- [ ] **CATL-08**: Unpublished or out-of-stock products cannot be purchased — availability revalidated at the checkout boundary

### Cart

- [ ] **CART-01**: Authenticated customer can add a product to their cart (no guest carts)
- [ ] **CART-02**: Customer can update quantities and remove items from the cart
- [ ] **CART-03**: Cart persists across browser sessions
- [ ] **CART-04**: Cart reflects current server-side prices and availability; stale items are flagged at checkout (adding to cart never reserves stock)

### Checkout & Payment

- [ ] **CHCK-01**: Backend derives order totals from server-side data (item totals + flat ₹40 shipping, free at ≥ ₹500; money stored as integer paise) — browser-submitted values are never trusted
- [ ] **CHCK-02**: Checkout revalidates stock and price at order placement and prevents oversell via an atomic conditional stock decrement committed with the order
- [ ] **CHCK-03**: Payment runs through a deterministic mock gateway supporting four repeatable scenarios: success; known failure; success-but-response-lost; service unavailable
- [ ] **CHCK-04**: An unknown payment outcome (timeout/lost response) leaves the order PENDING_PAYMENT — visibly distinct from a confirmed failure — and is reconciled via a payment-inquiry endpoint over the attempt ledger
- [ ] **CHCK-05**: Retrying checkout with the same idempotency key reuses the original payment attempt (no double charge)
- [ ] **CHCK-06**: A confirmed payment failure marks the order PAYMENT_FAILED and restocks the items
- [ ] **CHCK-07**: Cancelling a PAID order before shipment records a simulated refund on the payment attempt ledger

### Orders

- [ ] **ORDR-01**: Customer sees an order confirmation after successful payment
- [ ] **ORDR-02**: Customer can view their order history
- [ ] **ORDR-03**: Customer can view order details retaining purchase-time information (items, quantities, unit prices, merchant, totals, shipping)
- [ ] **ORDR-04**: Customer can cancel an order until it is shipped
- [ ] **ORDR-05**: The order state machine (PENDING_PAYMENT → PAID → SHIPPED → DELIVERED, plus CANCELLED and PAYMENT_FAILED) is backend-enforced; invalid transitions are rejected

### Image Gallery

- [ ] **GALL-01**: Admin can add gallery images by submitting validated external free-stock-image URLs with name, category and tags
- [ ] **GALL-02**: Admin can edit gallery image metadata (name, category, tags, URL)
- [ ] **GALL-03**: Admin can delete a gallery image — deletion removes the record (no archive or soft-deactivation); existing product references may become unavailable
- [ ] **GALL-04**: Admin can view and filter the gallery by category, tags and name from the admin dashboard
- [ ] **GALL-05**: The gallery is seeded with ~200 curated free stock image URLs covering common product types (e.g. shirts, trousers, skirts, smartphones)
- [ ] **GALL-06**: Merchant picks product images from the admin-curated gallery (filtered by category/tags/name); only gallery URLs are allowed — no merchant uploads or arbitrary external URLs
- [ ] **GALL-07**: Merchant can select multiple gallery images per product; customers see all of them on the product page
- [ ] **GALL-08**: Products referencing a deleted gallery image render a "no image found" fallback without breaking product pages, carts or orders; deletion is not blocked by product references and there is no automatic reassignment

### Merchant

- [ ] **MERC-01**: A signed-in customer can self-onboard as a merchant (activate their store) without manual approval
- [ ] **MERC-02**: Merchant can view and edit their store profile
- [ ] **MERC-03**: Merchant can create and edit simple products with images selected from the admin-curated gallery (GALL-06)
- [ ] **MERC-04**: Merchant can publish and archive their products
- [ ] **MERC-05**: Merchant can manage inventory (stock levels) for their own products
- [ ] **MERC-06**: Merchant can view and manage orders containing their store's items — and only those orders
- [ ] **MERC-07**: Merchant can mark their orders shipped
- [ ] **MERC-08**: A merchant cannot access or modify another merchant's resources — ownership enforced server-side on every endpoint

### Platform Administration

- [ ] **ADMN-01**: Admin can view users and manage accounts
- [ ] **ADMN-02**: Admin can view merchants/stores and manage them
- [ ] **ADMN-03**: Admin manages the category configuration (the single source of product categories)
- [ ] **ADMN-04**: Admin can reactively take down (unpublish) merchant products
- [ ] **ADMN-05**: Admin can view and manage order operations across all stores
- [ ] **ADMN-06**: Admin actions are privileged and distinguishable from customer/merchant actions (backend-enforced role, never frontend-only)

### In-App Notifications

- [ ] **NOTIF-01**: Persistent in-app notifications for Customer, Merchant and Admin principals, with unread/read state, history, deep links, dismiss, and a principal-scoped API that never accepts a client-supplied recipient
- [ ] **NOTIF-02**: Reliable, idempotent creation with server-derived recipients and dedupe keys; small fan-out in the business transaction, large fan-out through a durable NOTIFICATION_FANOUT job
- [ ] **NOTIF-03**: Meaningful event coverage (e.g. order/payment/refund, store lifecycle, gallery deletion with affected-product count, admin operational/dead-letter alerts), deduplicated and addressed to correct recipients
- [ ] **NOTIF-04**: Shared inbox UI on storefront, merchant dashboard and admin console (unread badge, list/filter, deep links, mark one/all read, dismiss)
- [ ] **NOTIF-05**: Notification retention/purge (30-day default, admin-configurable at runtime within 1–365 days via a persisted, audited setting) and deletion when the account context closes; in-app only, no email/SMS/push/provider, no extra infrastructure

### Platform & Delivery

- [x] **OPS-01**: Every API endpoint enforces server-side input validation, authorization and resource ownership (frontend guards are not a security boundary)
- [ ] **OPS-02**: API contract is OpenAPI (single source of truth); the frontend consumes a generated API client
- [x] **OPS-03**: Pino structured application logging and health endpoints provide useful local/demo operational visibility
- [ ] **OPS-04**: Automated tests cover important business rules, API behaviour and end-to-end journeys (Vitest, Supertest, React Testing Library, Playwright)
- [x] **OPS-05**: Local development uses Docker/Docker Compose; a repeatable CI/CD pipeline runs on GitHub Actions (free-tier safe)
- [ ] **OPS-06**: Frontend (Vercel, provider hostname) and backend are deployed with persistent PostgreSQL under the zero-spend constraint, with a local/demo fallback
- [ ] **OPS-07**: Seed/demo data (including the ~200-image gallery seed, GALL-05) and a reviewer-friendly walkthrough of the important application journeys exist
- [ ] **OPS-08**: A Starlight documentation site covers setup, architecture, API behaviour and key decisions
- [ ] **OPS-09**: The mock payment path is clearly labelled as simulation, never collects/stores/logs real card data, and never presents simulated outcomes as real processing

## In-App Notifications (Stage 1, owner 2026-12-08)

In-app notifications for **Customers, Merchants and Admins** are Stage 1 scope, tracked as **NOTIF-01..NOTIF-05** in the v1 requirements above. They are **in-app only**: no email, SMS, push or third-party messaging provider (Firebase authentication emails such as address verification and admin email-link sign-in are the sole exception). They include unread/read state, history, deep links, deduplication, server-derived recipients and a shared inbox UI. The deferred `NOTF-01..03` items below remain v2 and concern email/push/preferences only (ADR-018).

## v2 Requirements

Deferred to a future release. Tracked but not in the current roadmap. The Notifications items here are **email/push/preferences only**; in-app notifications are now in Stage 1 (see above).

### Notifications

- **NOTF-01**: Customer receives order-confirmation email
- **NOTF-02**: Customer receives shipped/delivered email notifications
- **NOTF-03**: Notification preferences

### Discovery

- **DISC-01**: Fuzzy/typo-tolerant product search (deferred, not abandoned — per master document)
- **DISC-02**: Guest checkout with cart merging (excluded from initial release; revisit later)

## Out of Scope

| Feature | Reason |
|---------|--------|
| Real payment processing / any real card data | Forbidden by master document; mock gateway is deterministic and never represents simulation as real processing |
| Product variants / configurable products | Keep the product model simple for Stage 1 |
| Merchant image uploads / image-storage platform | Validated external image URLs only |
| Manual merchant approval queue | Onboarding is self-service by owner decision |
| Product reviews & ratings | **Deferred to a later stage/milestone — will eventually be mandatory** (owner decision 2026-11-16); trust signals need transaction volume the Stage 1 demo lacks |
| Merchant-uploaded images / arbitrary external product URLs | Images come only from the admin-curated gallery (owner decision 2026-11-16); uploads excluded from Stage 1 |
| Transactional email notifications | Email delivery is deferred to v2 (owner decision 2026-11-16); in-app notifications are Stage 1 (NOTIF-01..05, owner 2026-12-08); avoids a new external dependency, keeps zero-spend simple |
| Backups, offsite storage, retention policies and disaster recovery | Explicitly out of scope (owner 2026-12-08): zero-spend portfolio project with no production data; **data loss is an accepted risk**. Neon's 6 h PITR plus one manual snapshot are the only residual protection; production strategies are informational guidance only |
| Storybook | Deferred; not a Stage 1 requirement |
| Microservices, message brokers, Kubernetes, extra deployment layers | Practical monolith first; only with a justified optional-stage objective (Stages 3–5) |
| Enterprise admin / moderation / trust-and-safety platform | Minimum admin capability only, per master document |
| Better Stack hosted observability | Conditional: only if a verified zero-spend cap is possible; otherwise local Pino observability satisfies the requirement |
| Mobile client | Stage 4 (optional), not this milestone |
| Stage 2 load testing / hardening | Separate follow-on milestone; measured on the working Stage 1 system |

## Architecture Baseline Notes (owner 2026-12-08)

- **API URL versioning:** the public REST contract is versioned in the URL, starting at `/api/v1/`; the major path segment is the API version and is independent of the backend SemVer.
- **Component versioning:** backend (`apps/api`) and frontend (`apps/web`) are versioned independently with SemVer; the database version is the Prisma migration head; project releases are annotated Git tags with no root version counter.
- **Checkout endpoint:** `POST /api/v1/checkout` takes `storeId` and an idempotency key; Customer identity comes only from the verified session, and one DB-backed, expiring placement lease per Customer is enforced across Stores.
- **Gallery deletion:** gallery entries are deleted, not archived; a deleted URL may leave product references unavailable, the frontend shows a "no image found" fallback, there is no automatic reassignment and deletion is not blocked by product references.

## Traceability

Which phases cover which requirements. Updated during roadmap creation.

| Requirement | Phase | Status |
|-------------|-------|--------|
| AUTH-01 | Phase 1.2 | Architecture approved; implementation pending |
| AUTH-02 | Phase 1.2 | Architecture approved; implementation pending |
| AUTH-03 | Phase 1.2 | Architecture approved; implementation pending |
| AUTH-04 | Phase 1.2 | Architecture approved; implementation pending |
| AUTH-05 | Phase 1.2 | Architecture approved; implementation pending |
| AUTH-06 | Phase 1.2 | Architecture approved; implementation pending |
| CATL-01 | Phase 5 | Pending |
| CATL-02 | Phase 5 | Pending |
| CATL-03 | Phase 5 | Pending |
| CATL-04 | Phase 5 | Pending |
| CATL-05 | Phase 5 | Pending |
| CATL-06 | Phase 5 | Pending |
| CATL-07 | Phase 5 | Pending |
| CATL-08 | Phase 3 | Pending |
| CART-01 | Phase 3 | Pending |
| CART-02 | Phase 3 | Pending |
| CART-03 | Phase 3 | Pending |
| CART-04 | Phase 3 | Pending |
| CHCK-01 | Phase 3 | Pending |
| CHCK-02 | Phase 3 | Pending |
| CHCK-03 | Phase 3 | Pending |
| CHCK-04 | Phase 3 | Pending |
| CHCK-05 | Phase 3 | Pending |
| CHCK-06 | Phase 3 | Pending |
| CHCK-07 | Phase 3 | Pending |
| ORDR-01 | Phase 5 | Pending |
| ORDR-02 | Phase 5 | Pending |
| ORDR-03 | Phase 5 | Pending |
| ORDR-04 | Phase 5 | Pending |
| ORDR-05 | Phase 3 | Pending |
| GALL-01 | Phase 2 | Pending |
| GALL-02 | Phase 2 | Pending |
| GALL-03 | Phase 2 | Pending |
| GALL-04 | Phase 2 | Pending |
| GALL-05 | Phase 2 | Pending |
| GALL-06 | Phase 6 | Pending |
| GALL-07 | Phase 6 | Pending |
| GALL-08 | Phase 5 | Pending |
| MERC-01 | Phase 2 | Pending |
| MERC-02 | Phase 2 | Pending |
| MERC-03 | Phase 2 | Pending |
| MERC-04 | Phase 2 | Pending |
| MERC-05 | Phase 2 | Pending |
| MERC-06 | Phase 6 | Pending |
| MERC-07 | Phase 6 | Pending |
| MERC-08 | Phase 2 | Pending |
| ADMN-01 | Phase 4 | Pending |
| ADMN-02 | Phase 4 | Pending |
| ADMN-03 | Phase 2 | Pending |
| ADMN-04 | Phase 2 | Pending |
| ADMN-05 | Phase 4 | Pending |
| ADMN-06 | Phase 4 | Pending |
| NOTIF-01 | Phase 3.1 | Pending |
| NOTIF-02 | Phase 3.1 | Pending |
| NOTIF-03 | Phase 3.1 | Pending |
| NOTIF-04 | Phase 5 / Phase 6 | Pending (presentation on storefront, merchant and admin surfaces) |
| NOTIF-05 | Phase 3.1 | Pending |
| OPS-01 | Phase 1 | Complete |
| OPS-02 | Phase 4 | Pending |
| OPS-03 | Phase 1 | Complete |
| OPS-04 | Phase 7 | Pending |
| OPS-05 | Phase 1 | Complete |
| OPS-06 | Phase 8 | Pending |
| OPS-07 | Phase 8 | Pending |
| OPS-08 | Phase 8 | Pending |
| OPS-09 | Phase 5 | Pending |

**Mapping convention:** each requirement maps to the phase delivering the majority of its substance (backend-enforced rules → backend phase; presentation-facing requirements → frontend phase). Backend APIs consumed by later UI phases are noted in the corresponding phase details in ROADMAP.md.

**Coverage:**
- v1 requirements: 66 total (61 original + NOTIF-01..05)
- Mapped to phases: 66 ✓
- Unmapped: 0 ✓

**Note (2026-12-09):** AUTH-01..06 are mapped to **Phase 1.2 (Baseline Reconciliation & Firebase Migration)** and are **not complete**: the architecture is owner-approved but Firebase is not yet implemented. The Phase 1 Clerk prototype is historical evidence only and is not a Firebase conformity claim. NOTIF-01..03 and NOTIF-05 map to Phase 3.1; NOTIF-04 presentation maps to Phase 5 (customer) and Phase 6 (merchant/admin). GALL-03 and GALL-08 keep their existing phase mappings and remain Pending.

---
*Requirements defined: 2026-11-16*
*Last updated: 2026-12-09 — AUTH reset to pending Phase 1.2 (Firebase); NOTIF-01..05 minted for Stage 1 in-app notifications; NOTF-01..03 remain v2 email/push; v1 requirement count 66*
