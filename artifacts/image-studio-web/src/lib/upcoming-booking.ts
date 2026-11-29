import type { Booking, BundleItemSnapshot } from '@shared/booking-types';

export type UpcomingBookingCandidate = Pick<
  Booking,
  'id' | 'stato' | 'dataShootingInizio' | 'dataShootingFine'
>;

type ProductChoice = {
  prodottoId?: string;
  prodottoNome?: string;
  quantita?: number;
  isBundle?: boolean;
  bundleItems?: BundleItemSnapshot[];
};

export type BookingProductChoice = Pick<Booking, 'prodottoId' | 'prodottoNome' | 'bundleItems'> & {
  prodotti?: ProductChoice[];
};

type CatalogProductChoice = {
  id: string;
  nome: string;
  isBundle?: boolean;
  bundleItems?: BundleItemSnapshot[];
};

function timestampToMillis(value: unknown): number | null {
  if (value instanceof Date) {
    const millis = value.getTime();
    return Number.isFinite(millis) ? millis : null;
  }
  if (typeof value === 'number' || typeof value === 'string') {
    const millis = new Date(value).getTime();
    return Number.isFinite(millis) ? millis : null;
  }
  if (value && typeof value === 'object') {
    const timestamp = value as { toDate?: () => Date; _seconds?: number; seconds?: number };
    if (typeof timestamp.toDate === 'function') {
      const millis = timestamp.toDate().getTime();
      return Number.isFinite(millis) ? millis : null;
    }
    const seconds = timestamp._seconds ?? timestamp.seconds;
    if (typeof seconds === 'number' && Number.isFinite(seconds)) return seconds * 1000;
  }
  return null;
}

export function getUpcomingBookings<T extends UpcomingBookingCandidate>(
  bookings: readonly T[],
  now: number | Date,
): T[] {
  const nowMillis = now instanceof Date ? now.getTime() : now;
  return bookings
    .filter((booking) => {
      if (booking.stato === 'annullata' || booking.stato === 'cancellata' || booking.stato === 'completata') {
        return false;
      }
      const start = timestampToMillis(booking.dataShootingInizio);
      if (start === null || start <= nowMillis) return false;
      const end = timestampToMillis(booking.dataShootingFine);
      return end === null || end > nowMillis;
    })
    .sort((a, b) =>
      (timestampToMillis(a.dataShootingInizio) ?? Number.POSITIVE_INFINITY)
      - (timestampToMillis(b.dataShootingInizio) ?? Number.POSITIVE_INFINITY),
    );
}

export function getBookingProductSummary(
  booking: BookingProductChoice,
  orderProducts: readonly ProductChoice[] = [],
  catalog: readonly CatalogProductChoice[] = [],
): string {
  const resolveBundleSnapshot = (product: ProductChoice): ProductChoice => {
    if (product.bundleItems?.length || !product.prodottoId) return product;
    if (booking.bundleItems?.length && product.prodottoId === booking.prodottoId) {
      return { ...product, isBundle: true, bundleItems: booking.bundleItems };
    }
    const catalogProduct = catalog.find((item) => item.id === product.prodottoId);
    return catalogProduct?.bundleItems?.length
      ? {
          ...product,
          isBundle: true,
          bundleItems: catalogProduct.bundleItems,
        }
      : product;
  };

  const formatProduct = (product: ProductChoice): string => {
    const name = product.prodottoNome?.trim() || 'Prodotto';
    const quantity = Number.isFinite(product.quantita) && (product.quantita ?? 1) > 1
      ? product.quantita!
      : 1;
    const quantityLabel = quantity > 1 ? ` ×${quantity}` : '';
    const components = product.bundleItems?.length
      ? product.bundleItems
        .map((item) => {
          const componentName = item.prodottoNome?.trim() || 'Prodotto';
          const componentQuantity = Number.isFinite(item.quantita) && item.quantita > 0
            ? item.quantita * quantity
            : quantity;
          return `${componentName} ×${componentQuantity}`;
        })
        .join(', ')
      : '';
    return `${name}${quantityLabel}${components ? ` — contiene ${components}` : ''}`;
  };

  const chosenProducts = orderProducts.length > 0
    ? orderProducts
    : booking.prodotti?.length
      ? booking.prodotti
      : null;
  if (chosenProducts) {
    return chosenProducts
      .map((product) => formatProduct(resolveBundleSnapshot(product)))
      .join(', ');
  }
  if (booking.prodottoId) {
    const catalogProduct = catalog.find((product) => product.id === booking.prodottoId);
    const product = resolveBundleSnapshot({
      prodottoId: booking.prodottoId,
      prodottoNome: booking.prodottoNome?.trim() || catalogProduct?.nome,
      isBundle: booking.bundleItems?.length ? true : catalogProduct?.isBundle,
      bundleItems: booking.bundleItems?.length ? booking.bundleItems : catalogProduct?.bundleItems,
    });
    if (product.prodottoNome?.trim()) return formatProduct(product);
  }
  if (booking.prodottoNome?.trim()) return booking.prodottoNome.trim();
  return 'Scelta da definire in studio';
}
