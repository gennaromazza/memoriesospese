/** Read-only association resolution. Names never establish ownership. */
import { FieldPath } from 'firebase-admin/firestore';

export function resolvePhotobookLinks(book: any, gallery: any, shipments: any[]) {
  const warnings: string[] = [];
  const jobIds = new Set<string>();
  if (book.jobId) jobIds.add(book.jobId);
  const override = book.associationOverride;
  const galleryOverride = override?.jobId === book.jobId && override?.galleryId === book.galleryId
    && override?.galleryJobId === gallery?.jobId;
  if (gallery?.jobId && !galleryOverride) jobIds.add(gallery.jobId);
  const related = shipments.filter(s => s.photobookId === book.id || s.id === book.labShipmentId);
  for (const shipment of related) {
    if (shipment.jobId) jobIds.add(shipment.jobId);
    if (shipment.photobookId && shipment.photobookId !== book.id) {
      warnings.push('La spedizione indicata appartiene a un altro fotolibro.');
    }
  }
  if (book.galleryId && !gallery) warnings.push('La galleria associata non è più disponibile.');
  if (book.labShipmentId && !related.some(s => s.id === book.labShipmentId)) {
    warnings.push('La spedizione collegata non è più disponibile.');
  }
  if (related.length > 1) warnings.push('Più spedizioni collegate: verifica quale utilizzare, senza creare un nuovo invio.');
  if (jobIds.size > 1) warnings.push('Lavoro, galleria e spedizione hanno collegamenti discordanti.');
  const shipment = related.find(s => s.id === book.labShipmentId) || (related.length === 1 ? related[0] : null);
  if (shipment && !shipment.photobookId) warnings.push('La spedizione non conferma il collegamento al fotolibro: verifica i dati storici.');
  return {
    operationalJobId: jobIds.size === 1 ? [...jobIds][0] : null,
    associationJobIds: [...jobIds],
    associationWarnings: warnings,
    associatedShipmentIds: related.map(s => s.id),
    operationalShipmentId: warnings.length ? null : shipment?.id || null,
  };
}

const IN_QUERY_BATCH_SIZE = 30;
const DOCUMENT_READ_BATCH_SIZE = 250;
export const PHOTOBOOK_SEARCH_INDEX_COLLECTION = 'photobookSearchIndex';
const PHOTOBOOK_SEARCH_INDEX_STATE_COLLECTION = 'photobookSearchIndexState';
const PHOTOBOOK_SEARCH_INDEX_VERSION = 1;
const PHOTOBOOK_SEARCH_BACKFILL_BATCH_SIZE = 250;
const PHOTOBOOK_SEARCH_CANDIDATE_BATCH_SIZE = 250;
const PHOTOBOOK_SEARCH_INDEX_WRITE_CONCURRENCY = 25;
export const PHOTOBOOK_OPERATION_PAGE_SIZE = 50;
const MAX_PHOTOBOOK_OPERATION_PAGE_SIZE = 100;

let searchIndexBackfillPromise: Promise<void> | null = null;

function normalizedPhotobookSearchFields(book: any): string[] {
  return ['name', 'clientName', 'galleryName', 'galleryId', 'jobId']
    .map(field => book[field])
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .map(value => value.toLocaleLowerCase());
}

function makeSearchGrams(value: string): string[] {
  const characters = Array.from(value);
  const grams = new Set<string>();
  for (let width = 1; width <= Math.min(3, characters.length); width += 1) {
    for (let start = 0; start <= characters.length - width; start += 1) {
      grams.add(characters.slice(start, start + width).join(''));
    }
  }
  return [...grams];
}

export function buildPhotobookSearchIndex(book: any): {
  version: number;
  fields: string[];
  grams: string[];
} {
  const fields = normalizedPhotobookSearchFields(book);
  return {
    version: PHOTOBOOK_SEARCH_INDEX_VERSION,
    fields,
    grams: [...new Set(fields.flatMap(makeSearchGrams))],
  };
}

async function indexPhotobookForSearch(db: any, id: string): Promise<void> {
  const bookRef = db.collection('photobooks').doc(id);
  const indexRef = db.collection(PHOTOBOOK_SEARCH_INDEX_COLLECTION).doc(id);
  await db.runTransaction(async (tx: any) => {
    const [indexDoc, bookDoc] = await Promise.all([tx.get(indexRef), tx.get(bookRef)]);
    if (!bookDoc.exists || indexDoc.data()?.version === PHOTOBOOK_SEARCH_INDEX_VERSION) return;
    tx.set(indexRef, buildPhotobookSearchIndex(bookDoc.data()));
  });
}

/**
 * One-time, resumable bootstrap for albums created before the search index.
 * Writes are idempotent and re-read the source document transactionally, so a
 * concurrent rename or association change cannot leave a stale index behind.
 */
export async function ensurePhotobookSearchIndex(db: any): Promise<void> {
  const stateRef = db.collection(PHOTOBOOK_SEARCH_INDEX_STATE_COLLECTION).doc('current');
  const state = await stateRef.get();
  if (state.exists && state.data()?.version === PHOTOBOOK_SEARCH_INDEX_VERSION && state.data()?.complete === true) return;
  if (searchIndexBackfillPromise) return searchIndexBackfillPromise;

  searchIndexBackfillPromise = (async () => {
    let cursor: string | null = null;
    while (true) {
      let query = db.collection('photobooks')
        .orderBy(FieldPath.documentId())
        .select('name', 'clientName', 'galleryName', 'galleryId', 'jobId')
        .limit(PHOTOBOOK_SEARCH_BACKFILL_BATCH_SIZE);
      if (cursor) query = query.startAfter(cursor);
      const page = await query.get();
      if (page.docs.length === 0) break;

      for (let offset = 0; offset < page.docs.length; offset += PHOTOBOOK_SEARCH_INDEX_WRITE_CONCURRENCY) {
        const chunk = page.docs.slice(offset, offset + PHOTOBOOK_SEARCH_INDEX_WRITE_CONCURRENCY);
        await Promise.all(chunk.map((doc: any) => indexPhotobookForSearch(db, doc.id)));
      }
      cursor = page.docs.at(-1)?.id || null;
      if (page.docs.length < PHOTOBOOK_SEARCH_BACKFILL_BATCH_SIZE) break;
    }
    await stateRef.set({
      version: PHOTOBOOK_SEARCH_INDEX_VERSION,
      complete: true,
      completedAt: new Date(),
    });
  })();

  try {
    await searchIndexBackfillPromise;
  } finally {
    searchIndexBackfillPromise = null;
  }
}

export interface PhotobookStatusCounts {
  active: number;
  printQueue: number;
  delivered: number;
}

async function readPhotobookStatusCounts(db: any): Promise<PhotobookStatusCounts> {
  const books = db.collection('photobooks');
  const [total, delivered, locked, lockedDelivered] = await Promise.all([
    books.count().get(),
    books.where('archived', '==', true).count().get(),
    books.where('locked', '==', true).count().get(),
    books.where('locked', '==', true).where('archived', '==', true).count().get(),
  ]);
  const totalCount = total.data().count;
  const deliveredCount = delivered.data().count;
  const printQueueCount = locked.data().count - lockedDelivered.data().count;
  return {
    active: Math.max(0, totalCount - deliveredCount - printQueueCount),
    printQueue: printQueueCount,
    delivered: deliveredCount,
  };
}

function uniqueStrings(values: unknown[]): string[] {
  return [...new Set(values.filter((value): value is string => typeof value === 'string' && !!value))];
}

async function readDocumentsByIds(db: any, collection: string, ids: string[]): Promise<any[]> {
  const uniqueIds = [...new Set(ids)];
  const batches: string[][] = [];
  for (let offset = 0; offset < uniqueIds.length; offset += DOCUMENT_READ_BATCH_SIZE) {
    batches.push(uniqueIds.slice(offset, offset + DOCUMENT_READ_BATCH_SIZE));
  }
  const snapshots = await Promise.all(batches.map(batch =>
    db.getAll(...batch.map(id => db.collection(collection).doc(id))),
  ));
  return snapshots.flat().filter((snapshot: any) => snapshot.exists)
    .map((snapshot: any) => ({ id: snapshot.id, ...snapshot.data() }));
}

async function readDocumentsWhereIn(db: any, collection: string, field: string, values: string[]): Promise<any[]> {
  const uniqueValues = [...new Set(values)];
  const batches: string[][] = [];
  for (let offset = 0; offset < uniqueValues.length; offset += IN_QUERY_BATCH_SIZE) {
    batches.push(uniqueValues.slice(offset, offset + IN_QUERY_BATCH_SIZE));
  }
  const snapshots = await Promise.all(batches.map(batch =>
    db.collection(collection).where(field, 'in', batch).get(),
  ));
  return snapshots.flatMap((snapshot: any) =>
    snapshot.docs.map((doc: any) => ({ id: doc.id, ...doc.data() })),
  );
}

function entriesFromSnapshot(snapshot: any): any[] {
  return snapshot.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
}

/**
 * Resolves operational links only for the requested records. Reverse historical
 * links are looked up by their indexed foreign keys; GETs never repair data.
 */
export function readPhotobookOperations(
  db: any,
  options: { jobId: string },
): Promise<any[]>;
export function readPhotobookOperations(
  db: any,
  options?: { cursor?: string | null; pageSize?: number; jobId?: undefined; search?: string },
): Promise<{
  photobooks: any[];
  nextCursor: string | null;
  hasMore: boolean;
  totalCount?: number;
  statusCounts?: PhotobookStatusCounts;
}>;
export async function readPhotobookOperations(
  db: any,
  options: { jobId?: string; cursor?: string | null; pageSize?: number; search?: string } = {},
): Promise<any[] | {
  photobooks: any[];
  nextCursor: string | null;
  hasMore: boolean;
  totalCount?: number;
  statusCounts?: PhotobookStatusCounts;
}> {
  let entries: any[];
  let nextCursor: string | null = null;
  let hasMore = false;
  let totalCount: number | undefined;
  let statusCounts: PhotobookStatusCounts | undefined;

  if (options.jobId) {
    const [directBooks, linkedGalleries, jobShipments] = await Promise.all([
      db.collection('photobooks').where('jobId', '==', options.jobId).get(),
      db.collection('galleries').where('jobId', '==', options.jobId).get(),
      db.collection('labShipments').where('jobId', '==', options.jobId).get(),
    ]);
    const galleryIds = linkedGalleries.docs.map((doc: any) => doc.id);
    const galleryBooks = galleryIds.length
      ? await readDocumentsWhereIn(db, 'photobooks', 'galleryId', galleryIds)
      : [];
    const shipmentBookIds = uniqueStrings(jobShipments.docs.map((doc: any) => doc.data()?.photobookId));
    const shipmentIds = jobShipments.docs.map((doc: any) => doc.id);
    const [shipmentBooks, booksLinkedFromShipment] = await Promise.all([
      readDocumentsByIds(db, 'photobooks', shipmentBookIds),
      readDocumentsWhereIn(db, 'photobooks', 'labShipmentId', shipmentIds),
    ]);
    const unique = new Map<string, any>();
    for (const entry of [
      ...entriesFromSnapshot(directBooks),
      ...galleryBooks,
      ...shipmentBooks,
      ...booksLinkedFromShipment,
    ]) unique.set(entry.id, entry);
    entries = [...unique.values()];
  } else {
    const pageSize = Math.min(
      MAX_PHOTOBOOK_OPERATION_PAGE_SIZE,
      Math.max(1, Math.floor(options.pageSize || PHOTOBOOK_OPERATION_PAGE_SIZE)),
    );
    const search = options.search?.trim().toLocaleLowerCase() || '';
    if (search) {
      await ensurePhotobookSearchIndex(db);
      const gram = Array.from(search).slice(0, 3).join('');
      const matches: any[] = [];
      let searchCount = 0;
      let scannedAfter = options.cursor || null;
      let finished = false;

      while (!finished) {
        let query = db.collection(PHOTOBOOK_SEARCH_INDEX_COLLECTION)
          .where('grams', 'array-contains', gram)
          .orderBy(FieldPath.documentId())
          .limit(PHOTOBOOK_SEARCH_CANDIDATE_BATCH_SIZE);
        if (scannedAfter) query = query.startAfter(scannedAfter);
        const snapshot = await query.get();
        if (snapshot.docs.length === 0) break;

        for (const doc of snapshot.docs) {
          scannedAfter = doc.id;
          const fields = doc.data()?.fields;
          if (!Array.isArray(fields) || !fields.some((field: unknown) =>
            typeof field === 'string' && field.includes(search))) continue;
          if (!options.cursor) searchCount += 1;
          if (matches.length < pageSize + 1) matches.push({ id: doc.id });
          if (options.cursor && matches.length > pageSize) {
            finished = true;
            break;
          }
        }
        if (snapshot.docs.length < PHOTOBOOK_SEARCH_CANDIDATE_BATCH_SIZE) finished = true;
      }

      hasMore = matches.length > pageSize;
      const page = matches.slice(0, pageSize);
      nextCursor = hasMore ? page.at(-1)?.id || null : null;
      entries = await readDocumentsByIds(db, 'photobooks', page.map(book => book.id));
      const entriesById = new Map(entries.map((entry: any) => [entry.id, entry]));
      entries = page.map(book => entriesById.get(book.id)).filter(Boolean);
      if (!options.cursor) {
        totalCount = searchCount;
        statusCounts = await readPhotobookStatusCounts(db);
      }
    } else {
      // This is keyset pagination over document IDs, not a snapshot: inserts after
      // the cursor may appear on later pages; inserts at/before it are not revisited.
      let query = db.collection('photobooks')
        .orderBy(FieldPath.documentId())
        .limit(pageSize + 1);
      if (options.cursor) query = query.startAfter(options.cursor);
      const [snapshot, countSnapshot, statusCountResult] = await Promise.all([
        query.get(),
        options.cursor ? Promise.resolve(null) : db.collection('photobooks').count().get(),
        options.cursor ? Promise.resolve(undefined) : readPhotobookStatusCounts(db),
      ]);
      if (countSnapshot) totalCount = countSnapshot.data().count;
      statusCounts = statusCountResult;
      hasMore = snapshot.docs.length > pageSize;
      const page = snapshot.docs.slice(0, pageSize);
      nextCursor = hasMore ? page.at(-1)?.id || null : null;
      entries = page.map((doc: any) => ({ id: doc.id, ...doc.data() }));
    }
  }

  const bookIds = entries.map((book: any) => book.id);
  const galleryIds = uniqueStrings(entries.map((book: any) => book.galleryId));
  const linkedShipmentIds = uniqueStrings(entries.map((book: any) => book.labShipmentId));
  const [galleries, shipmentsByBook] = await Promise.all([
    readDocumentsByIds(db, 'galleries', galleryIds),
    readDocumentsWhereIn(db, 'labShipments', 'photobookId', bookIds),
  ]);
  const knownShipmentIds = new Set(shipmentsByBook.map((shipment: any) => shipment.id));
  const linkedShipments = await readDocumentsByIds(
    db,
    'labShipments',
    linkedShipmentIds.filter(id => !knownShipmentIds.has(id)),
  );
  const galleryMap = new Map(galleries.map((gallery: any) => [gallery.id, gallery]));
  const shipmentMap = new Map<string, any>();
  for (const shipment of [...shipmentsByBook, ...linkedShipments]) shipmentMap.set(shipment.id, shipment);
  const resolved = entries.map((book: any) => ({
    ...book,
    ...resolvePhotobookLinks(
      book,
      galleryMap.get(book.galleryId),
      [...shipmentMap.values()].filter((shipment: any) =>
        shipment.photobookId === book.id || shipment.id === book.labShipmentId,
      ),
    ),
  }));

  return options.jobId ? resolved : { photobooks: resolved, nextCursor, hasMore, totalCount, statusCounts };
}
