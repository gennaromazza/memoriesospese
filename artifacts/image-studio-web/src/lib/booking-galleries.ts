type BookingGallery = { active?: boolean; archivedAt?: unknown };

/**
 * Gallerie da mostrare nel pannello prenotazioni: anche quelle disattivate
 * (in controllo), altrimenti il pannello propone di crearne un doppione.
 * Quelle archiviate restano fuori. Le attive vengono per prime.
 */
export function bookingGalleries<T extends BookingGallery>(galleries: T[]): T[] {
  return galleries
    .filter((g) => g.active !== false || !g.archivedAt)
    .sort((a, b) => Number(a.active === false) - Number(b.active === false));
}
