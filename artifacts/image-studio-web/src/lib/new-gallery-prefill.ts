export interface NewGalleryProductPrefill {
  prodottoId?: string;
  prodottoNome: string;
  prodottoNumeroFoto?: number;
  isFromBundle?: boolean;
  bundleParentName?: string;
}

function normalizePrefillValue(
  value: unknown,
  excludedKeys?: ReadonlySet<string>,
): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (Array.isArray(value)) {
    return value.map((item) => normalizePrefillValue(item) ?? null);
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !excludedKeys?.has(key))
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([key, item]) => {
        const normalized = normalizePrefillValue(item);
        return normalized === undefined ? [] : [[key, normalized]];
      });
    return Object.fromEntries(entries);
  }
  return value;
}

/**
 * Track the prefill object's values, not its identity. New fields are included
 * automatically; product options are keyed separately so they cannot reset
 * unrelated form values such as the PIN.
 */
export function getNewGalleryPrefillKey(prefill?: object): string {
  const normalized = normalizePrefillValue(
    prefill ?? {},
    new Set(["availableProducts"]),
  );
  return JSON.stringify(normalized);
}

/**
 * Product arrays are often rebuilt by the parent while it renders. Use their
 * contents as the reset key so unrelated renders cannot reset the form.
 */
export function getNewGalleryProductsKey(
  products?: NewGalleryProductPrefill[],
): string {
  return JSON.stringify((products ?? []).map((product) => [
    product.prodottoId ?? null,
    product.prodottoNome,
    product.prodottoNumeroFoto ?? null,
    product.isFromBundle ?? false,
    product.bundleParentName ?? null,
  ]));
}
