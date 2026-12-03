import { jsonFetch } from './test-utils/json-fetch.js';

const fetch = jsonFetch<{
  started: boolean;
  alreadyRunning: boolean;
  totalPages: number;
  shipment: { id: string };
  photobook: { jobId: string };
  warnings: string[];
}>;

/**
 * Test del trasferimento pagine fotolibro → Drive in BACKGROUND
 * (POST /api/photobooks/:id/lab-shipment).
 *
 * Verifica con Drive mockato (il connettore reale non è disponibile in test):
 * - la route risponde subito (202) anche con upload lenti e molte pagine
 * - un secondo POST durante il run NON avvia un secondo trasferimento
 * - convergenza: tutte le pagine trasferite, nessun duplicato
 * - fallimenti parziali → status 'partial'; il retry copia SOLO le mancanti
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';

const h = vi.hoisted(() => ({
  state: {} as Record<string, Record<string, any>>,
  nextId: 1,
  uploadDelayMs: 5,
  uploadCalls: [] as string[],
  uploadedBodies: new Map<string, string>(),
  failNames: new Set<string>(),
  remote: new Map<string, { id: string; name: string; bytes: Buffer }>(),
}));

function applyPatch(target: any, patch: Record<string, any>) {
  for (const [k, v] of Object.entries(patch)) {
    if (k.includes('.')) {
      const parts = k.split('.');
      let obj = target;
      for (let i = 0; i < parts.length - 1; i++) {
        obj[parts[i]] = obj[parts[i]] || {};
        obj = obj[parts[i]];
      }
      obj[parts[parts.length - 1]] = v;
    } else {
      target[k] = v;
    }
  }
}

function makeDocRef(col: string, id: string) {
  return {
    id,
    set: async (data: any) => {
      h.state[col] ||= {};
      h.state[col][id] = JSON.parse(JSON.stringify(resolveTimestamps(data)));
    },
    get: async () => {
      const d = h.state[col]?.[id];
      return { exists: !!d, id, ref: makeDocRef(col, id), data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined) };
    },
    update: async (patch: Record<string, any>) => {
      const d = h.state[col]?.[id];
      if (!d) throw new Error('not found');
      applyPatch(d, resolveTimestamps(patch));
    },
    collection: (name: string) => makeCollection(`${col}/${id}/${name}`),
    delete: async () => {
      delete h.state[col]?.[id];
    },
  };
}

// serverTimestamp() sentinel → oggetto simil-Timestamp con toDate()
const SERVER_TS = Symbol('serverTimestamp');
function resolveTimestamps(patch: any): any {
  const out: any = Array.isArray(patch) ? [] : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === SERVER_TS) {
      const now = new Date();
      out[k] = { toDate: () => now, _seconds: Math.floor(now.getTime() / 1000) };
    } else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      out[k] = resolveTimestamps(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function makeCollection(
  col: string,
  filters: Array<[string, string, any]> = [],
  options: { limit?: number; after?: string; ordered?: boolean } = {},
) {
  const self: any = {
    doc: (id?: string) => makeDocRef(col, id || `auto${h.nextId++}`),
    add: async (data: any) => {
      const id = `auto${h.nextId++}`;
      h.state[col] = h.state[col] || {};
      h.state[col][id] = JSON.parse(JSON.stringify(resolveTimestamps(data)));
      return makeDocRef(col, id);
    },
    where: (field: string, operator: string, value: any) =>
      makeCollection(col, [...filters, [field, operator, value]], options),
    count: () => ({
      get: async () => ({
        data: () => ({
          count: Object.values(h.state[col] || {}).filter(data => filters.every(([field, operator, value]) =>
            operator === '==' ? (data as any)[field] === value
              : operator === 'in' && Array.isArray(value) && value.includes((data as any)[field]),
          )).length,
        }),
      }),
    }),
    orderBy: () => makeCollection(col, filters, { ...options, ordered: true }),
    startAfter: (value: string) => makeCollection(col, filters, { ...options, after: value }),
    limit: (value: number) => makeCollection(col, filters, { ...options, limit: value }),
    get: async () => {
      const all = Object.entries(h.state[col] || {});
      let docs = all
        .filter(([, d]) => filters.every(([field, operator, value]) => operator === '=='
          ? (d as any)[field] === value
          : operator === 'in' && Array.isArray(value) && value.includes((d as any)[field])))
        .map(([id, d]) => ({ id, data: () => JSON.parse(JSON.stringify(d)) }));
      if (options.ordered) docs.sort((a, b) => a.id.localeCompare(b.id));
      if (options.after) docs = docs.filter(doc => doc.id > options.after!);
      if (options.limit) docs = docs.slice(0, options.limit);
      return { docs, empty: docs.length === 0 };
    },
  };
  return self;
}

vi.mock('./firebase-admin.js', () => ({
  db: {
    collection: (name: string) => makeCollection(name),
    getAll: (...refs: Array<{ get: () => Promise<any> }>) => Promise.all(refs.map(ref => ref.get())),
    runTransaction: async (run: any) => run({
      get: (ref: any) => ref.get(),
      update: (ref: any, patch: any) => ref.update(patch),
      set: (ref: any, data: any) => ref.set(data),
    }),
    batch: () => {
      const writes: Array<() => Promise<void>> = [];
      return {
        set: (ref: any, data: any) => { writes.push(() => ref.set(data)); },
        update: (ref: any, patch: any) => { writes.push(() => ref.update(patch)); },
        delete: (ref: any) => { writes.push(() => ref.delete()); },
        commit: async () => { for (const write of writes) await write(); },
      };
    },
  },
  storage: {
    bucket: () => ({
      name: 'test',
      file: (path: string) => ({
        getMetadata: async () => [{ contentType: 'image/jpeg', size: String(Buffer.byteLength(path)) }],
        createReadStream: () => Readable.from(Buffer.from(path)),
      }),
    }),
  },
  FieldValue: { serverTimestamp: () => SERVER_TS },
  Timestamp: { now: () => ({ toDate: () => new Date() }) },
}));

vi.mock('./google-drive.js', () => ({
  findOrCreateLabParentFolder: async () => 'parent-folder',
  createShipmentFolder: async () => ({ folderId: 'ship-folder', webViewLink: 'http://drive/x' }),
  deleteDriveFile: async () => undefined,
  findDriveFilesInFolder: async () => [],
  updateDriveFileContent: async (fileId: string, _mime: string, body: any) => {
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    h.uploadedBodies.set('ISTRUZIONI-DI-STAMPA.txt', Buffer.concat(chunks).toString('utf8'));
    return { fileId, webViewLink: undefined, size: Buffer.concat(chunks).length };
  },
  uploadStreamToDriveFolder: async (_folder: string, fileName: string, _mime: string, body: any) => {
    await new Promise((r) => setTimeout(r, h.uploadDelayMs));
    h.uploadCalls.push(fileName);
    if (body && typeof body[Symbol.asyncIterator] === 'function') {
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      h.uploadedBodies.set(fileName, Buffer.concat(chunks).toString('utf8'));
    }
    if (h.failNames.has(fileName)) throw new Error(`upload fallito ${fileName}`);
    return { fileId: `drive-${fileName}`, webViewLink: undefined, size: 1000 };
  },
}));

vi.mock('./drive-request.js', async importOriginal => {
  const original = await importOriginal<typeof import('./drive-request.js')>();
  const { makeDrivePageHttp, drivePageMetadata } = await import('./test-utils/drive-page-http.js');
  const http = makeDrivePageHttp({
    inventory: async () => [...h.remote.values()].map(file => drivePageMetadata(file.id, file.name, file.bytes)),
    commit: async (_folder, metadata, bytes) => {
      h.uploadCalls.push(metadata.name);
      await new Promise(resolve => setTimeout(resolve, h.uploadDelayMs));
      if (h.failNames.has(metadata.name)) throw new Error(`upload fallito ${metadata.name}`);
      h.remote.set(metadata.id, { id: metadata.id, name: metadata.name, bytes });
    },
  });
  return { ...original, boundedDriveRequest: http.request, driveSessionRequest: http.sessionRequest };
});

vi.mock('./email-routes.js', () => ({
  authenticateFirebase: (req: any, _res: any, next: any) => {
    req.user = { email: 'gennaro.mazzacane@gmail.com' };
    next();
  },
}));

vi.mock('./photobook-gallery.js', () => ({
  loadGalleryPhotoDocs: vi.fn(),
  listGalleryPhotosPublic: vi.fn(),
  loadGalleryChapters: vi.fn(),
}));

import photobookRoutes from './photobook-routes.js';
import { refreshLabShipmentInstructions } from './lab-shipment-instructions.js';

const N = 40;

let baseUrl = '';
let server: any;

async function startServer() {
  const app = express();
  app.use(express.json());
  app.use('/api/photobooks', photobookRoutes);
  await new Promise<void>((r) => {
    server = app.listen(0, () => r());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function seedBook() {
  h.state.jobs = { job1: { nomeEvento: 'Test' } };
  h.state.photobooks = {
    book1: {
      name: 'Big Book',
      galleryId: 'g1',
      token: 't',
      currentVersion: 1,
      jobId: 'job1',
      versions: [{ version: 1, pageCount: N }],
    },
  };
  h.state.photobookPages = {};
  for (let i = 1; i <= N; i++) {
    h.state.photobookPages[`p${i}`] = {
      photobookId: 'book1',
      version: 1,
      pageNumber: i,
      storagePath: `photobooks/book1/v1/${i}.jpg`,
    };
  }
  h.state.labShipments = {};
  h.state.jobTimeline = {};
}

async function postShipment(body: any = {}) {
  const t0 = Date.now();
  const res = await fetch(`${baseUrl}/api/photobooks/book1/lab-shipment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json(), ms: Date.now() - t0 };
}

async function postBook(body: any) {
  const res = await fetch(`${baseUrl}/api/photobooks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mockupPath: 'client', ...body }),
  });
  return { status: res.status, json: await res.json() };
}

async function waitTransferDone(shipmentId: string, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pt = h.state.labShipments[shipmentId]?.pageTransfer;
    if (pt && pt.status !== 'running') return pt;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout attesa trasferimento');
}

describe('POST /api/photobooks/:id/lab-shipment (trasferimento background)', () => {
  beforeEach(async () => {
    h.nextId = 1;
    h.uploadDelayMs = 5;
    h.uploadCalls = [];
    h.uploadedBodies = new Map();
    h.failNames = new Set();
    h.remote.clear();
    seedBook();
    if (!server) await startServer();
  });

  it('risponde subito (202) senza aspettare il trasferimento e poi converge senza duplicati', async () => {
    h.uploadDelayMs = 30; // 40 pagine x 30ms = ~1.2s di trasferimento totale
    const r = await postShipment({ descrizione: 'Test big' });
    expect(r.status).toBe(202);
    expect(r.json.started).toBe(true);
    expect(r.json.totalPages).toBe(N);
    // La risposta deve arrivare molto prima della fine del trasferimento
    expect(r.ms).toBeLessThan(800);

    const shipmentId = r.json.shipment.id;
    expect(h.state.labShipments[shipmentId].pageTransfer.status).toBe('running');

    const pt = await waitTransferDone(shipmentId);
    expect(pt.status).toBe('completed');
    expect(pt.transferred).toBe(N);
    expect(pt.failed).toEqual([]);

    const names = h.state.labShipments[shipmentId].files.map((f: any) => f.name);
    expect(names.length).toBe(N + 1);
    expect(new Set(names).size).toBe(N + 1); // pagine + un solo documento istruzioni
  });

  it('richiede recupero esplicito dopo arresto e adotta le copie Drive non ancora registrate', async () => {
    const first = await postShipment();
    const id = first.json.shipment.id;
    await waitTransferDone(id);
    const shipment = h.state.labShipments[id];
    shipment.files = shipment.files.filter((file: any) => !file.name.startsWith('pagina-040-'));
    shipment.pageTransfer = {
      id: 'killed-worker', status: 'running',
      heartbeatAt: { _seconds: Math.floor((Date.now() - 240_000) / 1000) },
    };
    h.uploadCalls = [];
    expect((await postShipment()).status).toBe(409);
    expect(h.uploadCalls).toEqual([]);
    const recovered = await postShipment({ recoverAbandoned: true });
    expect(recovered.status).toBe(202);
    await waitTransferDone(id);
    // The remote copy survived the missing Firestore persistence: adopt it.
    expect(h.uploadCalls.filter(name => name.startsWith('pagina-'))).toEqual([]);
    expect(shipment.pageTransfer.status).toBe('completed');
  }, 15_000);

  it('un recupero richiesto contro un worker vivo non avvia un altro upload', async () => {
    h.uploadDelayMs = 20;
    const first = await postShipment();
    const id = first.json.shipment.id;
    // Even a stale persisted heartbeat cannot override a locally live worker.
    h.state.labShipments[id].pageTransfer.heartbeatAt = { _seconds: 1 };
    const second = await postShipment({ recoverAbandoned: true });
    expect(second.status).toBe(202);
    expect(second.json.alreadyRunning).toBe(true);
    await waitTransferDone(id);
    expect(h.uploadCalls.filter(name => name.startsWith('pagina-'))).toHaveLength(N);
  });

  it('crea una spedizione del fotolibro autonomo senza collegare un Job', async () => {
    delete h.state.photobooks.book1.jobId;
    delete h.state.photobooks.book1.galleryId;

    const result = await postShipment({ descrizione: 'Album autonomo', labNote: 'Copertina opaca' });

    expect(result.status).toBe(202);
    expect(result.json.totalPages).toBe(N);
    const shipment = h.state.labShipments[result.json.shipment.id];
    expect(shipment.sourceType).toBe('photobook');
    expect(shipment.jobId).toBeUndefined();
    expect(shipment.labNote).toBe('Copertina opaca');
    expect(h.state.photobooks.book1.jobId).toBeUndefined();
    expect(h.state.photobooks.book1.labShipmentId).toBe(result.json.shipment.id);
    await waitTransferDone(result.json.shipment.id);
  });
  it('l’unico fotolibro autonomo resta nella lista dopo il blocco e il trasferimento', async () => {
    delete h.state.photobooks.book1.jobId;
    delete h.state.photobooks.book1.galleryId;
    h.state.photobooks.book1.approval = { version: 1, note: 'Approvato' };
    const result = await postShipment({ lockPhotobook: true });
    expect(result.status).toBe(202);
    await waitTransferDone(result.json.shipment.id);
    for (let read = 0; read < 2; read++) {
      const response = await globalThis.fetch(`${baseUrl}/api/photobooks`);
      const data = await response.json() as { photobooks: any[] };
      expect(data.photobooks).toHaveLength(1);
      expect(data.photobooks[0]).toMatchObject({ id: 'book1', locked: true, approval: { version: 1 }, labShipmentId: result.json.shipment.id });
      expect(data.photobooks[0].jobId).toBeNull();
    }
  });
  it('non blocca il fotolibro né crea spedizioni con un laboratorio non valido', async () => {
    const result = await postShipment({ lockPhotobook: true, labId: 'inesistente' });
    expect(result.status).toBe(400);
    expect(h.state.photobooks.book1.locked).not.toBe(true);
    expect(h.state.labShipments).toEqual({});
  });
  it('rifiuta pagine prive del file originale prima di preparare la stampa', async () => {
    delete h.state.photobookPages.p2.storagePath;
    expect((await postShipment({ lockPhotobook: true })).status).toBe(409);
    expect(h.state.labShipments).toEqual({});
    expect(h.state.photobooks.book1.locked).not.toBe(true);
  });

  it('un secondo POST durante il run non avvia un secondo trasferimento', async () => {
    h.uploadDelayMs = 30;
    const r1 = await postShipment();
    expect(r1.json.started).toBe(true);
    const r2 = await postShipment();
    expect(r2.status).toBe(202);
    expect(r2.json.alreadyRunning).toBe(true);
    expect(r2.json.started).toBe(false);

    const pt = await waitTransferDone(r1.json.shipment.id);
    expect(pt.status).toBe('completed');
    // Nessun upload doppio: al massimo N chiamate
    expect(h.uploadCalls.filter((name) => name.startsWith('pagina-')).length).toBe(N);
    const names = h.state.labShipments[r1.json.shipment.id].files.map((f: any) => f.name);
    expect(new Set(names).size).toBe(N + 1);
  });

  it('fallimenti parziali → partial; il retry copia solo le mancanti senza duplicati', async () => {
    // Fai fallire 3 pagine al primo giro
    const failPages = [5, 17, 33];
    for (const p of failPages) {
      h.failNames.add(`pagina-${String(p).padStart(3, '0')}-p${p}.jpg`);
    }
    const r1 = await postShipment();
    const shipmentId = r1.json.shipment.id;
    const pt1 = await waitTransferDone(shipmentId);
    expect(pt1.status).toBe('partial');
    expect(pt1.transferred).toBe(N - 3);
    expect(pt1.failed.map((f: any) => f.pageNumber).sort((a: number, b: number) => a - b)).toEqual(
      failPages,
    );

    // Retry: ora gli upload riescono
    h.failNames.clear();
    h.uploadCalls = [];
    const r2 = await postShipment();
    expect(r2.status).toBe(202);
    expect(r2.json.started).toBe(true); // il run precedente è concluso
    // Riusa la stessa spedizione (idempotente)
    expect(r2.json.shipment.id).toBe(shipmentId);

    const pt2 = await waitTransferDone(shipmentId);
    expect(pt2.status).toBe('completed');
    expect(pt2.transferred).toBe(3); // SOLO le mancanti
    expect(pt2.skipped).toBe(N - 3);
    expect(h.uploadCalls.length).toBe(3);

    const names = h.state.labShipments[shipmentId].files.map((f: any) => f.name);
    expect(names.length).toBe(N + 1);
    expect(new Set(names).size).toBe(N + 1);
  });

  it('salva note modificate come snapshot e copia le foto senza cambiare il job', async () => {
    h.state.jobs.job1.note = 'Nota originale generale';
    h.state.jobs.job1.notePerFoto = [
      {
        id: 'nota1',
        nota: 'Nota originale foto',
        imageUrl: 'https://firebasestorage.googleapis.com/v0/b/test/o/jobs%2Fjob1%2Fnote-foto%2Fnote.jpg?alt=media&token=x',
        storagePath: 'jobs/job1/note-foto/note.jpg',
      },
    ];

    const result = await postShipment({
      labNote: 'Testo modificato solo per il laboratorio',
      jobPhotoNotes: [{ sourceNoteId: 'nota1', note: 'Testo foto modificato per la stampa' }],
      lockPhotobook: true,
    });
    expect(result.status).toBe(202);
    const shipmentId = result.json.shipment.id;
    await waitTransferDone(shipmentId);

    const shipment = h.state.labShipments[shipmentId];
    expect(shipment.labNote).toBe('Testo modificato solo per il laboratorio');
    expect(shipment.jobNotesSnapshot.generalNote).toBe('Testo modificato solo per il laboratorio');
    expect(shipment.jobNotesSnapshot.photoNotes[0]).toMatchObject({
      sourceNoteId: 'nota1',
      note: 'Testo foto modificato per la stampa',
      sourceStoragePath: 'jobs/job1/note-foto/note.jpg',
    });
    expect(shipment.files.some((file: any) => file.kind === 'note_attachment')).toBe(true);
    expect(shipment.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'manifest',
          name: 'ISTRUZIONI-DI-STAMPA.txt',
        }),
      ]),
    );
    const instructions = h.uploadedBodies.get('ISTRUZIONI-DI-STAMPA.txt');
    expect(instructions).toContain('Testo modificato solo per il laboratorio');
    expect(instructions).toContain('Testo foto modificato per la stampa');
    expect(instructions).toContain('nota-lavoro-01-note.jpg');
    expect(h.state.jobs.job1.note).toBe('Nota originale generale');
    expect(h.state.jobs.job1.notePerFoto[0].nota).toBe('Nota originale foto');
    expect(h.state.photobooks.book1.locked).toBe(true);
  });

  it('rigenera il documento unico includendo copertine e altri file aggiunti dopo', async () => {
    const result = await postShipment({ labNote: 'Carta opaca e controllo colore' });
    expect(result.status).toBe(202);
    const shipmentId = result.json.shipment.id;
    await waitTransferDone(shipmentId);

    h.state.labShipments[shipmentId].files.push({
      driveFileId: 'drive-cover',
      name: 'copertina-tela-verde.pdf',
      size: 1234,
      kind: 'supplemental',
    });
    await refreshLabShipmentInstructions(makeDocRef('labShipments', shipmentId), {
      name: 'Big Book',
      version: 1,
    });

    const instructions = h.uploadedBodies.get('ISTRUZIONI-DI-STAMPA.txt');
    expect(instructions).toContain('Carta opaca e controllo colore');
    expect(instructions).toContain('COPERTINE E ALTRI FILE');
    expect(instructions).toContain('copertina-tela-verde.pdf');
    expect(
      h.state.labShipments[shipmentId].files.filter((file: any) => file.kind === 'manifest'),
    ).toHaveLength(1);
  });

  it('rifiuta note fotografiche che non appartengono al job', async () => {
    h.state.jobs.job1.notePerFoto = [];
    const result = await postShipment({
      jobPhotoNotes: [{ sourceNoteId: 'nota-estranea', note: 'Non valida' }],
    });
    expect(result.status).toBe(400);
    expect(h.state.labShipments).toEqual({});
    expect(h.state.photobooks.book1.labShipmentId).toBeUndefined();
  });

  it('crea il fotolibro con job coerente e non modifica la galleria', async () => {
    h.state.galleries = {
      g1: { name: 'Galleria', jobId: 'job1', clientiIds: ['cliente1'] },
    };
    h.state.jobs.job1.clientiIds = ['cliente1'];
    const result = await postBook({ name: 'Album', galleryId: 'g1', jobId: 'job1' });
    expect(result.status).toBe(200);
    expect(result.json.photobook.jobId).toBe('job1');
    expect(h.state.galleries.g1).toEqual({
      name: 'Galleria',
      jobId: 'job1',
      clientiIds: ['cliente1'],
    });
  });

  it('richiede conferma esplicita se job o clienti della galleria non coincidono', async () => {
    h.state.galleries = {
      g1: { name: 'Galleria', jobId: 'job1', clientiIds: ['cliente1'] },
    };
    h.state.jobs.job1.clientiIds = ['cliente1'];
    h.state.jobs.job2 = { nomeEvento: 'Altro', clientiIds: ['cliente2'] };

    const rejected = await postBook({ name: 'Album', galleryId: 'g1', jobId: 'job2' });
    expect(rejected.status).toBe(409);
    expect(rejected.json.warnings).toHaveLength(2);

    const confirmed = await postBook({
      name: 'Album',
      galleryId: 'g1',
      jobId: 'job2',
      allowAssociationMismatch: true,
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.photobook.jobId).toBe('job2');
    expect(h.state.galleries.g1.jobId).toBe('job1');
  });
});
