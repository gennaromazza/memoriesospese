// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BookingCalendarWarning } from './BookingCalendarWarning';
afterEach(cleanup);
describe('calendar warning on the booking card', () => {
  it('shows the lost-link warning and opens the booking for inspection', () => {
    const inspect = vi.fn();
    render(<BookingCalendarWarning booking={{ stato: 'confermata' }} onInspect={inspect} />);
    expect(screen.getByRole('alert').textContent).toContain('potrebbe esistere già');
    fireEvent.click(screen.getByRole('button', { name: 'Controlla appuntamento' }));
    expect(inspect).toHaveBeenCalledOnce();
  });
  it('shows a verified missing event even if its reference was retained', () => {
    render(<BookingCalendarWarning booking={{ stato: 'confermata', googleCalendarEventId: 'event', calendarSyncWarning: 'missing' }} onInspect={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toContain('non è stato trovato');
  });
  it.each(['in_attesa', 'annullata'] as const)('does not flag a %s booking', stato => {
    render(<BookingCalendarWarning booking={{ stato }} onInspect={vi.fn()} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('does not flag a linked booking without a warning', () => {
    render(<BookingCalendarWarning booking={{ stato: 'confermata', googleCalendarEventId: 'event' }} onInspect={vi.fn()} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('does not treat an old unlinked archive record as a new incident', () => {
    render(<BookingCalendarWarning booking={{ stato: 'confermata',
      dataShootingInizio: { toMillis: () => 0 } as any }} onInspect={vi.fn()} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
