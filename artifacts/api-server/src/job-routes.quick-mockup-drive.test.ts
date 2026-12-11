import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { Readable } from 'node:stream';

const h = vi.hoisted(() => ({
  jobs: new Map<string, any>(),
  shipments: new Map<string, any>(),
  userEmail: 'gennaro.mazzacane@gmail.com',
  updates: [] as Array<{ collection: string; id: string; data: Record<string, unknown> }>,
  folderMetadata: vi.fn(),
  listImages: vi.fn(),
  openImage: vi.fn(),
}));

vi.mock('./firebase-admin.js', () => ({
  db: {
    collection: (collection: string) => ({
      doc: (id: string) => ({
        get: async () => {
          const value = collection === 'jobs' ? h.jobs.get(id) : h.shipments.get(id);
          return { exists: !!value, data: () => value };
        },
        update: async (data: Record<string, unknown>) => {
          h.updates.push({ collection, id, data });
          const store = collection === 'jobs' ? h.jobs : h.shipments;
          const current = store.get(id) || {};
          const next = { ...current };
          for (const [key, value] of Object.entries(data)) {
            if ((value as any)?.__delete) delete next[key];
            else next[key] = value;
          }
          store.set(id, next);
        },
      }),
    }),
  },
  Timestamp: { now: () => 'now' },
  FieldValue: { delete: () => ({ __delete: true }), serverTimestamp: () => 'server-time' },
}));

vi.mock('./email-routes.js', () => ({
  sendGmailEmail: vi.fn(),
  getStudioContactInfo: vi.fn(),
  getSiteBaseUrl: () => 'https://example.test',
  authenticateFirebase: (req: any, _res: any, next: any) => {
    req.user = { email: h.userEmail };
    next();
  },
}));
vi.mock('./google-calendar.js', () => ({
  getEvents: vi.fn(),
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
  getEventById: vi.fn(),
  createEuropeRomeDate: vi.fn(),
}));
vi.mock('./job-aggregates.js', () => ({ recomputeJobAggregates: vi.fn() }));
vi.mock('./google-drive.js', () => ({
  getDriveFolderMetadata: (...args: unknown[]) => h.folderMetadata(...args),
  listDriveImagesInFolder: (...args: unknown[]) => h.listImages(...args),
  openDriveImageFromFolder: (...args: unknown[]) => h.openImage(...args),
}));

const { default: jobRoutes } = await import('./job-routes.js');

const app = express();
app.use(express.json());
app.use('/api/jobs', jobRoutes);
let server: ReturnType<typeof app.listen>;
let origin = '';

beforeAll(async () => {
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port');
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

beforeEach(() => {
  h.jobs.clear();
  h.shipments.clear();
  h.userEmail = 'gennaro.mazzacane@gmail.com';
  h.updates = [];
  h.folderMetadata.mockReset();
  h.folderMetadata.mockImplementation(async (id: string) => ({
    id, name: `Cartella ${id}`, mimeType: 'application/vnd.google-apps.folder',
  }));
  h.listImages.mockReset();
  h.listImages.mockResolvedValue([{ fileId: 'image-1', name: 'copertina.jpg', mimeType: 'image/jpeg', size: 123 }]);
  h.openImage.mockReset();
  h.openImage.mockImplementation(async (fileId: string, folderId: string) => fileId === 'image-1'
    ? { stream: Readable.from([Buffer.from('image-bytes')]), name: 'copertina.jpg', mimeType: 'image/jpeg', size: '11' }
    : null);
  h.jobs.set('job-1', { nomeEvento: 'Lavoro', mockupDriveFolderId: 'job-folder', mockupDriveFolderName: 'Foto lavoro' });
  h.shipments.set('shipment-1', {
    jobId: 'job-1', labId: 'lab-1', sourceType: 'job', driveFolderId: 'shipment-folder', descrizione: 'Stampa album',
  });
});

async function request(path: string, method = 'GET', body?: unknown) {
  return fetch(`${origin}/api/jobs${path}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe('job quick mockup Drive routes', () => {
  it('saves only a verified Drive folder on the job', async () => {
    const response = await request('/job-1/mockup-drive-folder', 'PUT', {
      folderUrl: 'https://drive.google.com/drive/folders/new-folder',
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ folder: { name: 'Cartella new-folder' } });
    expect(h.jobs.get('job-1')).toMatchObject({
      mockupDriveFolderId: 'new-folder',
      mockupDriveFolderName: 'Cartella new-folder',
    });
  });

  it('rejects unrelated links and non-folder Drive items', async () => {
    const unrelated = await request('/job-1/mockup-drive-folder', 'PUT', {
      folderUrl: 'https://example.test/drive/folders/folder-123',
    });
    expect(unrelated.status).toBe(400);

    h.folderMetadata.mockResolvedValueOnce({
      id: 'file-123', name: 'Immagine', mimeType: 'image/jpeg', trashed: false,
    });
    const file = await request('/job-1/mockup-drive-folder', 'PUT', { folderUrl: 'file-123' });
    expect(file.status).toBe(400);
  });

  it('lists files only from the linked job folder or the same-job, same-lab direct shipment', async () => {
    const jobResponse = await request('/job-1/mockup-drive-files?source=job');
    expect(jobResponse.status).toBe(200);
    await expect(jobResponse.json()).resolves.toMatchObject({
      source: 'job', folderName: 'Cartella job-folder', files: [{ fileId: 'image-1' }],
    });
    expect(h.listImages).toHaveBeenLastCalledWith('job-folder');

    const shipmentResponse = await request('/job-1/mockup-drive-files?source=shipment&shipmentId=shipment-1&labId=lab-1');
    expect(shipmentResponse.status).toBe(200);
    await expect(shipmentResponse.json()).resolves.toMatchObject({ source: 'shipment', folderName: 'Stampa album' });
    expect(h.listImages).toHaveBeenLastCalledWith('shipment-folder');

    const mismatch = await request('/job-1/mockup-drive-files?source=shipment&shipmentId=shipment-1&labId=lab-2');
    expect(mismatch.status).toBe(404);
  });

  it('streams a selected image only after Drive confirms it remains inside the allowed folder', async () => {
    const response = await request('/job-1/mockup-drive-files/image-1/content?source=shipment&shipmentId=shipment-1&labId=lab-1');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.text()).toBe('image-bytes');
    expect(h.openImage).toHaveBeenCalledWith('image-1', 'shipment-folder');

    h.openImage.mockResolvedValueOnce(null);
    const outside = await request('/job-1/mockup-drive-files/foreign-image/content?source=job');
    expect(outside.status).toBe(404);
  });

  it('allows only the configured studio admin and can unlink the job folder', async () => {
    h.userEmail = 'someone-else@example.test';
    expect((await request('/job-1/mockup-drive-folder')).status).toBe(403);

    h.userEmail = 'gennaro.mazzacane@gmail.com';
    const removed = await request('/job-1/mockup-drive-folder', 'DELETE');
    expect(removed.status).toBe(200);
    expect(h.jobs.get('job-1')).not.toHaveProperty('mockupDriveFolderId');
  });
});
