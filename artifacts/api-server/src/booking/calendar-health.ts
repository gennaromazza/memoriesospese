import { DateTime } from 'luxon';
import type { Firestore } from 'firebase-admin/firestore';
import { bookingPaymentMillis } from '@shared/booking-payment-state';
import { getEventById } from '../google-calendar.js';
import { notifyBookingCalendarIssues } from '../system-alerts.js';

type Warning = 'unlinked' | 'missing' | 'mismatch';
interface Dependencies {
  read: typeof getEventById;
  notify: typeof notifyBookingCalendarIssues;
  now(): number;
}
const fingerprint = (booking: any) => JSON.stringify([
  booking?.stato, booking?.googleCalendarEventId ?? null, booking?.initialCalendarEventId ?? null,
  booking?.googleCalendarId ?? 'primary', bookingPaymentMillis(booking?.dataShootingInizio),
  bookingPaymentMillis(booking?.dataShootingFine), booking?.bookingCancellation?.status,
  booking?.customerReschedule?.status,
]);

/**
 * Detect upcoming confirmed appointments independently of their saved link.
 * This is an audit, not a repair: never create events, send customer mail or
 * change booking/payment state. Failed Google reads do not mean "missing".
 */
export async function auditConfirmedBookingCalendars(
  db: Firestore, overrides: Partial<Dependencies> = {},
) {
  const deps = { read: getEventById, notify: notifyBookingCalendarIssues, now: Date.now, ...overrides };
  const now = deps.now();
  const today = DateTime.fromMillis(now, { zone: 'Europe/Rome' }).startOf('day');
  const through = today.plus({ days: 90 }).endOf('day').toMillis();
  const snapshot = await db.collection('bookings').where('stato', '==', 'confermata').get();
  const issues: Parameters<Dependencies['notify']>[0] = [];
  // Sequential reads bound Calendar traffic independently of the number of bookings.
  for (const doc of snapshot.docs) {
    const booking = doc.data();
    if (['pending', 'working', 'blocked'].includes(booking.bookingCancellation?.status)
      || ['pending', 'blocked'].includes(booking.customerReschedule?.status)) continue;
    const start = bookingPaymentMillis(booking.dataShootingInizio);
    const end = bookingPaymentMillis(booking.dataShootingFine);
    if (start === null || start < today.toMillis() || start > through) continue;
    // Let the initial confirmation outbox finish before flagging a newly confirmed booking.
    // Approved-then-paid bookings keep the original request's createdAt (often hours earlier),
    // so measure the grace window from confirmation/payment time rather than request creation.
    const syncStarted = bookingPaymentMillis(booking.confermatail)
      ?? bookingPaymentMillis(booking.depositPayment?.paidAt)
      ?? bookingPaymentMillis(booking.createdAt);
    if (booking.calendarSyncPending && syncStarted !== null && now - syncStarted < 5 * 60_000) continue;
    const eventId = booking.googleCalendarEventId || booking.initialCalendarEventId;
    let warning: Warning | null = eventId ? null : 'unlinked';
    if (eventId) {
      try {
        const event = await deps.read(booking.googleCalendarId || 'primary', eventId);
        if (!event || event.status === 'cancelled') warning = 'missing';
        else if (Date.parse(event.start?.dateTime || '') !== start
          || end === null || Date.parse(event.end?.dateTime || '') !== end) warning = 'mismatch';
        else if (!booking.googleCalendarEventId) warning = 'unlinked';
      } catch (error: any) {
        console.warn(`[Booking Calendar Audit] Verifica non disponibile per ${doc.id}:`, error?.code || 'unknown');
        continue;
      }
    }
    // A cancellation/reschedule may race with the network request. Never write
    // a stale warning or erase a newer one against a different appointment.
    const applied = await db.runTransaction(async tx => {
      const current = (await tx.get(doc.ref)).data();
      if (!current || fingerprint(current) !== fingerprint(booking)) return false;
      if ((current.calendarSyncWarning ?? null) !== warning) {
        tx.update(doc.ref, { calendarSyncWarning: warning });
      }
      return true;
    });
    if (applied && warning) issues.push({
      id: doc.id, start: new Date(start).toISOString(), reason: warning,
    });
  }
  if (issues.length) deps.notify(issues);
  return issues;
}
