import type { Firestore } from 'firebase-admin/firestore';
import type { BundleItemSnapshot } from '../../shared/booking-types.js';

/** Reads the current bundle definition once so a booking can keep its historical contents. */
export function snapshotBookingBundleItems(product: unknown): BundleItemSnapshot[] | undefined {
  if (!product || typeof product !== 'object') {
    return undefined;
  }
  const data = product as Record<string, any>;
  if (data.isBundle !== true || !Array.isArray(data.bundleItems)) return undefined;

  const items = data.bundleItems.flatMap((item: any) => {
    const prodottoNome = typeof item?.prodottoNome === 'string' ? item.prodottoNome.trim() : '';
    const quantita = item?.quantita;
    if (!prodottoNome || typeof quantita !== 'number' || !Number.isFinite(quantita) || quantita <= 0) {
      return [];
    }
    const numeroFoto = item?.numeroFoto;
    return [{
      prodottoNome,
      quantita,
      numeroFoto: typeof numeroFoto === 'number' && Number.isFinite(numeroFoto) && numeroFoto >= 0
        ? numeroFoto
        : 0,
    }];
  });

  return items.length > 0 ? items : undefined;
}

export async function getBookingBundleSnapshot(
  db: Firestore,
  productId?: string | null,
): Promise<BundleItemSnapshot[] | undefined> {
  if (!productId) return undefined;
  const productSnapshot = await db.collection('products').doc(productId).get();
  return productSnapshot.exists ? snapshotBookingBundleItems(productSnapshot.data()) : undefined;
}
