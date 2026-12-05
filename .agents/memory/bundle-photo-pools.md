---
name: Bundle photo pools
description: How bundle photo counts relate to the shared shooting gallery and per-product selections.
---

For a bundle with shared photos enabled, the admin selects the included source product that defines the gallery. Photo counts on accompanying products (for example, an album) are separate per-product selection requirements from that same gallery, not additional unique shots to produce. Count the shared photo pool once for the gallery's overall required-photo total, while keeping each product requirement intact; the same photo may be assigned to multiple products. Without an enabled shared-photo source, retain the existing non-shared bundle behavior.

**Why:** The studio clarified that a shooting with 40 photos plus an album requiring 10 uses the shooting's 40-photo gallery; the album's 10 are not 10 extra photos to shoot. The source is chosen explicitly in the bundle editor, rather than inferred from the largest component.

**How to apply:** In the bundle editor, enable shared photos and choose the included source product. Carry its ID through quote and order snapshots. Customer-facing summaries show that source's gallery size once and label component counts as per-product. Tag requirements from the same source pool so gallery totals deduplicate them; never merge their separate assignment limits.

For older order summaries, recover missing shared-pool configuration from the matching catalog product, but retain the order's saved component quotas. Respect an explicitly saved non-shared setting. If the source cannot be resolved, omit the numerical shared total instead of guessing from the largest component or summing all quotas.

**Why:** A customer-facing total is a delivery promise. Missing historical metadata must not produce extra promised photos, and later catalog price or quota changes must not rewrite that promise.
