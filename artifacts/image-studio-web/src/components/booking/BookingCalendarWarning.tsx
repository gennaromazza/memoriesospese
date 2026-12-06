import type { Booking } from '@shared/booking-types';
import { Button } from '@/components/ui/button';
import { DateTime } from 'luxon';
import { bookingPaymentMillis } from '@shared/booking-payment-state';

export function BookingCalendarWarning({ booking, onInspect }: {
  booking: Pick<Booking, 'stato' | 'googleCalendarEventId' | 'calendarSyncWarning'> & Partial<Pick<Booking, 'dataShootingInizio'>>;
  onInspect(): void;
}) {
  if (booking.stato !== 'confermata') return null;
  const start = bookingPaymentMillis(booking.dataShootingInizio);
  // Historical records without a link are not evidence of a current incident.
  if (!booking.calendarSyncWarning && start !== null
    && start < DateTime.now().setZone('Europe/Rome').startOf('day').toMillis()) return null;
  if (booking.googleCalendarEventId && !booking.calendarSyncWarning) return null;
  const text = booking.calendarSyncWarning === 'missing'
    ? 'L’evento non è stato trovato nel calendario Google configurato.'
    : booking.calendarSyncWarning === 'mismatch'
      ? 'L’orario su Google Calendar non coincide con la prenotazione.'
      : 'Il collegamento a Google Calendar non risulta verificato. L’evento potrebbe esistere già.';
  return <div role="alert" className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
    <p className="font-semibold">Attenzione: appuntamento Google Calendar da verificare</p>
    <p>{text} La conferma della prenotazione non garantisce la presenza sul calendario.</p>
    <Button variant="outline" size="sm" className="mt-2" onClick={onInspect}>
      Controlla appuntamento
    </Button>
  </div>;
}
