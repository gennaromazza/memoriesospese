import { depositReceiptReference } from '@shared/booking-deposit-receipt';
import type { Booking, Order, Transaction } from '@shared/booking-types';
import { Badge } from '@/components/ui/badge';

type BookingDepositStatus = Pick<Booking, 'depositPayment' | 'depositWaiver'> & { id?: string };
type BookingDepositOrder = Pick<Order, 'bookingId'> & {
  transactions?: Array<Pick<Transaction, 'tipo' | 'importo'>>;
};

export function bookingDepositStatusLabel(
  booking: BookingDepositStatus,
  order?: BookingDepositOrder | null,
): string | null {
  const payment = booking.depositPayment;
  if (payment?.status === 'paid' && depositReceiptReference(payment)) {
    return payment.provider === 'in_person' ? 'Acconto incassato in studio' : 'Acconto pagato online';
  }
  const hasLinkedOrderDeposit = Boolean(
    booking.id
    && order?.bookingId === booking.id
    && order.transactions?.some(transaction =>
      transaction.tipo === 'acconto'
      && Number.isFinite(transaction.importo)
      && transaction.importo > 0,
    ),
  );
  if (hasLinkedOrderDeposit) return 'Acconto versato';
  if (booking.depositWaiver) return 'Acconto da pagare in studio';
  return null;
}

export function BookingDepositStatusBadge({
  booking,
  order,
}: {
  booking: BookingDepositStatus;
  order?: BookingDepositOrder | null;
}) {
  const label = bookingDepositStatusLabel(booking, order);
  if (!label) return null;

  const isPaid = label !== 'Acconto da pagare in studio';
  return (
    <Badge
      variant="outline"
      className={isPaid
        ? 'whitespace-normal border-green-200 bg-green-50 text-green-800'
        : 'whitespace-normal border-amber-300 bg-amber-50 text-amber-900'}
      title={isPaid
        ? label === 'Acconto versato'
          ? 'Acconto registrato nelle transazioni dell’ordine collegato.'
          : 'Incasso registrato con ricevuta.'
        : 'Esonero dalla richiesta PayPal. Non è stato registrato alcun incasso.'}
      data-testid="booking-deposit-status"
    >
      {label}
    </Badge>
  );
}
