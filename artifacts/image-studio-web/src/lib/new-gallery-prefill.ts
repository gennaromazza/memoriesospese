export interface NewGalleryProductPrefill {
  prodottoId?: string;
  prodottoNome: string;
  prodottoNumeroFoto?: number;
  isFromBundle?: boolean;
  bundleParentName?: string;
}

export interface NewGalleryPrefill {
  name?: string;
  date?: string;
  location?: string;
  description?: string;
  specialTheme?: string;
  specialPin?: string;
  clienteEmail?: string;
  clienteNome?: string;
  clienteId?: string;
  bookingId?: string;
}

/**
 * Effects must track the values used to initialize the form, not the identity
 * of the parent-created prefill object (which may be recreated on every render).
 */
export function getNewGalleryPrefillKey(prefill?: NewGalleryPrefill): string {
  return JSON.stringify(prefill ? [
    prefill.name ?? null,
    prefill.date ?? null,
    prefill.location ?? null,
    prefill.description ?? null,
    prefill.specialTheme ?? null,
    prefill.specialPin ?? null,
    prefill.clienteEmail ?? null,
    prefill.clienteNome ?? null,
    prefill.clienteId ?? null,
    prefill.bookingId ?? null,
  ] : null);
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
