import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { reservationDb } from './test-helpers/reservation-db.js';
vi.mock('../google-calendar.js', () => ({ getEventById: vi.fn() }));
vi.mock('../system-alerts.js', () => ({ notifyBookingCalendarIssues: vi.fn() }));
import { auditConfirmedBookingCalendars } from './calendar-health.js';

const now = Date.parse('2026-12-06T08:00:00Z');
const start = '2026-12-07T10:15:00Z', end = '2026-12-07T11:00:00Z';
let store: ReturnType<typeof reservationDb>;
const read = vi.fn(async (_calendar?: string, _event?: string): Promise<any> => ({
  status: 'confirmed', start: { dateTime: start }, end: { dateTime: end },
}));
const notify = vi.fn();
const seed = (extra: Record<string, any> = {}) => store.seed('bookings/one', {
  stato: 'confermata', dataShootingInizio: Timestamp.fromDate(new Date(start)),
  dataShootingFine: Timestamp.fromDate(new Date(end)),
  createdAt: Timestamp.fromMillis(now - 60 * 60_000), ...extra,
});
const audit = () => auditConfirmedBookingCalendars(store.db, { read, notify, now: () => now });
beforeEach(() => { store = reservationDb(); vi.clearAllMocks(); read.mockResolvedValue({
  status: 'confirmed', start: { dateTime: start }, end: { dateTime: end },
}); });

describe('upcoming confirmed booking calendar audit', () => {
  it('includes confirmed bookings without any Google link without claiming the event is absent', async () => {
    seed();
    expect(await audit()).toMatchObject([{ id: 'one', reason: 'unlinked' }]);
    expect(store.value('bookings/one').calendarSyncWarning).toBe('unlinked');
    expect(read).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('detects the lost-link initial-sync case without discarding IDs or changing payments', async () => {
    seed({ initialCalendarEventId: 'initial', calendarSyncPending: false, calendarSyncedAt: 'old',
      acconto: 30, depositPayment: { status: 'paid' } });
    read.mockResolvedValue(null);
    expect(await audit()).toMatchObject([{ reason: 'missing' }]);
    expect(read).toHaveBeenCalledWith('primary', 'initial');
    expect(store.value('bookings/one')).toMatchObject({ stato: 'confermata', initialCalendarEventId: 'initial',
      calendarSyncPending: false, acconto: 30, depositPayment: { status: 'paid' }, calendarSyncWarning: 'missing' });
  });

  it('uses the saved calendar destination and clears a resolved warning', async () => {
    seed({ googleCalendarId: 'saved-studio', googleCalendarEventId: 'event', calendarSyncWarning: 'missing' });
    expect(await audit()).toEqual([]);
    expect(read).toHaveBeenCalledWith('saved-studio', 'event');
    expect(store.value('bookings/one').calendarSyncWarning).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not clear or relink anything if an initial event exists but the canonical link is missing', async () => {
    seed({ initialCalendarEventId: 'initial' });
    expect(await audit()).toMatchObject([{ reason: 'unlinked' }]);
    expect(store.value('bookings/one').googleCalendarEventId).toBeUndefined();
  });

  it.each([null, { status: 'cancelled' }])('preserves the canonical ID for a missing or cancelled event', async event => {
    seed({ googleCalendarEventId: 'event' });
    read.mockResolvedValue(event);
    await audit();
    expect(store.value('bookings/one')).toMatchObject({ googleCalendarEventId: 'event', calendarSyncWarning: 'missing' });
  });

  it('does not turn an unavailable Google response into a missing-event warning', async () => {
    seed({ googleCalendarEventId: 'event' });
    read.mockRejectedValueOnce(Object.assign(new Error('Unavailable'), { code: 503 }));
    expect(await audit()).toEqual([]);
    expect(store.value('bookings/one').calendarSyncWarning).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it('flags a different time rather than claiming the event is synchronized', async () => {
    seed({ googleCalendarEventId: 'event' });
    read.mockResolvedValue({ status: 'confirmed', start: { dateTime: '2026-12-07T12:00:00Z' }, end: { dateTime: end } });
    expect(await audit()).toMatchObject([{ reason: 'mismatch' }]);
  });

  it('does not write a stale warning after cancellation races with verification', async () => {
    seed({ googleCalendarEventId: 'event' });
    read.mockImplementationOnce(async () => {
      store.seed('bookings/one', { ...store.value('bookings/one'), stato: 'annullata' });
      return null;
    });
    expect(await audit()).toEqual([]);
    expect(store.value('bookings/one').calendarSyncWarning).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it('excludes old, distant, cancelled and freshly synchronizing bookings', async () => {
    seed({ calendarSyncPending: true, createdAt: Timestamp.fromMillis(now - 60_000) });
    store.seed('bookings/old', { stato: 'confermata', dataShootingInizio: Timestamp.fromMillis(now - 2 * 86_400_000) });
    store.seed('bookings/far', { stato: 'confermata', dataShootingInizio: Timestamp.fromMillis(now + 200 * 86_400_000) });
    store.seed('bookings/cancelled', { stato: 'annullata', dataShootingInizio: Timestamp.fromDate(new Date(start)) });
    expect(await audit()).toEqual([]);
    expect(read).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not hide an initial synchronization that stays pending indefinitely', async () => {
    seed({ calendarSyncPending: true });
    expect(await audit()).toMatchObject([{ reason: 'unlinked' }]);
  });

  it('measures the initial sync grace window from confirmation/payment time, not original request createdAt', async () => {
    seed({
      calendarSyncPending: true,
      createdAt: Timestamp.fromMillis(now - 2 * 60 * 60_000),
      confermatail: Timestamp.fromMillis(now - 20_000),
    });
    expect(await audit()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();

    store.seed('bookings/one', {
      ...store.value('bookings/one'),
      confermatail: null,
      depositPayment: { status: 'paid', paidAt: Timestamp.fromMillis(now - 30_000) },
    });
    expect(await audit()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();

    store.seed('bookings/one', {
      ...store.value('bookings/one'),
      confermatail: Timestamp.fromMillis(now - 10 * 60_000),
      depositPayment: { status: 'paid', paidAt: Timestamp.fromMillis(now - 10 * 60_000) },
    });
    expect(await audit()).toMatchObject([{ id: 'one', reason: 'unlinked' }]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('does not alert while a cancellation or reschedule is changing the calendar', async () => {
    seed({ bookingCancellation: { status: 'working' } });
    store.seed('bookings/two', { ...store.value('bookings/one'), bookingCancellation: null,
      customerReschedule: { status: 'pending' } });
    expect(await audit()).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});
