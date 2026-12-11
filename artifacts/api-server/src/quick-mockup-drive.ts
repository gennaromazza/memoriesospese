const DRIVE_ID_PATTERN = /^[a-zA-Z0-9_-]{5,}$/;

/** Accepts a Drive folder URL or a raw folder ID, but not a file link. */
export function parseDriveFolderId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!input || input.length > 2048) return null;

  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.hostname !== 'drive.google.com') return null;
    const pathMatch = url.pathname.match(/\/folders\/([^/]+)/);
    const folderViewId = url.pathname === '/folderview' ? url.searchParams.get('id') : null;
    const id = pathMatch?.[1] || folderViewId;
    return id && DRIVE_ID_PATTERN.test(id) ? id : null;
  } catch {
    return DRIVE_ID_PATTERN.test(input) ? input : null;
  }
}
