# ADR-008: Admin-Curated Gallery and Simple Catalogue

- **Status:** Confirmed (requirements) / Proposed (data modelling)
- **Date:** 2026-12-05
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts)

## Context

Product images must come from a validated, admin-controlled source. Merchants must not upload files or supply arbitrary URLs, because that would create storage, validation and moderation surface the project does not have. The catalogue also stays deliberately simple: no variants, no SKU matrix and one inventory record per product. Categories are platform-managed, and administrators can take a product down independently of the merchant archiving it.

## Decision

Confirmed requirements:

1. Administrators manage categories; the category list is the single source of product categories.
2. Administrators curate a gallery of validated external free-stock image URLs with name, category and tags; the gallery is seeded with roughly 200 assets covering common product types.
3. Merchants select images only from the gallery. Uploads and arbitrary external URLs are rejected.
4. A product may reference many gallery assets, and a gallery asset may be used by many products (many-to-many through product images).
5. Deleting a gallery asset soft-deactivates it: the record is retained and hidden from the picker. Products referencing it render a placeholder rather than breaking product, cart or order pages.
6. A product is simple: no variants, no SKU matrix, and exactly one inventory row.
7. Product lifecycle status is `DRAFT`, `ACTIVE` or `ARCHIVED`.
8. An administrator takedown flag is distinct from a merchant archive. A takedown hides a product regardless of the merchant's status and is reversible only by an administrator.

Proposed data modelling:

- `Category(id, name, slug, status)` managed by administrators; `status` is
  `ACTIVE` or `ARCHIVED`.
- `GalleryAsset(id, url, name, category_id, tags, deactivated_at, created_by, timestamps)` with URL validation at write time.
- `ProductImage(product_id, gallery_asset_id, position)` as the join, with a unique `(product_id, gallery_asset_id)` pair.
- `Product(id, store_id, category_id, title, slug, description, price_paise, status, admin_taken_down, timestamps)` with unique `(store_id, slug)`.
- `Inventory(product_id unique, quantity_on_hand, updated_at)` as a one-to-one row.
- Public listings require `status = ACTIVE` and `admin_taken_down = false`.

## Alternatives considered

- **Merchant image uploads with object storage.** Rejected: adds a storage provider, moderation and cost that the zero-spend scope does not justify.
- **Arbitrary merchant-supplied external URLs.** Rejected: cannot be validated or kept stable, and enables tracking or malicious content.
- **Product variants and SKUs.** Rejected: the product model is intentionally simple for Stage 1.
- **Merchant-managed categories.** Rejected: categories are an administrator-owned taxonomy to keep filtering consistent.
- **Hard-deleting gallery assets.** Rejected: it would break historical product references; soft-deactivation plus placeholder is required.
- **One product status field for both archive and takedown.** Rejected: an administrator must be able to override a merchant's publish decision independently.

## Consequences and trade-offs

- No image hosting cost and no upload security surface; image availability depends on the external host.
- Soft-deactivation means the gallery grows monotonically unless a later archival policy is added.
- The placeholder path must be implemented in every image-rendering surface, not just the product page.
- A single inventory row keeps checkout locking simple, at the cost of no per-variant stock.

## Evidence

- `.planning/REQUIREMENTS.md` — GALL-01..08, MERC-03..05, ADMN-03..04.
- `.planning/PROJECT.md` — image-gallery key decision (2026-11-16) and simple-product scope.
- `master-document.md` — validated external image URLs (line 35) and no product variants (line 47).
- `docs/architecture/README.md` — confirmed product-model direction (line 38).
- `docs/architecture/diagrams/erd.mmd` — `PRODUCT_IMAGE`, `GALLERY_ASSET`, `INVENTORY`, `CATEGORY` relationships.

## Follow-up / approval required

- Approve the proposed table and column names, URL-validation rules and placeholder behaviour.
- Confirm whether an administrator takedown needs a reason and notification, or only an audit record.
