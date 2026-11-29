import { describe, expect, it } from 'vitest';
import { getBookingProductSummary, getUpcomingBookings, type UpcomingBookingCandidate } from './upcoming-booking';

const now = new Date('2026-11-20T12:00:00.000Z');
const booking = (
  id: string,
  start: string,
  end: string,
  stato: UpcomingBookingCandidate['stato'] = 'confermata',
): UpcomingBookingCandidate => ({
  id,
  stato,
  dataShootingInizio: new Date(start) as never,
  dataShootingFine: new Date(end) as never,
});

describe('prossimo shooting', () => {
  it('ordina gli appuntamenti futuri per orario effettivo e prende il più vicino', () => {
    const ordered = getUpcomingBookings([
      booking('late', '2026-11-21T15:00:00.000Z', '2026-11-21T16:00:00.000Z'),
      booking('near', '2026-11-20T12:30:00.000Z', '2026-11-20T13:00:00.000Z'),
      booking('middle', '2026-11-21T09:00:00.000Z', '2026-11-21T10:00:00.000Z'),
    ], now);

    expect(ordered.map((item) => item.id)).toEqual(['near', 'middle', 'late']);
    expect(ordered[0].id).toBe('near');
  });

  it('sceglie il più vicino tra quelli visibili dopo i filtri', () => {
    const visible = [
      booking('natale-domani', '2026-11-21T09:00:00.000Z', '2026-11-21T10:00:00.000Z'),
      booking('natale-oggi', '2026-11-20T14:00:00.000Z', '2026-11-20T14:30:00.000Z'),
    ];

    expect(getUpcomingBookings(visible, now)[0].id).toBe('natale-oggi');
  });

  it('passa al successivo quando l’orario dello shooting supera il momento attuale', () => {
    const visible = [
      booking('first', '2026-11-20T12:30:00.000Z', '2026-11-20T13:00:00.000Z'),
      booking('second', '2026-11-20T13:30:00.000Z', '2026-11-20T14:00:00.000Z'),
    ];

    expect(getUpcomingBookings(visible, now)[0].id).toBe('first');
    expect(getUpcomingBookings(visible, new Date('2026-11-20T13:01:00.000Z'))[0].id).toBe('second');
  });

  it('confronta anche gli orari Firestore Timestamp e i timestamp serializzati', () => {
    const nativeTimestamp = {
      ...booking('native', '2026-11-20T12:30:00.000Z', '2026-11-20T13:00:00.000Z'),
      dataShootingInizio: { toDate: () => new Date('2026-11-20T12:30:00.000Z') } as never,
    };
    const serializedTimestamp = {
      ...booking('serialized', '2026-11-20T13:00:00.000Z', '2026-11-20T13:30:00.000Z'),
      dataShootingInizio: { _seconds: new Date('2026-11-20T13:00:00.000Z').getTime() / 1000 } as never,
    };

    expect(getUpcomingBookings([serializedTimestamp, nativeTimestamp], now).map((item) => item.id))
      .toEqual(['native', 'serialized']);
  });

  it('esclude annullate, completate e appuntamenti già iniziati o terminati', () => {
    const visible = [
      booking('cancelled', '2026-11-20T13:00:00.000Z', '2026-11-20T14:00:00.000Z', 'annullata'),
      booking('deleted', '2026-11-20T13:10:00.000Z', '2026-11-20T14:00:00.000Z', 'cancellata'),
      booking('completed', '2026-11-20T13:20:00.000Z', '2026-11-20T14:00:00.000Z', 'completata'),
      booking('started', '2026-11-20T11:00:00.000Z', '2026-11-20T12:30:00.000Z'),
      booking('past', '2026-11-20T10:00:00.000Z', '2026-11-20T11:00:00.000Z'),
    ];

    expect(getUpcomingBookings(visible, now)).toEqual([]);
  });

  it('restituisce nessun appuntamento quando non esistono slot futuri', () => {
    expect(getUpcomingBookings([
      booking('past', '2026-11-20T10:00:00.000Z', '2026-11-20T11:00:00.000Z'),
    ], now)).toEqual([]);
  });

  it('mostra il pacchetto o chiarisce che la scelta sarà fatta in studio', () => {
    expect(getBookingProductSummary({
      prodottoId: undefined,
      prodottoNome: undefined,
    })).toBe('Scelta da definire in studio');
    expect(getBookingProductSummary({
      prodottoId: undefined,
      prodottoNome: undefined,
      prodotti: [{ prodottoNome: 'Holy Night', quantita: 1 }, { prodottoNome: 'Stampe', quantita: 2 }],
    })).toBe('Holy Night, Stampe ×2');
  });

  it('mostra contenuto e quantità del bundle per il prossimo shooting', () => {
    expect(getBookingProductSummary(
      { prodottoId: 'holy-night', prodottoNome: 'Holy Night' },
      [{
        prodottoId: 'holy-night',
        prodottoNome: 'Holy Night',
        quantita: 2,
        isBundle: true,
        bundleItems: [
          { prodottoNome: 'Album', quantita: 1, numeroFoto: 20 },
          { prodottoNome: 'Stampe', quantita: 2, numeroFoto: 10 },
        ],
      }],
    )).toBe('Holy Night ×2 — contiene Album ×2, Stampe ×4');
  });

  it('recupera i componenti dal catalogo quando la prenotazione indica solo il bundle', () => {
    expect(getBookingProductSummary(
      { prodottoId: 'holy-night', prodottoNome: 'Holy Night' },
      [],
      [{
        id: 'holy-night',
        nome: 'Holy Night',
        isBundle: true,
        bundleItems: [
          { prodottoNome: 'Album', quantita: 1, numeroFoto: 20 },
          { prodottoNome: 'Stampe', quantita: 2, numeroFoto: 10 },
        ],
      }],
    )).toBe('Holy Night — contiene Album ×1, Stampe ×2');
  });

  it('preferisce i componenti salvati nella prenotazione alle modifiche successive del catalogo', () => {
    expect(getBookingProductSummary(
      {
        prodottoId: 'holy-night',
        prodottoNome: 'Holy Night',
        bundleItems: [
          { prodottoNome: 'Album originale', quantita: 1, numeroFoto: 20 },
          { prodottoNome: 'Stampe originali', quantita: 2, numeroFoto: 10 },
        ],
      },
      [{ prodottoId: 'holy-night', prodottoNome: 'Holy Night', isBundle: true }],
      [{
        id: 'holy-night',
        nome: 'Holy Night',
        isBundle: true,
        bundleItems: [
          { prodottoNome: 'Album aggiornato', quantita: 3, numeroFoto: 30 },
        ],
      }],
    )).toBe('Holy Night — contiene Album originale ×1, Stampe originali ×2');
  });

  it('non aggiunge dettagli bundle ai prodotti singoli', () => {
    expect(getBookingProductSummary(
      { prodottoId: 'album', prodottoNome: 'Album' },
      [{ prodottoId: 'album', prodottoNome: 'Album', quantita: 2 }],
      [{ id: 'album', nome: 'Album' }],
    )).toBe('Album ×2');
  });
});
