import { describe, expect, it } from 'vitest';
import { filterPhotobookSections } from './photobook-list-filter';

const books = [
  {
    id: 'active',
    locked: false,
    name: 'Matrimonio Luca',
    clientName: 'Luca',
    galleryName: 'Matrimonio Luca',
    galleryId: 'gallery-1',
    jobId: 'job-1',
    currentVersion: 1,
    associationWarnings: undefined,
    approval: undefined,
  },
  {
    id: 'alice',
    locked: true,
    name: 'Battesimo Alice',
    clientName: 'Famiglia Rossi',
    galleryName: 'Battesimo Alice',
    galleryId: 'gallery-2',
    jobId: 'job-2',
    currentVersion: 1,
    associationWarnings: ['La galleria è già collegata a un altro lavoro.'],
    approval: undefined,
  },
  {
    id: 'standalone',
    locked: true,
    name: 'Album autonomo',
    clientName: 'Famiglia Bianchi',
    galleryName: undefined,
    galleryId: undefined,
    jobId: undefined,
    currentVersion: 1,
    associationWarnings: undefined,
    approval: undefined,
  },
];

describe('filterPhotobookSections', () => {
  it('separa i consegnati da lista e coda senza perdere la ricerca', () => {
    const delivered = { ...books[1], archived: true };
    const result = filterPhotobookSections([books[0], delivered, books[2]], 'alice', 'all', new Map());
    expect(result.activeBooks.map(b => b.id)).toEqual(['active']);
    expect(result.archivedBooks.map(b => b.id)).toEqual(['standalone']);
    expect(result.deliveredBooks.map(b => b.id)).toEqual(['alice']);
    expect(result.visibleDeliveredBooks.map(b => b.id)).toEqual(['alice']);
    expect(result.hasArchivedSearchMatches).toBe(false);
  });

  it('ripristinare un consegnato bloccato lo riporta solo nella coda', () => {
    const result = filterPhotobookSections([{ ...books[1], archived: false }], '', 'all', new Map());
    expect(result.deliveredBooks).toEqual([]);
    expect(result.activeBooks).toEqual([]);
    expect(result.archivedBooks.map(b => b.id)).toEqual(['alice']);
  });
  it('trova i fotolibri in coda di stampa e segnala che la coda va aperta', () => {
    const result = filterPhotobookSections(books, 'battesimo alice', 'all', new Map());
    expect(result.visibleArchivedLinkedBooks.map((book) => book.id)).toEqual(['alice']);
    expect(result.visibleArchivedStandaloneBooks).toEqual([]);
    expect(result.hasArchivedSearchMatches).toBe(true);
  });

  it('filtra anche i fotolibri autonomi archiviati', () => {
    const result = filterPhotobookSections(books, 'famiglia bianchi', 'all', new Map());
    expect(result.visibleArchivedStandaloneBooks.map((book) => book.id)).toEqual(['standalone']);
    expect(result.hasArchivedSearchMatches).toBe(true);
  });

  it('non apre la coda se la ricerca trova solo album attivi', () => {
    const result = filterPhotobookSections(books, 'luca', 'all', new Map());
    expect(result.visibleLinkedBooks.map((book) => book.id)).toEqual(['active']);
    expect(result.hasArchivedSearchMatches).toBe(false);
  });

  it('filtra gli avvisi dei collegamenti in coda e nell’archivio consegnati', () => {
    const delivered = {
      ...books[0],
      id: 'delivered',
      archived: true,
      associationWarnings: [
        'La galleria è già collegata a un altro lavoro.',
        'I clienti della galleria non coincidono con quelli del lavoro selezionato.',
      ],
    };
    const result = filterPhotobookSections(
      [...books, delivered],
      '',
      'associations',
      new Map(),
    );

    expect(result.visibleArchivedLinkedBooks.map((book) => book.id)).toEqual(['alice']);
    expect(result.visibleDeliveredBooks.map((book) => book.id)).toEqual(['delivered']);
    expect(result.visibleLinkedBooks).toEqual([]);
    expect(result.visibleStandaloneBooks).toEqual([]);
  });
});
