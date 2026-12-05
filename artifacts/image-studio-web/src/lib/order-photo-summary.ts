import type { OrderItem, Product } from '@shared/booking-types';

/** Read saved quotas; use the catalog only to recover missing legacy pool metadata. */
export function getOrderPhotoSummary(item: OrderItem, catalog: Product[] = []) {
  const components = item.isBundle ? item.bundleItems ?? [] : [];
  const configured = catalog.find(product => product.id === item.prodottoId);
  const shared = components.length > 0 && (item.fotoCondivise ?? configured?.fotoCondivise) === true;
  const sourceId = item.prodottoSorgenteFotoId ?? configured?.prodottoSorgenteFotoId;
  const sourceName = configured?.bundleItems?.find(component => component.prodottoId === sourceId)?.prodottoNome;
  const sourceIndex = sourceId
    ? components.findIndex(component => component.prodottoId === sourceId)
    : -1;
  const resolvedSourceIndex = sourceIndex >= 0
    ? sourceIndex
    : sourceName ? components.findIndex(component => component.prodottoNome === sourceName) : -1;
  // Never turn unknown shared-pool metadata into a promise of additional photos.
  const totalPhotos = shared
    ? components[resolvedSourceIndex]?.numeroFoto ?? 0
    : components.length
      ? components.reduce((sum, component) => sum + (component.numeroFoto || 0) * (component.quantita ?? 1), 0)
      : item.prodottoNumeroFoto || 0;

  return {
    totalPhotos,
    photoLabel: totalPhotos > 0
      ? ` (${totalPhotos} foto${shared ? ' nella galleria digitale' : ''})`
      : shared ? ' (foto dalla stessa galleria digitale)' : '',
    componentPhotoLabel(index: number) {
      const component = components[index];
      const count = (component.numeroFoto || 0) * (component.quantita ?? 1);
      if (count <= 0) return '';
      if (shared && index === resolvedSourceIndex) return ` (${component.numeroFoto} foto nella galleria digitale)`;
      return ` (${count} foto${shared ? ' da scegliere nella stessa galleria' : ''})`;
    },
  };
}
