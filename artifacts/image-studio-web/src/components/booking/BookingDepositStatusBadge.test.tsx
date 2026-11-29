import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BookingDepositStatusBadge, bookingDepositStatusLabel } from './BookingDepositStatusBadge';

describe('badge acconto prenotazione', () => {
  it('mantiene distinto l’esonero da un incasso', () => {
    const booking = {
      id: 'booking-1',
      depositWaiver: { reason: 'admin_status_confirmation' as const, waivedBy: 'admin', waivedAt: {} as never },
      acconto: 0,
      saldo: 50,
      transactions: [],
    };
    const markup = renderToStaticMarkup(<BookingDepositStatusBadge booking={booking} />);

    expect(markup).toContain('Acconto da pagare in studio');
    expect(markup).toContain('Non è stato registrato alcun incasso');
    expect(booking.acconto).toBe(0);
    expect(booking.saldo).toBe(50);
    expect(booking.transactions).toEqual([]);
  });

  it('mostra l’acconto registrato nella transazione dell’ordine collegato', () => {
    const booking = { id: 'booking-1' };
    const order = {
      bookingId: 'booking-1',
      transactions: [{ tipo: 'acconto' as const, importo: 5, metodo: 'contante' as const }],
    };

    expect(bookingDepositStatusLabel(booking, order)).toBe('Acconto versato');
    const markup = renderToStaticMarkup(<BookingDepositStatusBadge booking={booking} order={order} />);
    expect(markup).toContain('Acconto versato');
    expect(markup).toContain('ordine collegato');
  });

  it.each([
    ['ordine senza prenotazione collegata', { transactions: [{ tipo: 'acconto' as const, importo: 5, metodo: 'contante' as const }] }],
    ['ordine non collegato', { bookingId: 'other-booking', transactions: [{ tipo: 'acconto' as const, importo: 5, metodo: 'contante' as const }] }],
    ['solo saldo', { bookingId: 'booking-1', transactions: [{ tipo: 'saldo' as const, importo: 20, metodo: 'contante' as const }] }],
    ['acconto nullo', { bookingId: 'booking-1', transactions: [{ tipo: 'acconto' as const, importo: 0, metodo: 'contante' as const }] }],
  ])('non mostra un acconto per %s', (_description, order) => {
    expect(bookingDepositStatusLabel({ id: 'booking-1' }, order)).toBeNull();
  });

  it('mostra il pagamento online solo con ricevuta verificabile', () => {
    const booking = {
      depositPayment: { provider: 'paypal', status: 'paid', amountCents: 2500,
        currency: 'EUR', paypalCaptureId: 'CAPTURE-1', paidAt: {} as never },
    } as const;
    expect(bookingDepositStatusLabel(booking)).toBe('Acconto pagato online');
    expect(renderToStaticMarkup(<BookingDepositStatusBadge booking={booking} />)).toContain('Acconto pagato online');
  });

  it('non aggiunge badge alle prenotazioni storiche senza richiesta o pagamento', () => {
    expect(renderToStaticMarkup(<BookingDepositStatusBadge booking={{}} />)).toBe('');
    expect(bookingDepositStatusLabel({
      depositPayment: { provider: 'paypal', status: 'paid', amountCents: 2500,
        currency: 'EUR', paidAt: {} as never },
    })).toBeNull();
  });

  it('mostra l’incasso in studio dalla ricevuta della prenotazione', () => {
    expect(bookingDepositStatusLabel({
      depositPayment: {
        provider: 'in_person',
        status: 'paid',
        amountCents: 500,
        currency: 'EUR',
        method: 'contante',
        receiptId: 'receipt-1',
        paidAt: {} as never,
      },
    })).toBe('Acconto incassato in studio');
  });
});
