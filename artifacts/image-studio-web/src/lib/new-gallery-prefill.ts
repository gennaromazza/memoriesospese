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
  ancestors = new WeakSet<object>(),
  isRoot = false,
): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  if (typeof value === "number" && !Number.isFinite(value)) return undefined;

  if (Array.isArray(value)) {
    if (ancestors.has(value)) {
      throw new TypeError("I dati precompilati della galleria non possono contenere riferimenti circolari.");
    }
    ancestors.add(value);
    try {
      return value.map((item) => normalizePrefillValue(item, undefined, ancestors) ?? null);
    } finally {
      ancestors.delete(value);
    }
  }

  if (typeof value === "object") {
    if (ancestors.has(value)) {
      throw new TypeError("I dati precompilati della galleria non possono contenere riferimenti circolari.");
    }
    ancestors.add(value);
    try {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !excludedKeys?.has(key))
        .sort(([left], [right]) => left.localeCompare(right))
        .flatMap(([key, item]) => {
          const normalized = normalizePrefillValue(item, undefined, ancestors);
          return normalized === undefined ? [] : [[key, normalized]];
        });
      if (entries.length === 0 && !isRoot) return undefined;
      return Object.fromEntries(entries);
    } finally {
      ancestors.delete(value);
    }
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
    new WeakSet<object>(),
    true,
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
    normalizePrefillValue(product.prodottoId) ?? null,
    normalizePrefillValue(product.prodottoNome) ?? null,
    normalizePrefillValue(product.prodottoNumeroFoto) ?? null,
    product.isFromBundle ?? false,
    normalizePrefillValue(product.bundleParentName) ?? null,
  ]));
}