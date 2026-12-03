// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({
  currentEmail: '',
  apiRequest: vi.fn(),
  getClienteById: vi.fn(),
  updateCliente: vi.fn(),
  invalidateQueries: vi.fn(async () => {}),
  toast: vi.fn(),
  manualPayload: null as Record<string, any> | null,
}));

vi.mock('@/context/FirebaseAuthContext', () => ({
  useFirebaseAuth: () => ({ user: { uid: 'studio-admin' } }),
}));
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: h.toast }),
}));
vi.mock('@/lib/queryClient', () => ({
  apiRequest: h.apiRequest,
  queryClient: { invalidateQueries: h.invalidateQueries },
}));
vi.mock('@/lib/clienti', () => ({
  getClienteById: h.getClienteById,
  updateCliente: h.updateCliente,
}));
vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  where: vi.fn(() => ({})),
  orderBy: vi.fn(() => ({})),
  query: vi.fn(() => ({})),
  getDocs: vi.fn(async () => ({ docs: [] })),
}));
vi.mock('@/components/jobs/EditClienteModal', () => ({
  default: ({ open, cliente, onSave, onOpenChange }: any) => {
    if (!open) return null;
    return <div role="dialog" aria-label="Modifica scheda cliente">
      <label>
        Email cliente
        <input aria-label="Email cliente" defaultValue={cliente.email}
          onChange={(event) => { cliente.email = event.target.value; }} />
      </label>
      <button type="button" onClick={async () => {
        await onSave({ email: cliente.email });
        onOpenChange(false);
      }}>Salva cliente</button>
    </div>;
  },
}));

import QuoteManagementPanel from './QuoteManagementPanel';

const quote = {
  id: 'quote1',
  jobId: 'job1',
  clienteId: 'client1',
  status: 'inviato',
  type: 'fisso',
  publicToken: 'public-token',
  clientiInfo: [{ id: 'client1', nome: 'Mario', cognome: 'Rossi', email: '' }],
} as any;

function recipientReview() {
  const valid = !!h.currentEmail && /^[^@]+@[^@]+\.[^@]+$/.test(h.currentEmail);
  return {
    clients: [{
      clientId: 'client1',
      name: 'Mario Rossi',
      email: valid ? h.currentEmail : null,
      valid,
      issue: valid ? null : 'missing_email',
    }],
    recipientEmails: valid ? [h.currentEmail.toLowerCase()] : [],
  };
}

describe('QuoteManagementPanel — correzione recapiti prima della firma', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    h.currentEmail = '';
    h.manualPayload = null;
    h.toast.mockClear();
    h.invalidateQueries.mockClear();
    h.getClienteById.mockImplementation(async () => ({
      id: 'client1',
      nome: 'Mario',
      cognome: 'Rossi',
      email: h.currentEmail,
      sourceRefs: {},
      lifecycle: {},
    }));
    h.updateCliente.mockImplementation(async (_id, updates) => {
      h.currentEmail = updates.email;
    });
    h.apiRequest.mockImplementation(async (method: string, path: string, payload?: any) => {
      if (method === 'GET' && path.endsWith('/signature/recipients')) {
        return { ok: true, json: async () => recipientReview() };
      }
      if (method === 'PATCH' && path.endsWith('/signature/manual')) {
        h.manualPayload = payload;
        return {
          ok: true,
          json: async () => ({
            message: 'Firma registrata',
            emailStatus: 'sent',
            emailMessage: 'Conferma inviata',
          }),
        };
      }
      return { ok: true, json: async () => ({ docs: [] }) };
    });
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  function renderPanel() {
    return render(
      <QueryClientProvider client={queryClient}>
        <QuoteManagementPanel quote={quote} />
      </QueryClientProvider>,
    );
  }

  it('apre il cliente corretto e aggiorna i destinatari prima di permettere la firma', async () => {
    renderPanel();
    fireEvent.click(screen.getByTestId('button-manual-signature'));
    await screen.findByText('Email mancante');
    fireEvent.click(screen.getByRole('button', { name: 'Apri scheda cliente' }));

    const clientDialog = await screen.findByRole('dialog', { name: 'Modifica scheda cliente' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Email cliente' }), {
      target: { value: 'mario.nuovo@example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salva cliente' }));

    await waitFor(() => expect(document.body.contains(clientDialog)).toBe(false));
    expect((await screen.findAllByText('mario.nuovo@example.test')).length).toBeGreaterThanOrEqual(1);
    expect(h.apiRequest.mock.calls.filter(([method, path]) =>
      method === 'GET' && path.endsWith('/signature/recipients'),
    )).toHaveLength(2);

    fireEvent.change(screen.getByLabelText('Nome Firmante *'), { target: { value: 'Mario Rossi' } });
    fireEvent.change(screen.getByLabelText('Data Firma *'), { target: { value: '2026-12-01' } });
    const confirm = screen.getByRole('button', { name: 'Inserisci Firma' });
    expect(confirm.hasAttribute('disabled')).toBe(false);
    await act(async () => { fireEvent.click(confirm); });

    await waitFor(() => expect(h.manualPayload?.confirmedRecipientEmails).toEqual([
      'mario.nuovo@example.test',
    ]));
  });

  it('porta al lavoro quando il record cliente collegato non esiste più', async () => {
    h.apiRequest.mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path.endsWith('/signature/recipients')) {
        return {
          ok: true,
          json: async () => ({
            clients: [{
              clientId: 'deleted-client',
              name: 'Cliente rimosso',
              email: null,
              valid: false,
              issue: 'missing_record',
            }],
            recipientEmails: [],
          }),
        };
      }
      return { ok: true, json: async () => ({ docs: [] }) };
    });
    renderPanel();
    fireEvent.click(screen.getByTestId('button-manual-signature'));
    const link = await screen.findByRole('link', { name: 'Apri il lavoro per collegare il cliente' });
    expect(link.getAttribute('href')).toBe('/admin/jobs/job1');
  });
});
