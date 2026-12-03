import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { jsonFetch } from './test-utils/json-fetch.js';

const fetch = jsonFetch<{
  version: number;
  photobook: {
    currentVersion: number;
    versions: Array<{ version: number; status?: string }>;
    approval?: { version: number } | null;
  };
  pages?: unknown[];
  page?: { pageNumber: number; fileName: string | null };
}>;
// Database isolato: transazioni serializzate e scritture atomiche, nessun accesso Firebase.
const h = vi.hoisted(() => ({ docs: new Map<string, Record<string, any>>(), queue: Promise.resolve(), beforeTransaction: null as (() => void) | null }));
function ref(path: string) {
  const id = path.slice(path.lastIndexOf('/') + 1);
  return {
    path,
    id,
    collection: (name: string) => collection(`${path}/${name}`),
    set: async (value: object) => { h.docs.set(path, structuredClone(value)); },
    update: async (value: object) => update(path, value),
    get: async () => ({ id, ref: ref(path), exists: h.docs.has(path), data: () => structuredClone(h.docs.get(path)) }),
  };
}
function update(path: string, value: object) {
  const next = structuredClone(h.docs.get(path)!);
  for (const [key, item] of Object.entries(value)) {
    const [parent, child] = key.split('.');
    if (child) { next[parent] ||= {}; if (item === '__delete__') delete next[parent][child]; else next[parent][child] = item; }
    else next[key] = item;
  }
  h.docs.set(path, next);
}
function collection(
  path: string,
  filters: [string, string, unknown][] = [],
  options: { limit?: number; after?: string } = {},
): any {
  const matchingPaths = () => [...h.docs].filter(([key, value]) =>
    key.startsWith(`${path}/`) && key.split('/').length === path.split('/').length + 1
    && filters.every(([field, operator, expected]) => operator === '=='
      ? value[field] === expected
      : operator === 'in' && Array.isArray(expected) && expected.includes(value[field])),
  );
  return {
    doc: (id: string = crypto.randomUUID()) => ref(`${path}/${id}`),
    limit: (limit: number) => collection(path, filters, { ...options, limit }),
    orderBy: () => collection(path, filters, options),
    startAfter: (cursor: string) => collection(path, filters, { ...options, after: cursor }),
    select: () => collection(path, filters, options),
    where: (field: string, operator: string, value: unknown) =>
      collection(path, [...filters, [field, operator, value]], options),
    count: () => ({
      get: async () => ({ data: () => ({ count: matchingPaths().length }) }),
    }),
    get: async () => {
      let docs = matchingPaths()
        .map(([key]) => ref(key))
        .sort((a, b) => a.id.localeCompare(b.id));
      if (options.after) docs = docs.filter(doc => doc.id > options.after!);
      if (options.limit) docs = docs.slice(0, options.limit);
      const snapshots = await Promise.all(docs.map(doc => doc.get()));
      return { docs: snapshots, empty: snapshots.length === 0, size: snapshots.length };
    },
  };
}
vi.mock('./firebase-admin.js', () => ({ db: {
  collection,
  getAll: (...refs: Array<{ get: () => Promise<unknown> }>) => Promise.all(refs.map(document => document.get())),
  runTransaction: async (run: (tx: object) => Promise<unknown>) => {
    const previous = h.queue;
    let release!: () => void;
    h.queue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    h.beforeTransaction?.(); h.beforeTransaction = null;
    const writes: (() => void)[] = [];
    try {
      const result = await run({ get: (r: { get: () => Promise<unknown> }) => r.get(),
        delete: (r: { path: string }) => writes.push(() => h.docs.delete(r.path)),
        set: (r: { path: string }, value: object) => writes.push(() => h.docs.set(r.path, structuredClone(value))),
        update: (r: { path: string }, value: object) => writes.push(() => update(r.path, value)) });
      writes.forEach(write => write()); return result;
    } finally { release(); }
  },
}, storage: { bucket: () => ({ name: 'test-bucket', file: () => ({ save: async () => {}, delete: async () => {} }) }) }, FieldValue: { serverTimestamp: () => 'timestamp', delete: () => '__delete__' } }));
vi.mock('./email-routes.js', () => ({ authenticateFirebase: (req: express.Request & { user?: object }, _res: express.Response, next: express.NextFunction) => { req.user = { email: req.headers['x-test-admin'] === 'no' ? 'other@example.test' : 'gennaro.mazzacane@gmail.com' }; next(); }, sendGmailEmail: vi.fn(), getSiteBaseUrl: () => 'https://example.test' }));
vi.mock('./google-drive.js', () => ({ findOrCreateLabParentFolder: vi.fn(), createShipmentFolder: vi.fn(), uploadStreamToDriveFolder: vi.fn(), deleteDriveFile: vi.fn() }));
vi.mock('./photobook-gallery.js', () => ({ loadGalleryPhotoDocs: vi.fn(), listGalleryPhotosPublic: vi.fn(), loadGalleryChapters: vi.fn() }));
vi.mock('./lab-shipment-instructions.js', () => ({ refreshLabShipmentInstructions: vi.fn() }));
import routes from './photobook-routes';
import { sendGmailEmail } from './email-routes';
import { createVersionDraft, publishVersion } from './photobook-version-workflow';
const book = () => h.docs.get('photobooks/book')!;
function pages(numbers = [1, 2]) {
  numbers.forEach((pageNumber, index) => h.docs.set(`photobookPages/p${index}`, { photobookId: 'book', version: 2, pageNumber }));
  book().versions[1].pageCount = numbers.length;
}
function publishedPageOne() {
  h.docs.set('photobookPages/approved-v1-page-1', { photobookId: 'book', version: 1, pageNumber: 1 });
}
beforeEach(() => {
  h.docs.clear(); h.queue = Promise.resolve(); h.beforeTransaction = null;
  h.docs.set('photobooks/book', { currentVersion: 1, token: 'same-token-long', locked: false, versions: [{ version: 1, pageCount: 3 }, { version: 2, status: 'draft', pageCount: 0 }] });
});
describe('API reali: link cliente, autorizzazione e notifica pubblicazione', () => {
  let server: Server; let base: string;
  beforeEach(async () => {
    vi.mocked(sendGmailEmail).mockReset();
    book().galleryId = 'gallery'; h.docs.set('galleries/gallery', { clientEmail: 'client@example.test' });
    const app = express(); app.use(express.json()); app.use('/api/photobooks', routes);
    server = app.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/photobooks`;
  });
  afterEach(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
  const post = (base: string, path: string, body: object, admin = true) => fetch(`${base}/book/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-admin': admin ? 'yes' : 'no' }, body: JSON.stringify(body) });
  it('il link esistente ignora bozze richieste e le nasconde dal menu', async () => {
    const result = await fetch(`${base}/by-token/same-token-long?version=2`).then(r => r.json());
    expect(result.version).toBe(1); expect(result.photobook.versions.map((v: { version: number }) => v.version)).toEqual([1]);
    expect(result.photobook.versions[0].status).toBeUndefined(); // Gli upload legacy restano possibili, non marcarli come immutabili.
  });
  it('salva l’approvazione di un fotolibro autonomo e la restituisce nella lista admin', async () => {
    Object.assign(book(), { name: 'Fotolibro autonomo', mockupPath: 'studio' });
    delete book().galleryId;
    delete book().jobId;
    publishedPageOne();

    const approvalResponse = await fetch(`${base}/by-token/same-token-long/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'Impaginato approvato' }),
    });
    expect(approvalResponse.status).toBe(200);
    expect(await approvalResponse.json()).toMatchObject({ ok: true, approved: true });

    const listResponse = await fetch(base);
    expect(listResponse.status).toBe(200);
    const { photobooks } = await listResponse.json() as unknown as {
      photobooks: Array<{
        id: string;
        currentVersion: number;
        approval: { version: number; note: string | null } | null;
        jobId: string | null;
        galleryId?: string;
      }>;
    };
    expect(photobooks).toHaveLength(1);
    expect(photobooks[0]).toMatchObject({
      id: 'book',
      currentVersion: 1,
      approval: { version: 1, note: 'Impaginato approvato' },
      jobId: null,
    });
    expect(photobooks[0].galleryId).toBeUndefined();
  });
  it('rifiuta l’approvazione se una nuova versione viene pubblicata durante la conferma', async () => {
    Object.assign(book().versions[1], { status: 'published', pageCount: 3 });
    publishedPageOne();
    h.beforeTransaction = () => {
      book().currentVersion = 2;
    };

    const response = await fetch(`${base}/by-token/same-token-long/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'Approvato' }),
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'Il fotolibro è stato aggiornato nel frattempo: ricarica la pagina.' });
    expect(book().currentVersion).toBe(2);
    expect(book().approval).toBeUndefined();
    expect(h.docs.has('adminNotifications/photobook-approved-book-v1')).toBe(false);
    expect(sendGmailEmail).not.toHaveBeenCalled();
  });
  it('percorso cliente: approvazione invia una volta il link diretto, con destinatario del lavoro e recupero email mancante', async () => {
    Object.assign(book(), { mockupPath: 'client', name: 'Album', clientName: 'Anna', jobId: 'job' });
    h.docs.delete('galleries/gallery');
    publishedPageOne();
    const approve = () => fetch(`${base}/by-token/same-token-long/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect((await approve()).status).toBe(200);
    expect(book().mockupNotifications.approved_v1.state).toBe('missing-email');
    expect(sendGmailEmail).toHaveBeenCalledTimes(1); // notifica admin, non invito cliente
    h.docs.set('jobs/job', { clientiIds: ['client'] }); h.docs.set('clienti/client', { email: 'anna@example.test' });
    const retry = () => post(base, 'notify-approved-mockup', {});
    expect(await (await retry()).json()).toMatchObject({ state: 'sent' });
    expect(await (await retry()).json()).toMatchObject({ state: 'sent' });
    const invites = vi.mocked(sendGmailEmail).mock.calls.filter(call => call[0] === 'anna@example.test');
    expect(invites).toHaveLength(1);
    expect(invites[0][2]).toContain('https://example.test/fotolibro/same-token-long');
    await approve();
    expect(vi.mocked(sendGmailEmail).mock.calls.filter(call => call[0] === 'anna@example.test')).toHaveLength(1);
  });
  it.each([true, false])('notifica pending: registra l’esito verificato senza reinviare (consegnata: %s)', async delivered => {
    Object.assign(book(), { mockupPath: 'client', mockupNotifications: { approved_v1: { state: 'pending' } } });
    const response = await post(base, 'reconcile-mockup-notification', { key: 'approved_v1', delivered });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ state: delivered ? 'sent' : 'not-delivered' });
    expect(book().mockupNotifications.approved_v1.state).toBe(delivered ? 'sent' : 'not-delivered');
    expect(sendGmailEmail).not.toHaveBeenCalled();
  });
  it('percorso studio: approvazione non invita; esito incerto non ripete il trasporto', async () => {
    Object.assign(book(), { mockupPath: 'studio', name: 'Album' });
    publishedPageOne();
    await fetch(`${base}/by-token/same-token-long/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(book().mockupNotifications).toBeUndefined();
    expect(sendGmailEmail).toHaveBeenCalledTimes(1); // solo admin
    book().mockupPath = 'client';
    vi.mocked(sendGmailEmail).mockRejectedValueOnce(new Error('esito perso'));
    expect(await (await post(base, 'notify-approved-mockup', {})).json()).toMatchObject({ state: 'uncertain' });
    expect(await (await post(base, 'notify-approved-mockup', {})).json()).toMatchObject({ state: 'uncertain' });
    expect(sendGmailEmail).toHaveBeenCalledTimes(2);
    expect(await (await post(base, 'reconcile-mockup-notification', { key: 'approved_v1', delivered: false })).json()).toMatchObject({ state: 'not-delivered' });
    expect(await (await post(base, 'notify-approved-mockup', {})).json()).toMatchObject({ state: 'sent' });
    expect(sendGmailEmail).toHaveBeenCalledTimes(3);
  });
  it('percorso studio: invia il link del mockup confermato anche prima dell’approvazione pagine', async () => {
    Object.assign(book(), { mockupPath: 'studio', name: 'Album', clientName: 'Anna' });
    publishedPageOne();
    book().approval = null;
    book().mockupNotifications = { confirmed_v1_r4: { state: 'waiting-approval' } };
    h.docs.set('photobooks/book/mockups/v1', { version: 1, revision: 4, status: 'confirmed' });
    expect(await (await post(base, 'notify-confirmed-mockup', {})).json()).toMatchObject({ state: 'sent' });
    expect(book().mockupNotifications.confirmed_v1_r4.state).toBe('sent');
    expect(vi.mocked(sendGmailEmail).mock.calls.filter(call => call[0] === 'client@example.test')).toHaveLength(1);
    const response = await fetch(`${base}/by-token/same-token-long/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ approved: true });
    const email = vi.mocked(sendGmailEmail).mock.calls.find(call => call[0] === 'client@example.test');
    expect(email).toBeDefined();
    expect(email![2]).toContain('https://example.test/fotolibro/same-token-long');
    expect(email![2]).toContain('contatta lo studio');
    expect(email![2]).not.toContain('inviare una nuova revisione');
    expect(vi.mocked(sendGmailEmail).mock.calls.filter(call => call[0] === 'client@example.test')).toHaveLength(1);
    await fetch(`${base}/by-token/same-token-long/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(vi.mocked(sendGmailEmail).mock.calls.filter(call => call[0] === 'client@example.test')).toHaveLength(1);
  });
  it('consente mockup senza pagine, poi crea e pubblica la prima impaginazione senza approvazioni automatiche', async () => {
    Object.assign(book(), { name: 'Fotolibro autonomo', mockupPath: 'studio', approval: null });
    delete book().galleryId;
    delete book().jobId;
    book().versions = [{ version: 1, pageCount: 0 }];
    h.docs.set('photobooks/book/mockups/v1', {
      version: 1,
      revision: 3,
      status: 'confirmed',
      configuration: {},
    });

    const sharedMockup = await fetch(`${base}/by-token/same-token-long/mockup?version=1`).then(r => r.json());
    expect(sharedMockup).toMatchObject({ saved: { status: 'confirmed', revision: 3 }, clientApprovalAllowed: true });
    const mockupApproval = await fetch(`${base}/by-token/same-token-long/mockup/approve?version=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision: 3 }),
    });
    expect(mockupApproval.status).toBe(200);
    expect(book().approval).toBeNull();
    expect(h.docs.get('photobooks/book/mockups/v1')!.clientApproval).toMatchObject({ revision: 3 });

    const clientBook = await fetch(`${base}/by-token/same-token-long?version=1`).then(r => r.json());
    expect(clientBook.pages).toEqual([]);
    expect(clientBook.photobook.approval).toBeNull();
    const pageApproval = await fetch(`${base}/by-token/same-token-long/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(pageApproval.status).toBe(409);
    expect(await pageApproval.json()).toMatchObject({ error: expect.stringContaining('Non ci sono pagine') });
    expect(book().approval).toBeNull();

    const created = await post(base, 'versions', { label: 'Prima impaginazione' });
    expect(created.status).toBe(200);
    expect(book().versions[1]).toMatchObject({ version: 2, status: 'draft', pageCount: 0 });
    const image = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#87958a' } }).jpeg().toBuffer();
    const uploaded = await fetch(`${base}/book/versions/2/pages?pageNumber=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      body: image,
    });
    expect(uploaded.status).toBe(200);
    expect(book().versions[1].pageCount).toBe(1);
    expect(book().currentVersion).toBe(1);

    const published = await post(base, 'publish-version', { version: 2, expectedCurrentVersion: 1, expectedPageCount: 1 });
    expect(published.status).toBe(200);
    expect(book().currentVersion).toBe(2);
    expect(book().approval).toBeNull();
    expect(h.docs.get('photobooks/book/mockups/v1')).toMatchObject({
      revision: 3,
      status: 'confirmed',
      clientApproval: { revision: 3 },
    });
    expect(h.docs.get('photobooks/book/mockups/v2')).toMatchObject({ revision: 1, status: 'draft' });
    expect(h.docs.get('photobooks/book/mockups/v2')!.clientApproval).toBeUndefined();
    const publishedClientBook = await fetch(`${base}/by-token/same-token-long`).then(r => r.json());
    expect(publishedClientBook.version).toBe(2);
    expect(publishedClientBook.pages).toHaveLength(1);
    expect(publishedClientBook.photobook.approval).toBeNull();
  });
  it('cambiare percorso su un fotolibro approvato non invia notifiche retroattive', async () => {
    book().mockupPath = 'studio';
    book().approval = { version: 1 };
    const response = await fetch(`${base}/book`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mockupPath: 'client' }) });
    expect(response.status).toBe(200);
    expect(book().mockupPath).toBe('client');
    expect(sendGmailEmail).not.toHaveBeenCalled();
  });
  it('pubblicazione poi link attuale e storico in sola consultazione', async () => {
    pages(); expect((await post(base, 'publish-version', { version: 2, expectedCurrentVersion: 1, expectedPageCount: 2 })).status).toBe(200);
    expect((await fetch(`${base}/by-token/same-token-long`).then(r => r.json())).version).toBe(2);
    expect((await fetch(`${base}/by-token/same-token-long?version=1`).then(r => r.json())).version).toBe(1);
    expect(sendGmailEmail).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendGmailEmail).mock.calls[0][2]).toContain('https://example.test/fotolibro/same-token');
  });
  it('non invia email per bozza o versione senza pagine', async () => { expect((await post(base, 'notify-version', { version: 2 })).status).toBe(409); expect(sendGmailEmail).not.toHaveBeenCalled(); });
  it('due notifiche simultanee inviano una sola email', async () => {
    pages(); await publishVersion('book', 2, 1, 2);
    await Promise.all([post(base, 'notify-version', { version: 2 }), post(base, 'notify-version', { version: 2 })]);
    expect(sendGmailEmail).toHaveBeenCalledTimes(1);
  });
  it('email assente non nasconde la versione pubblicata', async () => {
    pages(); h.docs.delete('galleries/gallery');
    const response = await post(base, 'publish-version', { version: 2, expectedCurrentVersion: 1, expectedPageCount: 2 });
    expect(await response.json()).toMatchObject({ skipped: 'no-client-email' }); expect(book().currentVersion).toBe(2); expect(sendGmailEmail).not.toHaveBeenCalled();
  });
  it('errore email non annulla la pubblicazione', async () => {
    pages(); vi.mocked(sendGmailEmail).mockRejectedValueOnce(new Error('Gmail non disponibile'));
    expect((await post(base, 'publish-version', { version: 2, expectedCurrentVersion: 1, expectedPageCount: 2 })).status).toBe(500);
    expect(book().currentVersion).toBe(2);
    expect((await post(base, 'notify-version', { version: 2 })).status).toBe(409);
    expect(sendGmailEmail).toHaveBeenCalledTimes(1);
  });
  it('email cliente risolta dal lavoro quando manca nella galleria', async () => {
    pages(); await publishVersion('book', 2, 1, 2); h.docs.delete('galleries/gallery'); book().jobId='job';
    h.docs.set('jobs/job', { clientiIds:['client'] }); h.docs.set('clienti/client',{ email:'job-client@example.test' });
    expect((await post(base,'notify-version',{version:2})).status).toBe(200);
    expect(vi.mocked(sendGmailEmail).mock.calls[0][0]).toBe('job-client@example.test');
  });
  it('la prima versione non genera email automatica', async () => {
    expect(await (await post(base,'notify-version',{version:1})).json()).toMatchObject({skipped:'first-version'}); expect(sendGmailEmail).not.toHaveBeenCalled();
  });
  it('non permette di aggirare la pubblicazione con PATCH currentVersion', async () => {
    const response=await fetch(`${base}/book`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({currentVersion:2})});
    expect(response.status).toBe(409); expect(book().currentVersion).toBe(1);
  });
  it('il token non apre il mockup di una bozza privata', async () => { expect((await fetch(`${base}/by-token/same-token-long/mockup?version=2`)).status).toBe(404); });
  it('non notifica una versione precedente o in stampa', async () => {
    pages(); await publishVersion('book',2,1,2); book().locked=true;
    expect((await post(base,'notify-version',{version:2})).status).toBe(409); expect(sendGmailEmail).not.toHaveBeenCalled();
  });
  it.each(['PATCH','DELETE'])('non altera pagine pubblicate tramite %s', async method => {
    pages(); await publishVersion('book',2,1,2);
    const response=await fetch(`${base}/book/pages/p0`,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify({pageNumber:3})});
    expect(response.status).toBe(409); expect(h.docs.get('photobookPages/p0')!.pageNumber).toBe(1);
  });
  it('upload bozza registra pagina e contatore insieme senza email', async () => {
    const image = await sharp({create:{width:600,height:400,channels:3,background:'#997744'}}).jpeg().toBuffer();
    const response=await fetch(`${base}/book/versions/2/pages?pageNumber=1&fileName=pagina.jpg`,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:image});
     expect(response.status).toBe(200); expect(book().versions[1].pageCount).toBe(1); expect(book().currentVersion).toBe(1); expect(sendGmailEmail).not.toHaveBeenCalled();
     expect((await response.json()).page).toMatchObject({ pageNumber: 1, fileName: 'pagina.jpg' });
     expect([...h.docs.entries()].find(([path]) => path.startsWith('photobookPages/'))?.[1].fileName).toBe('pagina.jpg');
  });
  it('lock durante upload impedisce scrittura pagina e contatore', async () => {
    const image = await sharp({create:{width:600,height:400,channels:3,background:'#997744'}}).jpeg().toBuffer();
    h.beforeTransaction=()=>{book().locked=true;};
    const response=await fetch(`${base}/book/versions/2/pages?pageNumber=1`,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:image});
    expect(response.status).toBe(409); expect(book().versions[1].pageCount).toBe(0); expect([...h.docs.keys()].filter(k=>k.startsWith('photobookPages/'))).toHaveLength(0);
  });
  it('eliminare una pagina di bozza aggiorna il contatore', async () => { pages(); expect((await fetch(`${base}/book/pages/p0`,{method:'DELETE'})).status).toBe(200); expect(book().versions[1].pageCount).toBe(1); expect(h.docs.has('photobookPages/p0')).toBe(false); });
  it('upload su versione pubblicata rifiutato prima di memorizzare la pagina', async () => {
    pages(); await publishVersion('book',2,1,2);
    expect((await fetch(`${base}/book/versions/2/pages?pageNumber=3`,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:Buffer.alloc(1200)})).status).toBe(409); expect(book().versions[1].pageCount).toBe(2);
  });
  it.each(['versions', 'publish-version', 'notify-version'])('non amministratore non può chiamare %s', async path => {
    expect((await post(base, path, { version: 2, expectedCurrentVersion: 1, expectedPageCount: 2 }, false)).status).toBe(403); expect(sendGmailEmail).not.toHaveBeenCalled();
  });
  it('un link sconosciuto non legge il fotolibro', async () => { expect((await fetch(`${base}/by-token/unknown`)).status).toBe(404); });
});
describe('Versioni fotolibro: bozza, pubblicazione e concorrenza', () => {
  it('creare una bozza non cambia link e versione visibile', async () => {
    await createVersionDraft('book', 'Correzioni');
    expect(book()).toMatchObject({ currentVersion: 1, token: 'same-token-long' });
    expect(book().versions[2]).toMatchObject({ version: 3, status: 'draft', pageCount: 0, label: 'Correzioni' });
  });
  it('due creazioni simultanee producono numeri distinti', async () => {
    await Promise.all([createVersionDraft('book', null), createVersionDraft('book', null)]);
    expect(book().versions.map((v: { version: number }) => v.version)).toEqual([1, 2, 3, 4]);
  });
  it('blocca la creazione in stampa', async () => { book().locked = true; await expect(createVersionDraft('book', null)).rejects.toMatchObject({ status: 409 }); });
  it('rifiuta fotolibro mancante', async () => { await expect(createVersionDraft('missing', null)).rejects.toMatchObject({ status: 404 }); });
  it('pubblica pagine complete lasciando invariata la versione precedente', async () => {
    pages(); const old = structuredClone(book().versions[0]); await publishVersion('book', 2, 1, 2);
    expect(book().currentVersion).toBe(2); expect(book().versions[0]).toEqual(old); expect(book().versions[1].status).toBe('published');
  });
  it.each([[], [1], [1, 1], [1, 3], [0, 1], [1, 2, 3]])('rifiuta conteggio o numerazione errata %j', async (...args) => {
    const numbers = args as number[]; pages(numbers);
    await expect(publishVersion('book', 2, 1, 2)).rejects.toMatchObject({ status: 409 }); expect(book().currentVersion).toBe(1);
  });
  it.each([0, -1, 1.5, NaN, 10000])('rifiuta versione non valida %s', async version => { await expect(publishVersion('book', version, 1, 2)).rejects.toMatchObject({ status: 400 }); });
  it('rifiuta contatore pagine incoerente', async () => { pages(); book().versions[1].pageCount = 7; await expect(publishVersion('book', 2, 1, 2)).rejects.toMatchObject({ status: 409 }); });
  it('rifiuta una sessione studio obsoleta', async () => { pages(); book().currentVersion = 3; await expect(publishVersion('book', 2, 1, 2)).rejects.toMatchObject({ status: 409 }); });
  it('una vecchia bozza non sostituisce una versione più recente già pubblicata', async () => { pages(); book().currentVersion=3; await expect(publishVersion('book',2,3,2)).rejects.toMatchObject({status:409}); });
  it('rifiuta pubblicazione in stampa', async () => { pages(); book().locked = true; await expect(publishVersion('book', 2, 1, 2)).rejects.toMatchObject({ status: 409 }); });
  it('ripetere la pubblicazione non duplica le revisioni', async () => { pages(); await Promise.all([publishVersion('book', 2, 1, 2), publishVersion('book', 2, 1, 2)]); expect(book().currentVersion).toBe(2); });
  it('non conta le pagine di un altro fotolibro', async () => { pages(); h.docs.get('photobookPages/p1')!.photobookId = 'other'; await expect(publishVersion('book', 2, 1, 2)).rejects.toMatchObject({ status: 409 }); });
});
describe('Continuità mockup fra versioni', () => {
  beforeEach(() => {
    pages();
    h.docs.set('photobooks/book/mockups/v1', { version: 1, revision: 8, status: 'confirmed', confirmedAt: 'yesterday', reportPath: 'private/report', clientApproval: { revision: 8, approvedAt: 'yesterday' }, configuration: { photoAssetId: 'front', backPhotoAssetId: 'back', topText: 'Anna e Marco' } });
    h.docs.set('photobooks/book/mockupOffers/v1', { revision: 2, options: [{ name: 'Plaza' }] });
    h.docs.set('photobooks/book/mockupAssets/front', { version: 1, storagePath: 'private/front.jpg' });
    h.docs.set('photobooks/book/mockupAssets/back', { version: 1, storagePath: 'private/back.jpg' });
  });
  it('conserva foto, retro e nomi senza alterare conferma o asset precedenti', async () => {
    const old = structuredClone(h.docs.get('photobooks/book/mockups/v1'));
    await publishVersion('book', 2, 1, 2);
    const next = h.docs.get('photobooks/book/mockups/v2')!;
    expect(next).toMatchObject({ version: 2, revision: 1, status: 'draft', configuration: { topText: 'Anna e Marco' } });
    expect(next.reportPath).toBeUndefined(); expect(next.confirmedAt).toBeUndefined(); expect(next.clientApproval).toBeUndefined();
    expect(h.docs.get('photobooks/book/mockups/v1')).toEqual(old);
    for (const field of ['photoAssetId', 'backPhotoAssetId']) expect(h.docs.get(`photobooks/book/mockupAssets/${next.configuration[field]}`)?.version).toBe(2);
    expect(h.docs.get('photobooks/book/mockupAssets/front')?.version).toBe(1);
    expect(h.docs.get('photobooks/book/mockupOffers/v2')).toEqual(h.docs.get('photobooks/book/mockupOffers/v1'));
  });
  it.each(['front', 'back'])('asset mancante %s annulla tutta la pubblicazione', async id => {
    h.docs.delete(`photobooks/book/mockupAssets/${id}`);
    await expect(publishVersion('book', 2, 1, 2)).rejects.toMatchObject({ status: 409 });
    expect(book().currentVersion).toBe(1); expect(h.docs.has('photobooks/book/mockups/v2')).toBe(false);
  });
  it('rifiuta asset appartenente a versione diversa', async () => { h.docs.get('photobooks/book/mockupAssets/front')!.version = 9; await expect(publishVersion('book', 2, 1, 2)).rejects.toMatchObject({ status: 409 }); });
  it('supporta incisione senza fotografie', async () => { h.docs.get('photobooks/book/mockups/v1')!.configuration = { photoAssetId: null }; await publishVersion('book', 2, 1, 2); expect(h.docs.get('photobooks/book/mockups/v2')!.configuration.photoAssetId).toBeNull(); });
  it('non sovrascrive un mockup già presente nella bozza', async () => { h.docs.set('photobooks/book/mockups/v2', { revision: 1 }); await expect(publishVersion('book', 2, 1, 2)).rejects.toMatchObject({ status: 409 }); });
});
