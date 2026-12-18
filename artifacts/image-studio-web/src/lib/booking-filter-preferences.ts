export const SAVED_BOOKING_FILTERS_KEY = 'bookingsManagerSavedFilters';

export interface SavedBookingFilters {
  stato?: string;
  time?: string;
  workflow?: string;
  selection?: 'all' | 'approved';
  campaign?: string;
  sortDir?: 'asc' | 'desc';
}

export type BookingTimeFilter =
  | 'all'
  | 'upcoming'
  | 'past'
  | 'today'
  | 'tomorrow'
  | 'yesterday'
  | 'last-week'
  | 'next-week'
  | 'next-month';

export interface InitialBookingFilters {
  stato: string;
  search: string;
  time: BookingTimeFilter;
  workflow: string;
  selection: 'all' | 'approved';
  campaign: string;
  sortDir: 'asc' | 'desc';
  page: number;
  hasExplicitFilters: boolean;
  campaignFromUrl: string | null;
}

type BookingFilterStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function readSavedBookingFilters(storage: BookingFilterStorage): SavedBookingFilters | null {
  try {
    const raw = storage.getItem(SAVED_BOOKING_FILTERS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as SavedBookingFilters
      : null;
  } catch {
    return null;
  }
}

export function saveBookingFilters(storage: BookingFilterStorage, filters: SavedBookingFilters): void {
  storage.setItem(SAVED_BOOKING_FILTERS_KEY, JSON.stringify(filters));
}

export function resetBookingFilters(storage: BookingFilterStorage): void {
  storage.removeItem(SAVED_BOOKING_FILTERS_KEY);
}

export function getInitialBookingFilters(
  search: string,
  savedFilters: SavedBookingFilters | null,
): InitialBookingFilters {
  const params = new URLSearchParams(search);
  const filterKeys = ['stato', 'search', 'time', 'workflow', 'selection', 'campaign', 'campagna'];
  const hasExplicitFilters = filterKeys.some((key) => params.has(key));
  const hasExplicitSearch = Boolean(params.get('search')?.trim());
  const campaignFromUrl = params.has('campaign')
    ? params.get('campaign')
    : params.has('campagna')
      ? params.get('campagna')
      : null;
  const parsedPage = Number.parseInt(params.get('page') || '1', 10);
  const rawTime = params.get('time') || savedFilters?.time;
  const allowedTimes: BookingTimeFilter[] = [
    'all', 'upcoming', 'past', 'today', 'tomorrow', 'yesterday',
    'last-week', 'next-week', 'next-month',
  ];

  // Un parametro URL sovrascrive solo il filtro che specifica, mantenendo
  // la campagna e gli altri filtri salvati per tutto ciò che non è nell'URL
  // (es. un segnalibro o riapertura con `?time=all` non deve azzerare la campagna salvata).
  // Solo una ricerca esplicita nell'URL (`?search=...` senza `campaign`) cerca su tutte le campagne.
  const resolvedCampaign = campaignFromUrl
    || (hasExplicitSearch ? 'all' : savedFilters?.campaign)
    || 'active';

  return {
    stato: params.get('stato') || savedFilters?.stato || 'all',
    search: params.get('search') || '',
    time: allowedTimes.includes(rawTime as BookingTimeFilter) ? rawTime as BookingTimeFilter : 'all',
    workflow: params.get('workflow') || savedFilters?.workflow || 'all',
    selection: params.has('selection')
      ? (params.get('selection') === 'approved' ? 'approved' : 'all')
      : savedFilters?.selection || 'all',
    campaign: resolvedCampaign,
    sortDir: savedFilters?.sortDir === 'desc' ? 'desc' : 'asc',
    page: Number.isNaN(parsedPage) || parsedPage < 1 ? 1 : parsedPage,
    hasExplicitFilters,
    campaignFromUrl,
  };
}

export function isSavedCampaignPreferenceAvailable(
  campaignFilter: string,
  campaigns: Array<{ id: string; attiva: boolean }>,
): boolean {
  return isCampaignFilterAvailable(campaignFilter, campaigns);
}

export function isCampaignFilterAvailable(
  campaignFilter: string,
  campaigns: Array<{ id: string; attiva: boolean }>,
): boolean {
  if (campaignFilter === 'active' || campaignFilter === 'all') return true;
  return campaigns.some((campaign) => campaign.id === campaignFilter);
}
