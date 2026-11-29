import { describe, expect, it } from 'vitest';
import { printOrderStatusLabel } from './order-display';

describe('print order status labels', () => {
  it('identifies delivery outside the online shop without suggesting lab production', () => {
    expect(printOrderStatusLabel('delivered', true))
      .toBe('Consegnato fuori dal negozio online');
  });

  it('keeps the ordinary delivered status unchanged', () => {
    expect(printOrderStatusLabel('delivered', false)).toBe('Consegnato');
  });

  it('does not apply the outside-shop label to other fulfillment states', () => {
    expect(printOrderStatusLabel('sent_to_laboratory', true)).toBe('Inviato al laboratorio');
  });
});
