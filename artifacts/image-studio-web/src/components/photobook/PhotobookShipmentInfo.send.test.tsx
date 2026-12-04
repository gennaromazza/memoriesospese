// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Photobook } from '@/lib/photobooks';

const mocks = vi.hoisted(() => ({ send: vi.fn(), toast: vi.fn() }));
vi.mock('@/lib/queryClient', async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  return { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }), apiRequest: vi.fn() };
});
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/lib/labs', () => ({ getAllLabs: async () => [{ id: 'lab', nome: 'Laboratorio test', email: 'lab@example.test', attivo: true }] }));
vi.mock('@/lib/labShipments', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/labShipments')>(),
  getShipment: async () => ({
    id: 'shipment', sourceType: 'photobook', photobookId: 'book', photobookVersion: 1,
    labId: 'lab', status: 'da_inviare', shareableLink: 'https://drive.google.com/example',
    files: [{ name: 'pagina-001.jpg', driveFileId: 'page', kind: 'original' }],
    pageTransfer: { status: 'completed', total: 1, transferred: 1, skipped: 0, failed: [] },
  }),
  sendShipment: (...args: unknown[]) => mocks.send(...args),
}));
vi.mock('./PhotobookShipmentOperations', () => ({ default: () => null }));
vi.mock('@/components/jobs/operativo/LabFileUploader', () => ({ default: () => null }));
vi.mock('./PhotobooksManager.css', () => ({}));

import { queryClient } from '@/lib/queryClient';
import { PhotobookShipmentInfo } from './PhotobooksManager';

const book = { id: 'book', name: 'Album test', currentVersion: 1, versions: [{ version: 1, pageCount: 1 }] } as Photobook;
beforeEach(() => { mocks.send.mockReset(); mocks.toast.mockReset(); queryClient.clear(); });
afterEach(() => { cleanup(); queryClient.clear(); });
const openShipment = () => render(<QueryClientProvider client={queryClient}><PhotobookShipmentInfo shipmentId="shipment" book={book} /></QueryClientProvider>);

describe('Photolibri: invio con file già su Drive', () => {
  it('mostra l’avviso senza errore rosso e invia solo dopo il clic sulla conferma', async () => {
    mocks.send.mockRejectedValueOnce(Object.assign(new Error('Verifica Drive'), { code: 'MANUAL_DRIVE_FILES_CONFIRMATION_REQUIRED' }));
    mocks.send.mockResolvedValueOnce({ id: 'shipment', labNome: 'Laboratorio test' });
    openShipment();
    fireEvent.click(await screen.findByTestId('button-send-lab-email'));
    const confirm = await screen.findByRole('button', { name: 'Ho verificato Drive: invia il link' });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenNthCalledWith(1, 'shipment', undefined, false);
    expect(screen.queryByText(/Invio non confermato/)).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
    expect(mocks.send).toHaveBeenNthCalledWith(2, 'shipment', undefined, true);
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Email inviata al laboratorio' })));
    expect(screen.queryByTestId('manual-drive-files-warning')).toBeNull();
  });

  it('non trasforma un vero errore di invio in un’autorizzazione a procedere', async () => {
    mocks.send.mockRejectedValueOnce(new Error('Invio già in corso'));
    openShipment();
    fireEvent.click(await screen.findByTestId('button-send-lab-email'));
    await screen.findByText(/Invio non confermato/);
    expect(screen.queryByTestId('manual-drive-files-warning')).toBeNull();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Errore invio email' }));
  });
});
