import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { jsonFetch } from './test-utils/json-fetch.js';

const fetch = jsonFetch<{
  photobook: {
    id: string;
    galleryId?: string | null;
    jobId?: string | null;
    token?: string;
    archived?: boolean;
    locked?: boolean;
  };
  photobooks: Array<{ id: string; jobId?: string; operationalJobId?: string; associationWarnings: string[]; operationalShipmentId?: string }>;
  books?: Array<{ id: string; operationalJobId?: string }>;
  code: string;
  warnings: string[];
}>;

const h = vi.hoisted(() => ({
  state: {} as Record<string, Record<string, any>>,
  nextId: 1,
}));

const SERVER_TIMESTAMP = Symbol('serverTimestamp');

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function makeDocRef(collectionName: string, id: string) {
  return {
    id,
    collectionName,
    set: async (data: any) => {
      h.state[collectionName] ||= {};
      h.state[collectionName][id] = clone(data);
    },
    update: async (patch: any) => {
      const value = h.state[collectionName]?.[id];
      if (!value) throw new Error('Document missing');
      Object.assign(value, Object.fromEntries(Object.entries(patch).map(([key, entry]) =>
        [key, entry === SERVER_TIMESTAMP ? { _seconds: 1 } : entry])));
    },
    get: async () => {
      const value = h.state[collectionName]?.[id];
      return {
        exists: value !== undefined,
        id,
        data: () => (value === undefined ? undefined : clone(value)),
      };
    },
  };
}

function makeCollection(
  collectionName: string,
  filters: Array<[string, string, unknown]> = [],
  options: { limit?: number; after?: string; ordered?: boolean } = {},
) {
  const collection: any = {
    doc: (id?: string) => makeDocRef(collectionName, id || `auto-${h.nextId++}`),
    add: async (data: any) => {
      const id = `auto-${h.nextId++}`;
      h.state[collectionName] ||= {};
      h.state[collectionName][id] = {
        ...clone(data),
        createdAt: { _seconds: 1 },
        updatedAt: { _seconds: 1 },
      };
      return makeDocRef(collectionName, id);
    },
    where: (field: string, operator: string, value: unknown) =>
      makeCollection(collectionName, [...filters, [field, operator, value]], options),
    count: () => ({
      get: async () => ({
        data: () => ({
          count: Object.values(h.state[collectionName] || {}).filter(data => filters.every(([field, operator, value]) =>
            operator === '==' && (data as any)[field] === value,
          )).length,
        }),
      }),
    }),
    orderBy: () => makeCollection(collectionName, filters, { ...options, ordered: true }),
    select: () => makeCollection(collectionName, filters, options),
    startAfter: (value: string) => makeCollection(collectionName, filters, { ...options, after: value }),
    limit: (value: number) => makeCollection(collectionName, filters, { ...options, limit: value }),
    get: async () => {
      let docs = Object.entries(h.state[collectionName] || {})
        .filter(([, value]) => filters.every(([field, operator, expected]) => operator === '=='
          ? (value as any)[field] === expected
          : operator === 'in' && Array.isArray(expected) && expected.includes((value as any)[field])))
        .map(([id, value]) => ({
          id,
          exists: true,
          data: () => clone(value),
        }));
      if (options.ordered) docs.sort((a, b) => a.id.localeCompare(b.id));
      if (options.after) docs = docs.filter(doc => doc.id > options.after!);
      if (options.limit) docs = docs.slice(0, options.limit);
      return { docs, empty: docs.length === 0 };
    },
  };
  return collection;
}

vi.mock('./firebase-admin.js', () => ({
  db: {
    collection: (name: string) => makeCollection(name),
    getAll: (...refs: Array<{ get: () => Promise<any> }>) => Promise.all(refs.map(ref => ref.get())),
    runTransaction: async (callback: any) => callback({
      get: (ref: any) => ref.get(),
      update: (ref: any, data: any) => ref.update(data),
      set: (ref: any, data: any) => ref.set(data),
    }),
    batch: () => {
      const writes: Array<() => Promise<void>> = [];
      return {
        set: (ref: any, data: any) => { writes.push(() => ref.set(data)); },
        update: (ref: any, data: any) => { writes.push(() => ref.update(data)); },
        delete: (ref: any) => { writes.push(async () => { delete h.state[ref.collectionName][ref.id]; }); },
        commit: async () => { for (const write of writes) await write(); },
      };
    },
  },
  storage: {
    bucket: () => ({
      name: 'test-bucket',
    }),
  },
  FieldValue: {
    serverTimestamp: () => SERVER_TIMESTAMP,
  },
}));

vi.mock('./google-drive.js', () => ({
  findOrCreateLabParentFolder: vi.fn(),
  createShipmentFolder: vi.fn(),
  uploadStreamToDriveFolder: vi.fn(),
  deleteDriveFile: vi.fn(),
}));

vi.mock('./email-routes.js', () => ({
  authenticateFirebase: (req: any, _res: any, next: any) => {
    req.user = { email: 'gennaro.mazzacane@gmail.com' };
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

describe('photobook Job-galleria association', () => {
  let server: any;
  let baseUrl: string;

  beforeEach(async () => {
    h.state = {
      galleries: {
        linked: {
          id: 'linked',
          name: 'Galleria collegata',
          clientName: 'Cliente',
        },
        unrelated: {
          id: 'unrelated',
          name: 'Galleria non collegata',
          clientName: 'Cliente',
          jobId: 'other-job',
        },
      },
      jobs: {
        withGalleries: {
          nomeEvento: 'Job con più gallerie',
          galleryIds: ['linked', 'another-linked'],
          clientiIds: [],
        },
        withoutGalleries: {
          nomeEvento: 'Job senza gallerie',
          galleryIds: [],
          clientiIds: [],
        },
      },
      photobooks: {},
    };
    h.nextId = 1;

    const app = express();
    app.use(express.json());
    app.use('/api/photobooks', photobookRoutes);
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error: Error | undefined) => (error ? reject(error) : resolve()));
    });
  });

  it('archivia e ripristina senza cancellare file o spedizioni né sbloccare le modifiche', async () => {
    h.state.photobooks.book = {
      name: 'Album consegnato', currentVersion: 1, versions: [],
      locked: false, labShipmentId: 'shipment', token: 'existing-token',
    };
    h.state.labShipments = { shipment: { status: 'inviato', files: [{ driveFileId: 'original' }] } };
    const originalShipment = clone(h.state.labShipments.shipment);
    const archived = await fetch(`${baseUrl}/api/photobooks/book`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: true }),
    });
    expect(archived.status).toBe(200);
    expect((await archived.json()).photobook).toMatchObject({ archived: true, locked: true, token: 'existing-token' });
    const restored = await fetch(`${baseUrl}/api/photobooks/book`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: false }),
    });
    expect(restored.status).toBe(200);
    expect((await restored.json()).photobook).toMatchObject({ archived: false, locked: true });
    expect(h.state.labShipments.shipment).toEqual(originalShipment);
    const { sendGmailEmail } = await import('./email-routes.js');
    const { refreshLabShipmentInstructions } = await import('./lab-shipment-instructions.js');
    const { deleteDriveFile, uploadStreamToDriveFolder } = await import('./google-drive.js');
    expect(sendGmailEmail).not.toHaveBeenCalled();
    expect(refreshLabShipmentInstructions).not.toHaveBeenCalled();
    expect(deleteDriveFile).not.toHaveBeenCalled();
    expect(uploadStreamToDriveFolder).not.toHaveBeenCalled();
  });

  it('reads the common overview without backfilling historical book or shipment data', async () => {
    h.state.galleries.linked.jobId = 'withGalleries';
    h.state.photobooks.legacy = { name: 'Legacy', galleryId: 'linked', currentVersion: 1, versions: [] };
    h.state.labShipments = { reverse: { photobookId: 'legacy', jobId: 'withGalleries', files: [] } };
    const before = clone(h.state);
    const response = await fetch(`${baseUrl}/api/photobooks`);
    expect(response.status).toBe(200);
    expect((await response.json()).photobooks[0]).toMatchObject({
      id: 'legacy', jobId: null, operationalJobId: 'withGalleries',
      operationalShipmentId: 'reverse', associationWarnings: [],
    });
    expect(h.state).toEqual(before);
  });

  it('reads only the operational books connected to a job through legacy gallery and shipment links', async () => {
    h.state.galleries.linked.jobId = 'withGalleries';
    h.state.photobooks.legacy = { name: 'Album legacy', galleryId: 'linked', currentVersion: 1, versions: [] };
    h.state.photobooks.reverse = { name: 'Album spedizione', currentVersion: 1, versions: [] };
    h.state.labShipments = { reverse: { photobookId: 'reverse', jobId: 'withGalleries' } };
    const before = clone(h.state);

    const response = await fetch(`${baseUrl}/api/photobooks/mockup-jobs/withGalleries`);

    expect(response.status).toBe(200);
    expect((await response.json()).books).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'legacy', operationalJobId: 'withGalleries' }),
      expect.objectContaining({ id: 'reverse', operationalJobId: 'withGalleries' }),
    ]));
    expect(h.state).toEqual(before);
  });

  it('associates a standalone album explicitly and idempotently, without changing shipment history', async () => {
    h.state.photobooks.book = { name: 'Standalone', currentVersion: 1, versions: [], token: 'existing' };
    h.state.labShipments = { shipment: { photobookId: 'book', files: [{ driveFileId: 'original' }], status: 'da_inviare' } };
    const before = clone(h.state.labShipments);
    for (let i = 0; i < 2; i++) {
      const response = await fetch(`${baseUrl}/api/photobooks/book/associate-job`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId: 'withGalleries' }),
      });
      expect(response.status).toBe(200);
      expect((await response.json()).photobook).toMatchObject({ jobId: 'withGalleries', token: 'existing' });
    }
    expect(h.state.labShipments).toEqual(before);
    const { sendGmailEmail } = await import('./email-routes.js');
    const { refreshLabShipmentInstructions } = await import('./lab-shipment-instructions.js');
    expect(sendGmailEmail).not.toHaveBeenCalled();
    expect(refreshLabShipmentInstructions).not.toHaveBeenCalled();
  });

  it('requires confirmation for mismatching galleries but never overrides a conflicting historical shipment', async () => {
    h.state.photobooks.book = { name: 'Mismatch', galleryId: 'unrelated', currentVersion: 1, versions: [] };
    const request = (confirmMismatch: boolean) => fetch(`${baseUrl}/api/photobooks/book/associate-job`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: 'withGalleries', confirmMismatch }),
    });
    expect((await request(false)).status).toBe(409);
    expect(h.state.photobooks.book.jobId).toBeUndefined();
    expect((await request(true)).status).toBe(200);
    h.state.labShipments = { other: { photobookId: 'book', jobId: 'other-job' } };
    const before = clone(h.state);
    expect((await request(true)).status).toBe(409);
    expect(h.state).toEqual(before);
  });

  it('creates an album from a Job without requiring a gallery or mockup configuration', async () => {
    const result = await postPhotobook({ name: 'Solo impaginato', jobId: 'withoutGalleries', mockupPath: 'studio' });
    expect(result.status).toBe(200);
    expect(result.json.photobook).toMatchObject({ jobId: 'withoutGalleries', galleryId: null });
    expect(h.state.photobooks[result.json.photobook.id].mockupModelSelection).toBeUndefined();
  });

  it('rifiuta valori archivio non booleani e impedisce sblocco implicito', async () => {
    h.state.photobooks.book = { name: 'Consegnato', archived: true, locked: true, currentVersion: 1, versions: [] };
    for (const [body, status] of [[{ archived: 'yes' }, 400], [{ locked: false }, 409]] as const) {
      const response = await fetch(`${baseUrl}/api/photobooks/book`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      expect(response.status).toBe(status);
      expect(h.state.photobooks.book).toMatchObject({ archived: true, locked: true });
    }
  });

  async function postPhotobook(body: Record<string, unknown>) {
    const response = await fetch(`${baseUrl}/api/photobooks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mockupPath: 'client', ...body }),
    });
    return { status: response.status, json: await response.json() };
  }

  it('creates a photobook for a gallery linked to a Job with multiple galleries', async () => {
    const result = await postPhotobook({
      name: 'Fotolibro collegato',
      galleryId: 'linked',
      jobId: 'withGalleries',
    });

    expect(result.status).toBe(200);
    expect(result.json.photobook.galleryId).toBe('linked');
    expect(result.json.photobook.jobId).toBe('withGalleries');
  });

  it('allows a Job without galleries to use a manually selected gallery', async () => {
    const result = await postPhotobook({
      name: 'Fotolibro selezione manuale',
      galleryId: 'linked',
      jobId: 'withoutGalleries',
    });

    expect(result.status).toBe(200);
    expect(result.json.photobook.galleryId).toBe('linked');
    expect(result.json.photobook.jobId).toBe('withoutGalleries');
  });

  it('creates an independent photobook without a gallery or Job', async () => {
    const result = await postPhotobook({
      name: 'Fotolibro autonomo',
    });

    expect(result.status).toBe(200);
    expect(result.json.photobook).toMatchObject({
      name: 'Fotolibro autonomo',
      galleryId: null,
      jobId: null,
    });
    expect(result.json.photobook.token).toEqual(expect.any(String));

    const clientGalleryResponse = await fetch(
      `${baseUrl}/api/photobooks/by-token/${result.json.photobook.token}/gallery-photos`,
    );
    expect(clientGalleryResponse.status).toBe(200);
    expect(await clientGalleryResponse.json()).toEqual({ photos: [], chapters: [] });

    const adminGalleryResponse = await fetch(
      `${baseUrl}/api/photobooks/${result.json.photobook.id}/gallery-photos`,
    );
    expect(adminGalleryResponse.status).toBe(200);
    expect(await adminGalleryResponse.json()).toEqual({ photos: [] });
  });

  it('blocks an unrelated gallery until the explicit mismatch confirmation', async () => {
    const blocked = await postPhotobook({
      name: 'Fotolibro incoerente',
      galleryId: 'unrelated',
      jobId: 'withGalleries',
    });

    expect(blocked.status).toBe(409);
    expect(blocked.json.code).toBe('photobook_association_mismatch');
    expect(blocked.json.warnings).toContain('La galleria è già collegata a un altro lavoro');
    expect(blocked.json.warnings).toContain('La galleria scelta non è tra quelle collegate al lavoro');
    expect(Object.keys(h.state.photobooks)).toHaveLength(0);

    const confirmed = await postPhotobook({
      name: 'Fotolibro incoerente confermato',
      galleryId: 'unrelated',
      jobId: 'withGalleries',
      allowAssociationMismatch: true,
    });

    expect(confirmed.status).toBe(200);
    expect(confirmed.json.photobook.galleryId).toBe('unrelated');
    expect(confirmed.json.photobook.jobId).toBe('withGalleries');
    expect(Object.keys(h.state.photobooks)).toHaveLength(1);
    expect(h.state.galleries.unrelated.jobId).toBe('other-job');
    expect(h.state.jobs.withGalleries.galleryIds).toEqual(['linked', 'another-linked']);
  });
});