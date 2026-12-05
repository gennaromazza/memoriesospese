import { describe, expect, it } from 'vitest';
import type { OrderItem, Product } from '@shared/booking-types';
import { getOrderPhotoSummary } from './order-photo-summary';

const bundle: OrderItem = {
  prodottoId: 'feliz',
  prodottoNome: 'Feliz Navidad',
  prodottoPrezzo: 85,
  prodottoNumeroFoto: 56, // Previously calculated incorrectly.
  quantita: 1,
  isBundle: true,
  fotoCondivise: true,
  prodottoSorgenteFotoId: 'shooting',
  bundleItems: [
    { prodottoId: 'shooting', prodottoNome: 'Shooting con Digital Gallery', numeroFoto: 40, quantita: 1 },
    { prodottoId: 'album', prodottoNome: 'Album', numeroFoto: 15, quantita: 1 },
    { prodottoId: 'cornice', prodottoNome: 'Cornice 15x20', numeroFoto: 1, quantita: 1 },
  ],
};
const catalog = [{
  id: 'feliz',
  fotoCondivise: true,
  prodottoSorgenteFotoId: 'shooting',
  bundleItems: bundle.bundleItems,
}] as Product[];

describe('customer order photo summaries', () => {
  it('promises 40 photos, not 56, and explains product selections', () => {
    const summary = getOrderPhotoSummary(bundle);
    expect(summary.totalPhotos).toBe(40);
    expect(summary.photoLabel).toBe(' (40 foto nella galleria digitale)');
    expect(summary.componentPhotoLabel(0)).toBe(' (40 foto nella galleria digitale)');
    expect(summary.componentPhotoLabel(1)).toBe(' (15 foto da scegliere nella stessa galleria)');
    expect(summary.componentPhotoLabel(2)).toBe(' (1 foto da scegliere nella stessa galleria)');
    expect(bundle.prodottoNumeroFoto).toBe(56);
  });

  it('recovers legacy pool configuration and source IDs from the catalog', () => {
    const legacy: OrderItem = {
      ...bundle, fotoCondivise: undefined, prodottoSorgenteFotoId: undefined,
      bundleItems: bundle.bundleItems!.map(({ prodottoId, ...item }) => item),
    };
    expect(getOrderPhotoSummary(legacy, catalog).totalPhotos).toBe(40);
  });

  it('uses saved photo quotas even if the catalog count changes', () => {
    const updated = [{ ...catalog[0], bundleItems: catalog[0].bundleItems!.map(item => ({ ...item, numeroFoto: 100 })) }];
    expect(getOrderPhotoSummary(bundle, updated).totalPhotos).toBe(40);
  });

  it('does not infer the source from the largest component or multiply the shared gallery', () => {
    const item = { ...bundle, quantita: 2, bundleItems: bundle.bundleItems!.map(component =>
      component.prodottoId === 'album' ? { ...component, numeroFoto: 80, quantita: 2 } : component) };
    expect(getOrderPhotoSummary(item).totalPhotos).toBe(40);
    expect(getOrderPhotoSummary(item).componentPhotoLabel(1)).toContain('160 foto da scegliere');
  });

  it('keeps additive counts for explicitly independent products', () => {
    const summary = getOrderPhotoSummary({ ...bundle, fotoCondivise: false }, catalog);
    expect(summary.totalPhotos).toBe(56);
    expect(summary.componentPhotoLabel(1)).toBe(' (15 foto)');
  });

  it('does not invent a total when a shared source is missing', () => {
    const summary = getOrderPhotoSummary({ ...bundle, prodottoSorgenteFotoId: 'missing' });
    expect(summary.totalPhotos).toBe(0);
    expect(summary.photoLabel).toBe(' (foto dalla stessa galleria digitale)');
  });

  it('preserves standalone products and independent bundle quantities', () => {
    expect(getOrderPhotoSummary({ ...bundle, isBundle: false, prodottoNumeroFoto: 12 }).photoLabel).toBe(' (12 foto)');
    expect(getOrderPhotoSummary({
      ...bundle, fotoCondivise: false,
      bundleItems: bundle.bundleItems!.map(component => ({ ...component, quantita: 2 })),
    }).totalPhotos).toBe(112);
  });
});
