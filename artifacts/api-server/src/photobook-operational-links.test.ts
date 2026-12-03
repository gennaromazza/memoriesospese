import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  buildPhotobookSearchIndex,
  ensurePhotobookSearchIndex,
  PHOTOBOOK_SEARCH_INDEX_COLLECTION,
  resolvePhotobookLinks,
  readPhotobookOperations,
} from './photobook-operational-links.js';

const routeTestState = vi.hoisted(() => ({
  db: null as any,
  reads: null as {
    documents: number;
    fullDocumentReads: number;
    fullDocumentReadsByCollection: Record<string, number>;
    aggregations: number;
    queries: Array<{ collection: string; count: number; selectedFields?: string[] }>;
  } | null,
  email: 'gennaro.mazzacane@gmail.com',
}));

vi.mock('./firebase-admin.js', () => ({
  db: {
    collection: (...args: any[]) => routeTestState.db.collection(...args),
    getAll: (...args: any[]) => routeTestState.db.getAll(...args),
    runTransaction: (...args: any[]) => routeTestState.db.runTransaction(...args),
    batch: (...args: any[]) => routeTestState.db.batch(...args),
  },
  storage: { bucket: () => ({ name: 'test-bucket' }) },
  FieldValue: { serverTimestamp: () => new Date() },
}));
vi.mock('./google-drive.js', () => ({
  findOrCreateLabParentFolder: vi.fn(),
  createShipmentFolder: vi.fn(),
  uploadStreamToDriveFolder: vi.fn(),
  deleteDriveFile: vi.fn(),
}));
vi.mock('./email-routes.js', () => ({
  authenticateFirebase: (req: any, _res: unknown, next: () => void) => {
    req.user = { email: routeTestState.email };
    next();
  },
  sendGmailEmail: vi.fn(),
  getSiteBaseUrl: vi.fn(() => 'https://example.test'),
}));
vi.mock('./photobook-gallery.js', () => ({
  loadGalleryPhotoDocs: vi.fn(),
  listGalleryPhotosPublic: vi.fn(),
  loadGalleryChapters: vi.fn(),
}));
vi.mock('./lab-shipment-instructions.js', () => ({
  refreshLabShipmentInstructions: vi.fn(),
}));
import photobookRoutes from './photobook-routes.js';

describe('read-only operational links', () => {
  it('resolves a gallery-only legacy association and a reverse shipment link without mutation', () => {
    const book = { id: 'b', galleryId: 'g' };
    expect(resolvePhotobookLinks(book, { jobId: 'job' }, [{ id: 's', photobookId: 'b', jobId: 'job' }])).toMatchObject({
      operationalJobId: 'job', operationalShipmentId: 's', associatedShipmentIds: ['s'], associationWarnings: [],
    });
    expect(book).toEqual({ id: 'b', galleryId: 'g' });
  });
  it('keeps standalone books independent and never matches a generic shipment by name', () => {
    expect(resolvePhotobookLinks({ id: 'b', name: 'Album' }, null, [{ id: 'generic', descrizione: 'Album', jobId: 'job' }]))
      .toMatchObject({ operationalJobId: null, associatedShipmentIds: [], operationalShipmentId: null });
  });
  it('reports conflicting jobs and missing or multiple shipments instead of guessing', () => {
    const conflict = resolvePhotobookLinks({ id: 'b', jobId: 'a', labShipmentId: 'missing' }, { jobId: 'b' }, []);
    expect(conflict.operationalJobId).toBeNull();
    expect(conflict.associationWarnings).toHaveLength(2);
    const multiple = resolvePhotobookLinks({ id: 'b' }, null, [{ id: 's1', photobookId: 'b' }, { id: 's2', photobookId: 'b' }]);
    expect(multiple.operationalShipmentId).toBeNull();
    expect(multiple.associationWarnings).toHaveLength(1);
  });
  it('accepts only an override confirmed against the exact current gallery association', () => {
    const book = { id: 'b', jobId: 'job', galleryId: 'g', associationOverride: { jobId: 'job', galleryId: 'g', galleryJobId: 'old' } };
    expect(resolvePhotobookLinks(book, { jobId: 'old' }, []).associationWarnings).toEqual([]);
    expect(resolvePhotobookLinks(book, { jobId: 'changed' }, []).operationalJobId).toBeNull();
  });
  it('blocks a linked shipment owned by another book', () => {
    expect(resolvePhotobookLinks({ id: 'b', labShipmentId: 's' }, null, [{ id: 's', photobookId: 'other' }]).operationalShipmentId).toBeNull();
  });
});

describe('photobook search index backfill', () => {
  it('indexes legacy books once and stores searchable fields with their partial-match grams', async () => {
    const { db, reads } = measuredDb({
      photobooks: {
        legacy: { name: 'Album Rossi', clientName: 'Famiglia Bianchi', galleryId: 'g-1' },
        second: { name: 'Matrimonio Luca' },
      },
    });

    expect(buildPhotobookSearchIndex({ name: 'Album Rossi' })).toMatchObject({
      fields: ['album rossi'],
      grams: expect.arrayContaining(['a', 'al', 'alb', 'ros']),
    });
    await ensurePhotobookSearchIndex(db);

    const index = await db.collection(PHOTOBOOK_SEARCH_INDEX_COLLECTION).doc('legacy').get();
    expect(index.data()).toMatchObject({
      fields: ['album rossi', 'famiglia bianchi', 'g-1'],
      grams: expect.arrayContaining(['fam', 'bia', 'g-']),
    });
    const scannedPages = reads.queries.filter(query => query.collection === 'photobooks').length;
    await ensurePhotobookSearchIndex(db);
    expect(reads.queries.filter(query => query.collection === 'photobooks')).toHaveLength(scannedPages);
  });
});

function measuredDb(seed: Record<string, Record<string, any>>) {
  const reads = {
    documents: 0,
    fullDocumentReads: 0,
    fullDocumentReadsByCollection: {} as Record<string, number>,
    aggregations: 0,
    queries: [] as Array<{ collection: string; count: number; selectedFields?: string[] }>,
  };
  const matchesFilters = (name: string, filters: Array<[string, string, unknown]>) =>
    Object.entries(seed[name] || {}).filter(([id, value]) => filters.every(([field, operator, expected]) =>
      operator === '==' ? value[field] === expected
        : operator === 'in' && Array.isArray(expected) ? expected.includes(value[field])
          : operator === 'array-contains' && Array.isArray(value[field]) ? value[field].includes(expected)
          : false,
    )).map(([id, value]) => ({ id, value }));
  const readDocument = (collection: string, id: string) => {
    reads.documents += 1;
    reads.fullDocumentReads += 1;
    reads.fullDocumentReadsByCollection[collection] = (reads.fullDocumentReadsByCollection[collection] || 0) + 1;
    const value = seed[collection]?.[id];
    return { id, exists: value !== undefined, ref: docRef(collection, id), data: () => value && structuredClone(value) };
  };
  let generatedId = 0;
  const docRef = (name: string, id: string) => ({
    id,
    collectionName: name,
    get: async () => readDocument(name, id),
    set: async (value: any) => {
      seed[name] ||= {};
      seed[name][id] = structuredClone(value);
    },
    collection: () => ({
      get: async () => ({ docs: [], size: 0 }),
    }),
  });
  const applyWrites = (writes: Array<{ type: string; ref: any; value?: any }>) => {
    for (const write of writes) {
      seed[write.ref.collectionName] ||= {};
      if (write.type === 'delete') delete seed[write.ref.collectionName][write.ref.id];
      else if (write.type === 'update') Object.assign(seed[write.ref.collectionName][write.ref.id], write.value);
      else seed[write.ref.collectionName][write.ref.id] = structuredClone(write.value);
    }
  };
  const collectionRef = (name: string, state: {
    filters: Array<[string, string, unknown]>;
    pageSize?: number;
    after?: string;
    orderBy?: boolean;
    selectedFields?: string[];
  }): any => ({
    doc: (id?: string) => docRef(name, id || `generated-${++generatedId}`),
    add: async (value: any) => {
      const ref = docRef(name, `generated-${++generatedId}`);
      await ref.set(value);
      return ref;
    },
    where: (field: string, operator: string, value: unknown) =>
      collectionRef(name, { ...state, filters: [...state.filters, [field, operator, value]] }),
    count: () => ({
      get: async () => {
        reads.aggregations += 1;
        return { data: () => ({ count: matchesFilters(name, state.filters).length }) };
      },
    }),
    orderBy: () => collectionRef(name, { ...state, orderBy: true }),
    select: (...fields: string[]) => collectionRef(name, { ...state, selectedFields: fields }),
    limit: (value: number) => collectionRef(name, { ...state, pageSize: value }),
    startAfter: (value: string) => collectionRef(name, { ...state, after: value }),
    get: async () => {
      let docs = matchesFilters(name, state.filters)
        .map(({ id, value }) => ({ id, data: () => structuredClone(value) }));
      if (state.orderBy) docs.sort((a, b) => a.id.localeCompare(b.id));
      if (state.after) docs = docs.filter(doc => doc.id > state.after!);
      if (state.pageSize) docs = docs.slice(0, state.pageSize);
      reads.documents += docs.length;
      reads.queries.push({ collection: name, count: docs.length, selectedFields: state.selectedFields });
      return {
        docs: docs.map(doc => ({
          ...doc,
          data: () => {
            const value = doc.data();
            return state.selectedFields
              ? Object.fromEntries(state.selectedFields.filter(field => field in value).map(field => [field, value[field]]))
              : value;
          },
        })),
      };
    },
  });
  return {
    reads,
    db: {
      collection: (name: string) => collectionRef(name, { filters: [] }),
      getAll: async (...refs: Array<{ get: () => Promise<any> }>) => Promise.all(refs.map(ref => ref.get())),
      runTransaction: async (callback: (tx: any) => Promise<any>) => {
        const writes: Array<{ type: string; ref: any; value?: any }> = [];
        const result = await callback({
          get: (ref: any) => ref.get(),
          set: (ref: any, value: any) => writes.push({ type: 'set', ref, value }),
          update: (ref: any, value: any) => writes.push({ type: 'update', ref, value }),
          delete: (ref: any) => writes.push({ type: 'delete', ref }),
        });
        applyWrites(writes);
        return result;
      },
      batch: () => {
        const writes: Array<{ type: string; ref: any; value?: any }> = [];
        return {
          set: (ref: any, value: any) => { writes.push({ type: 'set', ref, value }); return undefined; },
          update: (ref: any, value: any) => { writes.push({ type: 'update', ref, value }); return undefined; },
          delete: (ref: any) => { writes.push({ type: 'delete', ref }); return undefined; },
          commit: async () => applyWrites(writes),
        };
      },
    },
  };
}

describe('readPhotobookOperations targeted reads', () => {
  it('preserves direct, gallery-only, and reverse-shipment job links without scanning unrelated records', async () => {
    const seed: Record<string, Record<string, any>> = {
      photobooks: {
        direct: { jobId: 'job', galleryId: 'direct-gallery' },
        galleryOnly: { galleryId: 'job-gallery' },
        shipmentOnly: {},
        reverseOnly: { labShipmentId: 'reverse-only-shipment' },
        ...Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`other-${i}`, { jobId: `other-job-${i}` }])),
      },
      galleries: {
        'direct-gallery': { jobId: 'job' },
        'job-gallery': { jobId: 'job' },
        ...Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`other-gallery-${i}`, { jobId: `other-job-${i}` }])),
      },
      labShipments: {
        'reverse-shipment': { photobookId: 'shipmentOnly', jobId: 'job' },
        'direct-shipment': { photobookId: 'direct', jobId: 'job' },
        'reverse-only-shipment': { jobId: 'job' },
        ...Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`other-shipment-${i}`, { photobookId: `other-${i}`, jobId: `other-job-${i}` }])),
      },
    };
    const { db, reads } = measuredDb(seed);
    const before = structuredClone(seed);

    const result = await readPhotobookOperations(db, { jobId: 'job' });
    const allShipments = Object.entries(seed.labShipments).map(([id, data]) => ({ id, ...data }));
    const expected = Object.entries(seed.photobooks)
      .map(([id, book]) => ({
        id,
        ...book,
        ...resolvePhotobookLinks(
          { id, ...book },
          book.galleryId ? seed.galleries[book.galleryId] : undefined,
          allShipments,
        ),
      }))
      .filter(book => book.associationJobIds.includes('job'));

    expect(result).toEqual(expected);
    expect(result).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'direct', operationalJobId: 'job', associatedShipmentIds: ['direct-shipment'] }),
      expect.objectContaining({ id: 'galleryOnly', operationalJobId: 'job' }),
      expect.objectContaining({ id: 'shipmentOnly', operationalJobId: 'job', associatedShipmentIds: ['reverse-shipment'] }),
      expect.objectContaining({ id: 'reverseOnly', operationalJobId: 'job', associatedShipmentIds: ['reverse-only-shipment'] }),
    ]));
    expect(result).toHaveLength(4);
    expect(reads.documents).toBeLessThan(20);
    expect(reads.queries.every(query => query.count < 10)).toBe(true);
    expect(seed).toEqual(before);
  });

  it('pages a large general list and reads only the current page', async () => {
    const seed = {
      photobooks: Object.fromEntries(Array.from({ length: 180 }, (_, i) => [`book-${String(i).padStart(3, '0')}`, { name: `Album ${i}` }])),
      galleries: {},
      labShipments: {},
    };
    const { db, reads } = measuredDb(seed);
    const first = await readPhotobookOperations(db, { pageSize: 25 });
    expect(first.photobooks).toHaveLength(25);
    expect(first.hasMore).toBe(true);
    expect(first.totalCount).toBe(180);
    expect(first.statusCounts).toEqual({ active: 180, printQueue: 0, delivered: 0 });
    expect(reads.aggregations).toBe(5);
    expect(reads.documents).toBe(26); // 25 records plus the look-ahead row.

    const ids = [...first.photobooks.map(book => book.id)];
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await readPhotobookOperations(db, { pageSize: 25, cursor });
      expect(page.totalCount).toBeUndefined();
      ids.push(...page.photobooks.map(book => book.id));
      cursor = page.nextCursor;
    }
    expect(ids).toHaveLength(180);
    expect(new Set(ids).size).toBe(180);
    expect(ids).toEqual(Object.keys(seed.photobooks).sort());
  });

  it('counts active, print-queue, and delivered books with aggregates, including legacy archived flags', async () => {
    const seed = {
      photobooks: {
        activeLinked: { jobId: 'job', locked: false },
        activeStandalone: { locked: false },
        activeLegacy: {},
        queuedLinked: { galleryId: 'gallery', locked: true },
        queuedStandalone: { locked: true, archived: false },
        deliveredLinked: { jobId: 'job', locked: true, archived: true },
        deliveredStandalone: { archived: true },
      },
      galleries: {},
      labShipments: {},
    };
    const { db, reads } = measuredDb(seed);

    const result = await readPhotobookOperations(db, { pageSize: 2 });

    expect(result.statusCounts).toEqual({ active: 3, printQueue: 2, delivered: 2 });
    expect(result.photobooks).toHaveLength(2);
    expect(reads.aggregations).toBe(5);
    expect(reads.documents).toBe(3);
  });

  it('keeps the document-ID cursor stable when books are inserted or deleted between pages', async () => {
    const seed = {
      photobooks: {
        a: { name: 'Album A' },
        b: { name: 'Album B' },
        c: { name: 'Album C' },
        d: { name: 'Album D' },
        e: { name: 'Album E' },
      } as Record<string, { name: string }>,
      galleries: {},
      labShipments: {},
    };
    const { db } = measuredDb(seed);

    const first = await readPhotobookOperations(db, { pageSize: 2 });
    expect(first.photobooks.map(book => book.id)).toEqual(['a', 'b']);
    expect(first.nextCursor).toBe('b');

    // New IDs before the cursor are not revisited; IDs after it can appear.
    // Removing an already-returned row does not move the cursor; deleting an
    // unseen row means it will not be returned.
    delete seed.photobooks.a;
    delete seed.photobooks.d;
    seed.photobooks.aa = { name: 'Inserted before cursor' };
    seed.photobooks.c0 = { name: 'Inserted after cursor' };

    const second = await readPhotobookOperations(db, { pageSize: 2, cursor: first.nextCursor });
    expect(second.photobooks.map(book => book.id)).toEqual(['c', 'c0']);
    expect(second.photobooks.map(book => book.id)).not.toEqual(expect.arrayContaining(['a', 'b', 'd', 'aa']));
    expect(second.nextCursor).toBe('c0');
    expect(second.hasMore).toBe(true);

    const third = await readPhotobookOperations(db, { pageSize: 2, cursor: second.nextCursor });
    expect(third.photobooks.map(book => book.id)).toEqual(['e']);
    expect(third.hasMore).toBe(false);
  });
});

describe('admin photobook list route pagination', () => {
  let server: ReturnType<ReturnType<typeof express>['listen']>;
  let baseUrl: string;

  beforeEach(async () => {
    const { db, reads } = measuredDb({
      photobooks: {
        a: { name: 'Active A', locked: false, archived: false },
        b: { name: 'Print queue A', clientName: 'Alice Rossi', locked: true, archived: false },
        c: { name: 'Delivered A', locked: true, archived: true },
        d: { name: 'Battesimo Alice', clientName: 'Famiglia Rossi', locked: false, archived: false },
        e: { name: 'Delivered B', locked: false, archived: true },
        f: { name: 'Print queue B', locked: true, archived: false },
      },
      galleries: {},
      jobs: { 'job-1': { clientNames: ['Alice Rossi'] } },
      labShipments: {},
    });
    routeTestState.db = db;
    routeTestState.reads = reads;
    routeTestState.email = 'gennaro.mazzacane@gmail.com';

    const app = express();
    app.use(express.json());
    app.use('/api/photobooks', photobookRoutes);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it('returns all status totals on the first page and skips global counts on later pages', async () => {
    const firstResponse = await fetch(`${baseUrl}/api/photobooks?limit=2`);
    expect(firstResponse.status).toBe(200);
    const firstPage = await firstResponse.json() as {
      photobooks: unknown[];
      totalCount?: number;
      statusCounts?: { active: number; printQueue: number; delivered: number };
      nextCursor: string | null;
    };
    expect(firstPage.photobooks).toHaveLength(2);
    expect(firstPage.totalCount).toBe(6);
    expect(firstPage.statusCounts).toEqual({ active: 2, printQueue: 2, delivered: 2 });

    expect(routeTestState.reads?.aggregations).toBe(5);
    const nextResponse = await fetch(
      `${baseUrl}/api/photobooks?limit=2&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
    );
    expect(nextResponse.status).toBe(200);
    const nextPage = await nextResponse.json() as {
      photobooks: unknown[];
      totalCount?: number;
      statusCounts?: { active: number; printQueue: number; delivered: number };
    };
    expect(nextPage.photobooks).toHaveLength(2);
    expect(nextPage.totalCount).toBeUndefined();
    expect(nextPage.statusCounts).toBeUndefined();
    // First page uses one total count and four status aggregates. The next
    // page must not issue any additional global aggregation reads.
    expect(routeTestState.reads?.aggregations).toBe(5);
  });

  it('searches matching metadata across the library and paginates only matching books', async () => {
    await ensurePhotobookSearchIndex(routeTestState.db);
    routeTestState.reads!.documents = 0;
    routeTestState.reads!.fullDocumentReads = 0;
    routeTestState.reads!.fullDocumentReadsByCollection = {};
    routeTestState.reads!.aggregations = 0;
    routeTestState.reads!.queries = [];

    const firstResponse = await fetch(`${baseUrl}/api/photobooks?limit=1&search=alice`);
    expect(firstResponse.status).toBe(200);
    const firstPage = await firstResponse.json() as {
      photobooks: Array<{ id: string }>;
      nextCursor: string | null;
      totalCount?: number;
      hasMore: boolean;
    };
    expect(firstPage.photobooks.map(book => book.id)).toEqual(['b']);
    expect(firstPage.totalCount).toBe(2);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toBe('b');
    expect(routeTestState.reads?.queries.some(query => query.collection === PHOTOBOOK_SEARCH_INDEX_COLLECTION)).toBe(true);
    expect(routeTestState.reads?.queries.some(query => query.collection === 'photobooks' && query.selectedFields)).toBe(false);
    expect(routeTestState.reads?.fullDocumentReadsByCollection.photobooks).toBe(1);

    const secondResponse = await fetch(
      `${baseUrl}/api/photobooks?limit=1&search=alice&cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
    );
    expect(secondResponse.status).toBe(200);
    const secondPage = await secondResponse.json() as {
      photobooks: Array<{ id: string }>;
      nextCursor: string | null;
      totalCount?: number;
      hasMore: boolean;
    };
    expect(secondPage.photobooks.map(book => book.id)).toEqual(['d']);
    expect(secondPage.totalCount).toBeUndefined();
    expect(secondPage.hasMore).toBe(false);
    expect(secondPage.nextCursor).toBeNull();
    expect(routeTestState.reads?.fullDocumentReadsByCollection.photobooks).toBe(2);
  });

  it('rejects oversized search text before scanning the library', async () => {
    const response = await fetch(`${baseUrl}/api/photobooks?search=${'a'.repeat(121)}`);
    expect(response.status).toBe(400);
    expect(routeTestState.reads?.documents).toBe(0);
  });

  it('keeps the index synchronized through creation, rename, association, and deletion', async () => {
    const createResponse = await fetch(`${baseUrl}/api/photobooks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Album iniziale', mockupPath: 'studio' }),
    });
    expect(createResponse.status).toBe(200);
    const created = await createResponse.json() as { photobook: { id: string } };
    const indexRef = routeTestState.db.collection(PHOTOBOOK_SEARCH_INDEX_COLLECTION).doc(created.photobook.id);
    expect((await indexRef.get()).data()?.fields).toContain('album iniziale');

    const renameResponse = await fetch(`${baseUrl}/api/photobooks/${created.photobook.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Album rinominato' }),
    });
    expect(renameResponse.status).toBe(200);
    expect((await indexRef.get()).data()?.fields).toContain('album rinominato');
    expect((await indexRef.get()).data()?.fields).not.toContain('album iniziale');

    const associateResponse = await fetch(`${baseUrl}/api/photobooks/${created.photobook.id}/associate-job`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: 'job-1' }),
    });
    expect(associateResponse.status).toBe(200);
    expect((await indexRef.get()).data()?.fields).toContain('job-1');

    const deleteResponse = await fetch(`${baseUrl}/api/photobooks/${created.photobook.id}`, { method: 'DELETE' });
    expect(deleteResponse.status).toBe(200);
    expect((await indexRef.get()).exists).toBe(false);
  });

  it('finds an album beyond the first 250-record scan batch without loading every full album', async () => {
    const { db, reads } = measuredDb({
      photobooks: {
        ...Object.fromEntries(Array.from({ length: 300 }, (_, index) => [
          `book-${String(index).padStart(3, '0')}`,
          { name: `Album ${index}`, locked: false, archived: false },
        ])),
        'book-275': { name: 'Cerimonia Rara', locked: false, archived: false },
      },
      galleries: {},
      labShipments: {},
    });
    routeTestState.db = db;
    routeTestState.reads = reads;
    await ensurePhotobookSearchIndex(db);
    reads.documents = 0;
    reads.fullDocumentReads = 0;
    reads.fullDocumentReadsByCollection = {};
    reads.aggregations = 0;
    reads.queries = [];

    const response = await fetch(`${baseUrl}/api/photobooks?limit=10&search=rara`);
    expect(response.status).toBe(200);
    const result = await response.json() as {
      photobooks: Array<{ id: string }>;
      totalCount?: number;
      hasMore: boolean;
    };
    expect(result.photobooks.map(book => book.id)).toEqual(['book-275']);
    expect(result.totalCount).toBe(1);
    expect(result.hasMore).toBe(false);
    expect(reads.fullDocumentReadsByCollection.photobooks).toBe(1);
    expect(reads.queries.filter(query => query.collection === 'photobooks')).toHaveLength(0);
    expect(reads.queries.find(query => query.collection === PHOTOBOOK_SEARCH_INDEX_COLLECTION)?.count).toBe(1);
  });
});
