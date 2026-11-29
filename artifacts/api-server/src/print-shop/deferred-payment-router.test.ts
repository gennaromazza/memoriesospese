import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

vi.mock('../firebase-admin.js', () => ({ db: {}, storage: {} }));
vi.mock('../email-routes.js', () => ({ getStudioContactInfo: vi.fn(), sendGmailEmail: vi.fn() }));
vi.mock('../google-drive.js', () => ({
  createShipmentFolder: vi.fn(), deleteDriveFile: vi.fn(), findShipmentFolderByShipmentId: vi.fn(),
  findOrCreateLabParentFolder: vi.fn(), revokeShipmentFolderPermission: vi.fn(),
  shareShipmentFolderWithUser: vi.fn(), uploadStreamToDriveFolder: vi.fn(),
  findDriveFilesInFolder: vi.fn(),
}));
vi.mock('./auth.js', () => ({
  authenticatePrintShop: (_req: any, _res: any, next: any) => next(),
  requirePrintShopCustomer: (_req: any, _res: any, next: any) => next(),
}));
vi.mock('./paypal-orders.js', async (actual) => ({
  ...await actual<any>(), loadPayPalOrdersConfig: () => ({ environment: 'sandbox' }),
}));
import { createPrintShopRouter } from './router.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  })));
});

async function harness() {
  const service: any = {
    listLabShipments: vi.fn(async () => [{ id: 'shipment', transfer: { status: 'failed' } }]),
    createLabShipment: vi.fn(async () => ({
      id: 'shipment',
      reused: false,
      transfer: { status: 'pending' },
    })),
    acceptDraftManually: vi.fn(async () => ({ fulfillment: { status: 'awaiting_payment' } })),
    acceptDraftAndCollectPayment: vi.fn(async () => ({ payment: { status: 'paid' } })),
    authorizeDeferredPayment: vi.fn(async () => ({ payment: { status: 'deferred' } })),
    restoreDeferredCandidate: vi.fn(async () => ({ payment: { status: 'pending' } })),
    collectDeferredPayment: vi.fn(async () => ({ payment: { status: 'paid' } })),
    resendCustomerNotification: vi.fn(async () => ({ sent: true, skipped: false })),
    recordOutsidePlatformDelivery: vi.fn(async () => ({
      order: { fulfillment: { status: 'delivered' } },
      idempotentReplay: false,
      notification: null,
    })),
    correctOutsidePlatformDelivery: vi.fn(async () => ({
      order: { fulfillment: { status: 'delivered' } },
      idempotentReplay: false,
    })),
  };
  const scheduleBackground = vi.fn();
  const app = express();
  app.use(express.json());
  app.use('/api/print-shop', createPrintShopRouter({
    service, storage: {}, adminEmails: ['admin@example.test'],
    scheduleBackground,
    authenticate(req: any, res, next) {
      const role = req.get('x-test-role');
      if (!role) { res.sendStatus(401); return; }
      req.user = { uid: role, email: `${role}@example.test` };
      next();
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port;
  const post = (path: string, role: string | null, data: unknown) => fetch(
    `http://127.0.0.1:${port}/api/print-shop/admin/orders/test/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(role ? { 'x-test-role': role } : {}) },
      body: JSON.stringify(data),
    },
  );
  return { service, scheduleBackground, post, transfer: (shipmentId: string, role: string | null) => post(
    `lab-shipments/${shipmentId}/transfer`, role, {},
  ) };
}

describe('Deferred payment route boundaries', () => {
  it.each(['accept-draft', 'accept-and-collect', 'deferred-payment', 'restore', 'collect'])('refuses anonymous and non-admin %s requests', async action => {
    const h = await harness();
    expect((await h.post(action, null, {})).status).toBe(401);
    expect((await h.post(action, 'customer', {})).status).toBe(403);
    expect(h.service.authorizeDeferredPayment).not.toHaveBeenCalled();
    expect(h.service.restoreDeferredCandidate).not.toHaveBeenCalled();
    expect(h.service.collectDeferredPayment).not.toHaveBeenCalled();
    expect(h.service.acceptDraftManually).not.toHaveBeenCalled();
    expect(h.service.acceptDraftAndCollectPayment).not.toHaveBeenCalled();
  });
  it.each(['deferred-payment', 'restore'])('requires explicit note and confirmation for %s', async action => {
    const h = await harness();
    for (const body of [{}, { note: '   ', confirmed: true }, { note: 'Approval', confirmed: false },
      { note: 'Approval', confirmed: true, amountCents: 1 }]) {
      expect((await h.post(action, 'admin', body)).status).toBe(400);
    }
    expect((await h.post(action, 'admin', { note: '  Approval  ', confirmed: true })).status).toBe(200);
    const method = action === 'restore' ? h.service.restoreDeferredCandidate : h.service.authorizeDeferredPayment;
    expect(method).toHaveBeenCalledWith('test', 'admin@example.test', { note: 'Approval', confirmed: true });
  });
  it('requires the displayed quote snapshot and admin confirmation for manual acceptance', async () => {
    const h = await harness();
    const valid = { note: 'Phone request', confirmed: true, expectedQuoteFingerprint: 'quote',
      expectedSnapshotHash: 'snapshot', expectedTotalCents: 1000 };
    for (const data of [{}, { ...valid, confirmed: false }, { ...valid, expectedTotalCents: 0 },
      { ...valid, expectedSnapshotHash: '' }, { ...valid, termsAccepted: true }]) {
      expect((await h.post('accept-draft', 'admin', data)).status).toBe(400);
    }
    expect(h.service.acceptDraftManually).not.toHaveBeenCalled();
    expect((await h.post('accept-draft', 'admin', valid)).status).toBe(200);
    expect(h.service.acceptDraftManually).toHaveBeenCalledWith('test', 'admin@example.test', valid);
  });
  it('requires a complete quote, real receipt method, date and confirmation to accept and collect', async () => {
    const h = await harness();
    const valid = {
      note: 'Incassato in studio', confirmed: true, method: 'cash',
      receivedAt: '2026-10-03T09:00:00Z', expectedQuoteFingerprint: 'quote',
      expectedSnapshotHash: 'snapshot', expectedTotalCents: 1500, lowResolutionConfirmed: true,
    };
    for (const body of [
      {},
      { ...valid, confirmed: false },
      { ...valid, method: 'paypal' },
      { ...valid, receivedAt: 'yesterday' },
      { ...valid, expectedTotalCents: 0 },
      { ...valid, expectedSnapshotHash: '' },
      { ...valid, amountCents: 1 },
    ]) {
      expect((await h.post('accept-and-collect', 'admin', body)).status).toBe(400);
    }
    expect(h.service.acceptDraftAndCollectPayment).not.toHaveBeenCalled();
    expect((await h.post('accept-and-collect', 'admin', valid)).status).toBe(200);
    expect(h.service.acceptDraftAndCollectPayment).toHaveBeenCalledWith('test', 'admin@example.test', valid);
  });
  it('rejects fictitious PayPal, partial amounts and invalid receipt dates', async () => {
    const h = await harness();
    const valid = { note: 'Received', confirmed: true, method: 'cash', receivedAt: '2026-10-03T09:00:00Z' };
    for (const body of [{ ...valid, method: 'paypal' }, { ...valid, amountCents: 1 }, { ...valid, receivedAt: 'yesterday' }]) {
      expect((await h.post('collect', 'admin', body)).status).toBe(400);
    }
    expect(h.service.collectDeferredPayment).not.toHaveBeenCalled();
    expect((await h.post('collect', 'admin', valid)).status).toBe(200);
  });

  it('protects customer-email resends and requires an explicit confirmation', async () => {
    const h = await harness();
    const action = 'customer-notifications/manual_acceptance/resend';
    expect((await h.post(action, null, { confirmed: true })).status).toBe(401);
    expect((await h.post(action, 'customer', { confirmed: true })).status).toBe(403);
    expect((await h.post(action, 'admin', { confirmed: false })).status).toBe(400);
    expect((await h.post(action, 'admin', { confirmed: true, extra: true })).status).toBe(400);
    expect((await h.post('customer-notifications/not-a-kind/resend', 'admin', { confirmed: true })).status)
      .toBe(400);
    expect(h.service.resendCustomerNotification).not.toHaveBeenCalled();

    expect((await h.post(action, 'admin', { confirmed: true })).status).toBe(200);
    expect(h.service.resendCustomerNotification).toHaveBeenCalledWith(
      'test',
      'manual_acceptance',
      'admin@example.test',
    );
  });

  it('protects outside-platform delivery and requires its note, confirmation and notification choice', async () => {
    const h = await harness();
    const action = 'delivered-outside-platform';
    expect((await h.post(action, null, {})).status).toBe(401);
    expect((await h.post(action, 'customer', {})).status).toBe(403);
    for (const body of [
      {},
      { confirmed: false, note: 'Consegnato', notifyCustomer: false },
      { confirmed: true, note: '   ', notifyCustomer: false },
      { confirmed: true, note: 'Consegnato', notifyCustomer: 'yes' },
      { confirmed: true, note: 'Consegnato', notifyCustomer: false, extra: true },
    ]) {
      expect((await h.post(action, 'admin', body)).status).toBe(400);
    }
    expect(h.service.recordOutsidePlatformDelivery).not.toHaveBeenCalled();

    const response = await h.post(action, 'admin', {
      confirmed: true,
      note: 'Consegnato a mano fuori piattaforma',
      notifyCustomer: true,
    });
    expect(response.status).toBe(200);
    expect(h.service.recordOutsidePlatformDelivery).toHaveBeenCalledWith(
      'test',
      'admin@example.test',
      { confirmed: true, note: 'Consegnato a mano fuori piattaforma', notifyCustomer: true },
    );
  });

  it('protects outside-delivery corrections and validates the complete audit request', async () => {
    const h = await harness();
    const action = 'delivered-outside-platform/corrections';
    const valid = {
      confirmed: true,
      correctionId: 'c5a67867-23aa-44da-a188-1444b5a7f779',
      reason: 'La data nella nota era errata',
      correctedNote: 'ritirato il 30 agosto',
    };

    expect((await h.post(action, null, valid)).status).toBe(401);
    expect((await h.post(action, 'customer', valid)).status).toBe(403);
    for (const body of [
      {},
      { ...valid, confirmed: false },
      { ...valid, correctionId: 'invalid-id' },
      { ...valid, reason: '   ' },
      { ...valid, correctedNote: '   ' },
      { ...valid, extra: true },
    ]) {
      expect((await h.post(action, 'admin', body)).status).toBe(400);
    }
    expect(h.service.correctOutsidePlatformDelivery).not.toHaveBeenCalled();

    const response = await h.post(action, 'admin', valid);
    expect(response.status).toBe(200);
    expect(h.service.correctOutsidePlatformDelivery).toHaveBeenCalledWith(
      'test',
      'admin@example.test',
      valid,
    );
  });
});

describe('Print shop lab transfer retry route', () => {
  it('starts a new transfer once but does not requeue a reused transfer already in progress', async () => {
    const h = await harness();
    const created = await h.post('lab-shipments', 'admin', { labId: 'lab' });
    expect(created.status).toBe(202);
    expect(h.scheduleBackground).toHaveBeenCalledTimes(1);

    const reused = await harness();
    reused.service.createLabShipment.mockResolvedValue({
      id: 'shipment',
      reused: true,
      transfer: { status: 'running' },
    });
    const response = await reused.post('lab-shipments', 'admin', { labId: 'lab' });
    expect(response.status).toBe(202);
    expect(reused.scheduleBackground).not.toHaveBeenCalled();
  });

  it('requeues a failed reused transfer for recovery', async () => {
    const h = await harness();
    h.service.createLabShipment.mockResolvedValue({
      id: 'shipment',
      reused: true,
      transfer: { status: 'failed' },
    });
    expect((await h.post('lab-shipments', 'admin', { labId: 'lab' })).status).toBe(202);
    expect(h.scheduleBackground).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'partial'])('queues one safe retry for a %s transfer', async status => {
    const h = await harness();
    h.service.listLabShipments.mockResolvedValue([{ id: 'shipment', transfer: { status } }]);

    const response = await h.transfer('shipment', 'admin');

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ shipmentId: 'shipment', status: 'queued' });
    expect(h.scheduleBackground).toHaveBeenCalledTimes(1);
  });

  it.each(['pending', 'running'])('does not queue another attempt while transfer is %s', async status => {
    const h = await harness();
    h.service.listLabShipments.mockResolvedValue([{ id: 'shipment', transfer: { status } }]);

    const response = await h.transfer('shipment', 'admin');

    expect(response.status).toBe(409);
    expect(h.scheduleBackground).not.toHaveBeenCalled();
  });

  it('does not duplicate a completed transfer and rejects missing shipments', async () => {
    const h = await harness();
    h.service.listLabShipments.mockResolvedValue([{ id: 'shipment', transfer: { status: 'completed' } }]);
    const complete = await h.transfer('shipment', 'admin');
    expect(complete.status).toBe(200);
    expect(await complete.json()).toMatchObject({ status: 'completed' });
    expect(h.scheduleBackground).not.toHaveBeenCalled();

    h.service.listLabShipments.mockResolvedValue([]);
    expect((await h.transfer('missing', 'admin')).status).toBe(404);
    expect(h.scheduleBackground).not.toHaveBeenCalled();
  });
});