import { beforeEach, describe, expect, it } from 'vitest';
import {
  getInitialBookingFilters,
  isCampaignFilterAvailable,
  isSavedCampaignPreferenceAvailable,
  readSavedBookingFilters,
  resetBookingFilters,
  saveBookingFilters,
  SAVED_BOOKING_FILTERS_KEY,
} from './booking-filter-preferences';

function createStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

describe('preferenze dei filtri prenotazioni', () => {
  let storage: ReturnType<typeof createStorage>;

  beforeEach(() => {
    storage = createStorage();
  });

  it('riapre la campagna e gli altri filtri salvati', () => {
    saveBookingFilters(storage, {
      campaign: 'natale-2026',
      stato: 'confermata',
      time: 'all',
      selection: 'all',
      workflow: 'all',
      sortDir: 'asc',
    });

    const reopened = getInitialBookingFilters('', readSavedBookingFilters(storage));
    expect(reopened).toMatchObject({
      campaign: 'natale-2026',
      stato: 'confermata',
      time: 'all',
      sortDir: 'asc',
    });
  });

  it('ordina cronologicamente per impostazione predefinita', () => {
    expect(getInitialBookingFilters('', null).sortDir).toBe('asc');
  });

  it('rispetta il filtro esplicito nel link senza sostituire la preferenza salvata', () => {
    saveBookingFilters(storage, { campaign: 'natale-2026', stato: 'all' });

    const fromLink = getInitialBookingFilters(
      '?campaign=carnevale&stato=confermata',
      readSavedBookingFilters(storage),
    );

    expect(fromLink).toMatchObject({
      campaign: 'carnevale',
      stato: 'confermata',
      hasExplicitFilters: true,
      campaignFromUrl: 'carnevale',
    });
    expect(readSavedBookingFilters(storage)?.campaign).toBe('natale-2026');
  });

  it('supporta il parametro italiano campagna per i link già condivisi', () => {
    expect(getInitialBookingFilters('?campagna=natale-2026', null).campaign).toBe('natale-2026');
  });

  it('azzera davvero la preferenza e torna al filtro predefinito', () => {
    saveBookingFilters(storage, { campaign: 'natale-2026' });
    resetBookingFilters(storage);

    expect(storage.getItem(SAVED_BOOKING_FILTERS_KEY)).toBeNull();
    expect(getInitialBookingFilters('', readSavedBookingFilters(storage)).campaign).toBe('active');
  });

  it('riconosce una campagna archiviata come preferenza non più valida', () => {
    const campaigns = [
      { id: 'natale-2026', attiva: false },
      { id: 'primavera', attiva: true },
    ];
    expect(isSavedCampaignPreferenceAvailable('natale-2026', campaigns)).toBe(false);
    expect(isCampaignFilterAvailable('natale-2026', campaigns)).toBe(true);
    expect(isSavedCampaignPreferenceAvailable('missing', campaigns)).toBe(false);
  });
});
