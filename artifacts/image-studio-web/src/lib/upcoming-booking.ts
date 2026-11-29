import type { Booking } from '@shared/booking-types';

export type UpcomingBookingCandidate = Pick<
  Booking,
  'id' | 'stato' | 'dataShootingInizio' | 'dataShootingFine'
>;

type ProductChoice = {
  prodottoId?: string;
  prodottoNome?: string;
  quantita?: number;
};

export type BookingProductChoice = Pick<Booking, 'prodottoId' | 'prodottoNome'> & {
  prodotti?: ProductChoice[];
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
  catalog: readonly { id: string; nome: string }[] = [],
): string {
  const chosenProducts = orderProducts.length > 0
    ? orderProducts
    : booking.prodotti?.length
      ? booking.prodotti
      : null;
  if (chosenProducts) {
    return chosenProducts
      .map((product) => {
        const name = product.prodottoNome?.trim() || 'Prodotto';
        const quantity = product.quantita && product.quantita > 1 ? ` ×${product.quantita}` : '';
        return `${name}${quantity}`;
      })
      .join(', ');
  }
  if (booking.prodottoNome?.trim()) return booking.prodottoNome.trim();
  if (booking.prodottoId) {
    return catalog.find((product) => product.id === booking.prodottoId)?.nome || 'Prodotto scelto';
  }
  return 'Scelta da definire in studio';
}
