export interface PhotoViewerState<T extends { id: string } = { id: string }> {
  photos: T[];
  index: number;
}

/**
 * Rimuove una foto eliminata dallo stato del viewer mantenendolo aperto sulla
 * foto successiva (o sulla precedente se era l'ultima), oppure chiudendolo
 * (null) se non restano foto.
 */
export function removePhotoFromViewer<T extends { id: string }>(
  viewer: PhotoViewerState<T> | null,
  photoId: string,
): PhotoViewerState<T> | null {
  if (!viewer) return null;
  const removedIndex = viewer.photos.findIndex((p) => p.id === photoId);
  if (removedIndex === -1) return viewer;

  const nextPhotos = viewer.photos.filter((p) => p.id !== photoId);
  if (nextPhotos.length === 0) return null;

  let nextIndex = viewer.index;
  if (removedIndex < viewer.index) {
    nextIndex = viewer.index - 1;
  } else if (nextIndex >= nextPhotos.length) {
    nextIndex = nextPhotos.length - 1;
  }

  return { photos: nextPhotos, index: nextIndex };
}
