# ADR-008: Admin-Curated Image Gallery Catalogue

- **Status:** Confirmed (requirements and delete-only lifecycle) / Proposed (data
  modelling and bulk-import format)
- **Date:** 2026-12-05 (corrected and split 2026-12-06; delete-only lifecycle and
  bulk import 2026-12-08)
- **Decision owner:** project owner (confirmed parts) / architecture baseline (proposed parts)

## Context

Product images must come from a validated, admin-controlled source. Merchants
simply are not given any upload or arbitrary-URL feature: the product editor
only lets them pick from the curated gallery, which avoids the storage,
validation and moderation surface this project does not have. The gallery is a
reusable catalogue of curated external image URLs with metadata, not a
per-product upload area.

This ADR covers the **gallery catalogue only**. Product modelling, image
assignment and gallery presentation are in
[ADR-014](ADR-014-product-catalogue-and-media.md).

## Decision

Confirmed requirements:

1. Administrators are the only people who can create, update, delete and manage
   the curated image URL catalogue.
2. The catalogue begins with approximately **200 curated image URLs**.
3. Store appropriate metadata, including alt text, source, creator/licence/
   attribution information and relevant categorisation.
4. Images are **deleted, not archived** (owner, 2026-12-08). There is no archival
   state.
5. Deleted assets **disappear from the picker** and cannot be newly assigned.
6. Existing product references to a deleted asset **may become unavailable**. The
   frontend shows a **"no image found"** fallback rather than an error.
7. Deletion is **not prevented** merely because products reference the asset, and
   there is **no automatic reassignment** of affected products.
8. Merchants can browse, search and filter available images by category/tags and
   select them for products.
9. A public Image Credits page is **required** (owner decision, 2026-12-08;
   U-17 resolved). It lists image sources and attribution.
10. Administrators can **bulk-import** assets by pasting a JSON document, adding
    multiple URLs at once (see the import format below).

Proposed data modelling:

- `GalleryAsset(id, url, name, alt_text, category_id, tags, source,
  creator, licence, attribution, created_by, created_at, updated_at)` with URL
  validation at write time. There is no `archived_at` column: deletion removes
  the row.
- `category_id` and `tags` support merchant browse/search/filter.
- **Hard deletion with audit.** Deleting an asset removes it from
  `GalleryAsset` and writes an audit record containing the asset's metadata
  (URL, name, category, actor, timestamp) so the removal stays traceable.
- **Product-image references survive deletion.** `product_images` holds a
  nullable `gallery_asset_id` with `ON DELETE SET NULL`, plus a URL/alt snapshot
  taken at assignment time (or an equivalent documented mechanism). After
  deletion the product page still has the old URL and can attempt to load it,
  then fall back to the "no image found" placeholder if it fails. No automatic
  reassignment occurs.
- Available-for-assignment means the `GalleryAsset` row exists; a deleted asset
  simply is not in the picker.

Admin JSON bulk import (proposed):

```json
{
  "assets": [
    {
      "url": "https://example.com/image.jpg",
      "name": "Ceramic mug",
      "altText": "A white ceramic mug on a table",
      "category": "homeware",
      "tags": ["mug", "ceramic"],
      "source": "Example Studio",
      "creator": "Jane Doe",
      "licence": "CC BY 4.0",
      "attribution": "Photo by Jane Doe / Example Studio"
    }
  ]
}
```

Import rules:

- `url` is required, must be **HTTPS**, and its host must pass the same
  **host allowlist** applied to single-asset creation.
- `name` and `altText` are required; the remaining metadata fields are optional
  but validated when present.
- Batches are **bounded** (for example at most 200 items per import).
- **Validation errors are reported per item** with the item index and field.
- Import runs as **all-or-nothing** (one transaction) or returns a documented
  per-item result; the exact choice is an open refinement, but it must be
  explicit rather than partial-and-silent.

## Alternatives considered

- **Merchant image uploads with object storage.** Rejected: adds a storage
  provider, moderation and cost that the zero-spend scope does not justify.
- **Arbitrary merchant-supplied external URLs.** Rejected: cannot be validated
  or kept stable, and enables tracking or malicious content.
- **Archiving gallery assets instead of deleting them.** Rejected by the owner
  (2026-12-08): assets are deleted, with a "no image found" fallback for
  affected product references.
- **Preventing deletion while products reference an asset.** Rejected: it would
  let stale assignments block catalogue cleanup, and the fallback handles the
  broken reference.
- **Merchant-managed gallery.** Rejected: the gallery is an administrator-owned
  curated catalogue.

## Consequences and trade-offs

- No image hosting cost and no upload security surface; image availability
  depends on the external host.
- Hard deletion keeps the catalogue clean, but an external image may disappear
  at any time; the "no image found" fallback covers both deleted assets and dead
  URLs.
- Attribution metadata feeds the required public Image Credits page.
- External image content is outside the application's control; host allowlisting
  and CSP reduce but do not eliminate the risk.
- Bulk import speeds up catalogue growth but widens the validation surface; the
  host allowlist, HTTPS requirement and per-item error reporting keep it
  bounded.

## Evidence

- `.planning/REQUIREMENTS.md` — GALL-01..08, MERC-03..05, ADMN-03..04.
- `.planning/PROJECT.md` — image-gallery key decision and simple-product scope.
- `master-document.md` — validated external image URLs.
- `docs/architecture/README.md` — confirmed product-model direction.
- `docs/architecture/diagrams/erd.mmd` — `PRODUCT_IMAGE`, `GALLERY_ASSET`,
  `CATEGORY` relationships.

## Follow-up / approval required

- Approve the proposed table and column names, URL-validation rules and metadata
  fields.
- Decide the bulk-import transaction semantics (all-or-nothing versus per-item
  result) and the batch-size cap.
- The public Image Credits page is in scope (owner, 2026-12-08, U-17 resolved);
  its exact content and route are still to be designed.
