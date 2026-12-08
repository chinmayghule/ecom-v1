# ADR-014: Product Catalogue and Product-Media Presentation

- **Status:** Confirmed (product and media requirements) / Proposed (data modelling and UX details)
- **Date:** 2026-12-06 (order-snapshot, gallery-deletion and zoom rules 2026-12-08)
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts)

## Context

The catalogue is deliberately simple: no variants, no SKU matrix and one
inventory record per product. Categories are platform-managed, and
administrators can take a product down independently of the merchant archiving
it. Product images come only from the admin-curated gallery
([ADR-008](ADR-008-admin-curated-gallery-catalogue.md)).

The owner has also specified the product-gallery interaction, so those
user-visible decisions live here rather than being mixed into the gallery
catalogue ADR.

## Decision

Confirmed requirements:

1. A product is simple: no variants, no SKU matrix, exactly one inventory row.
2. Product lifecycle status is `DRAFT`, `ACTIVE` or `ARCHIVED`.
3. An administrator takedown flag is distinct from a merchant archive. A
   takedown hides a product regardless of the merchant's status and is
   reversible only by an administrator.
4. A product can have **at most eight images**.
5. Merchants select images only from the gallery. Uploads and arbitrary external
   URLs are rejected.
6. **Gallery-asset deletion** (not archiving) means a deleted asset cannot be
   newly assigned. Existing product references may become unavailable; the
   frontend renders the **"no image found"** fallback, with no automatic
   reassignment and no deletion prevention. Merchant product `ARCHIVED` status
   (MERC-04) still exists -- only gallery-asset archiving is removed.
7. Product gallery UX does **not** use a carousel.
8. Small thumbnails are clickable and select the displayed image.
9. A **"see more images"** interaction reveals or scrolls through additional
   thumbnails in place.
10. Image **zoom happens only on hover, after a delay**. The zoomed output appears
    in a **popup beside the original image**. **Clicking does not zoom.**
11. A **dedicated gallery page/route** views the complete image collection,
    rather than requiring a modal to contain the entire gallery.
12. A **product takedown** (admin) or **merchant archive** affects only new
    purchases and listing. **Existing orders are not affected**: they keep their
    purchase-time snapshots and remain fulfilable and refundable through the
    normal order flows. (Owner question answered explicitly, 2026-12-08.)

Proposed data modelling:

- `Product(id, store_id, category_id, title, slug, description, price_paise,
  status, admin_taken_down, created_at, updated_at)` with unique
  `(store_id, slug)`.
- `ProductImage(product_id, gallery_asset_id, position)` as the join, with a
  unique `(product_id, gallery_asset_id)` pair and a database-enforced maximum of
  eight rows per product (for example a trigger or a checked position range plus
  application validation). `gallery_asset_id` is nullable with `ON DELETE SET
  NULL`, and the row keeps a URL/alt snapshot so a deleted asset's product page
  can still attempt the old URL and fall back to the "no image found"
  placeholder (see [ADR-008](ADR-008-admin-curated-gallery-catalogue.md)).
- `Inventory(product_id unique, quantity_on_hand, updated_at)` as a one-to-one
  row.
- Public listings require `status = ACTIVE`, `admin_taken_down = false` and the
  owning Store to be `ACTIVE` (a product in a `PAUSED` or `CLOSED` Store is not
  publicly listed).

## Alternatives considered

- **Product variants and SKUs.** Rejected: the product model is intentionally
  simple for Stage 1.
- **Merchant-managed categories.** Rejected: categories are an
  administrator-owned taxonomy to keep filtering consistent.
- **One product status field for both archive and takedown.** Rejected: an
  administrator must be able to override a merchant's publish decision
  independently.
- **Carousel gallery.** Rejected by the owner: thumbnails select the displayed
  image, and a "see more" control reveals additional thumbnails in place.
- **Everything inside one modal.** Rejected: the complete collection gets a
  dedicated route.
- **Zoom on click.** Rejected by the owner: clicking selects an image; zoom is
  hover-only, after a delay, in a popup beside the original.
- **Archiving gallery assets.** Rejected by the owner: assets are deleted, with a
  "no image found" fallback for affected references.

## Consequences and trade-offs

- The eight-image cap keeps the gallery and product page bounded; the UI must
  enforce it and the database should backstop it.
- Deleted gallery assets leave product references that may not resolve, so the
  image-availability filter is "cannot newly assign", and rendering falls back to
  "no image found" rather than failing.
- Takedown and archive are listing-only: order snapshots keep existing orders
  fulfilable and refundable regardless of a product's later status.
- A single inventory row keeps checkout locking simple, at the cost of no
  per-variant stock.
- The dedicated gallery route and hover-zoom popup add frontend surface but keep
  the product page light.

## Evidence

- `.planning/REQUIREMENTS.md` — GALL-06..08, MERC-03..05, ADMN-03..04.
- `.planning/PROJECT.md` — image-gallery and simple-product decisions.
- `master-document.md` — no product variants.
- `docs/architecture/README.md` — confirmed product-model direction.
- `docs/architecture/diagrams/erd.mmd` — `PRODUCT_IMAGE`, `INVENTORY`,
  `CATEGORY`.

## Follow-up / approval required

- Approve table/column names, the eight-image enforcement mechanism and the
  placeholder behaviour for a missing external image.
- The gallery interaction (thumbnails, no carousel, see-more, hover-only zoom in
  a side popup, dedicated route) is confirmed and not reopened.
- The order-snapshot exemption for takedown/archive is confirmed; no further
  approval needed.
