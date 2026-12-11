import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requests: [] as Array<{ path: string; method?: string }>,
  responses: [] as Response[],
}));

vi.mock('./drive-request.js', () => ({
  boundedDriveRequest: async (path: string, options?: { method?: string }) => {
    h.requests.push({ path, method: options?.method });
    const response = h.responses.shift();
    if (!response) throw new Error('Unexpected Google Drive request');
    return response;
  },
  driveSessionRequest: vi.fn(),
}));

const { listDriveImagesInFolder, openDriveImageFromFolder } = await import('./google-drive.js');

describe('quick mockup Drive image helpers', () => {
  it('lists supported raster images and excludes oversized or unsafe formats', async () => {
    h.requests = [];
    h.responses = [Response.json({
      files: [
        { id: 'jpg', name: 'album-cover.jpg', mimeType: 'image/jpeg', size: '1234' },
        { id: 'svg', name: 'logo.svg', mimeType: 'image/svg+xml', size: '20' },
        { id: 'large', name: 'large.png', mimeType: 'image/png', size: '50000001' },
        { id: 'heic', name: 'raw.heic', mimeType: 'image/heic', size: '1000' },
      ],
    })];

    await expect(listDriveImagesInFolder('folder-123')).resolves.toEqual([
      { fileId: 'jpg', name: 'album-cover.jpg', mimeType: 'image/jpeg', size: 1234 },
    ]);
    const query = new URLSearchParams(h.requests[0].path.split('?')[1]);
    expect(query.get('q')).toContain("'folder-123' in parents");
    expect(query.get('supportsAllDrives')).toBe('true');
  });

  it('opens content only after Drive confirms the image still has the expected parent', async () => {
    h.requests = [];
    h.responses = [
      Response.json({ parents: ['folder-123'], name: 'cover.png', mimeType: 'image/png', size: '11' }),
      new Response('image-bytes', { headers: { 'Content-Type': 'image/png' } }),
    ];
    const opened = await openDriveImageFromFolder('image-123', 'folder-123');
    expect(opened).not.toBeNull();
    expect(opened).toMatchObject({ name: 'cover.png', mimeType: 'image/png', size: '11' });
    const chunks: Buffer[] = [];
    for await (const chunk of opened!.stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString()).toBe('image-bytes');
    expect(h.requests[1].path).toContain('alt=media');

    h.requests = [];
    h.responses = [Response.json({ parents: ['other-folder'], name: 'foreign.jpg', mimeType: 'image/jpeg' })];
    await expect(openDriveImageFromFolder('foreign-image', 'folder-123')).resolves.toBeNull();
    expect(h.requests).toHaveLength(1);
  });

  it('does not serve SVG content to the renderer', async () => {
    h.requests = [];
    h.responses = [Response.json({ parents: ['folder-123'], name: 'graphic.svg', mimeType: 'image/svg+xml' })];
    await expect(openDriveImageFromFolder('graphic', 'folder-123')).resolves.toBeNull();
    expect(h.requests).toHaveLength(1);
  });
});
