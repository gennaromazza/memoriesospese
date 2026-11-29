import { describe, expect, it, vi } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { POLAROID_SKU, PRINT_SHOP_CATALOG } from '@shared/print-shop-catalog';
import { PRINT_SHOP_CATALOG_VERSION, type PrintShopQuote } from '@shared/print-shop-types';
import { PRINT_SHOP_LEGAL_MANIFEST } from '../../shared/print-shop-legal.js';
import {
  PrintShopHttpError,
  PrintShopService,
  printShopLegalManifestHash,
} from './service.js';
import { FakeFirestore, FakeStorage } from './test-fakes.js';

const identity = { uid: 'user_one', email: 'cliente@example.com' };

describe('Interrupted print transfer recovery', () => {
  function recoveryFixture() {
    const drive = {
      findOrCreateLabParentFolder: vi.fn(),
      createShipmentFolder: vi.fn(),
      findDriveFilesInFolder: vi.fn(async (_folder: string, _name: string): Promise<any[]> => []),
      uploadStreamToDriveFolder: vi.fn(async (_folder: string, name: string, _mime: string, body: any) => {
        for await (const _chunk of body) { /* consume fake storage stream */ }
        return { fileId: `remote-${name}`, size: 4 };
      }),
    };
    const fixture = createService({ drive });
    fixture.db.seed('orders/recovery_order', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
      printShop: { ...baseOrder().printShop, items: [snapshotItem(['asset_one', 'asset_two'])] },
    }));
    for (const id of ['asset_one', 'asset_two']) {
      seedReadyAsset(fixture.db, 'recovery_order', id);
      fixture.storage.put(fixture.db.value(`orders/recovery_order/assets/${id}`).storagePath, Buffer.from('jpeg'));
    }
    fixture.db.seed('labs/recovery_lab', {
      attivo: true, dataProcessingAgreementStatus: 'signed',
      dataProcessingAgreementSignedAt: Timestamp.now(), dataProcessingAgreementReference: 'test',
    });
    fixture.db.seed('labShipments/recovery_shipment', {
      sourceType: 'print_shop', orderId: 'recovery_order', labId: 'recovery_lab',
      status: 'da_inviare', driveFolderId: 'existing-folder',
      createdAt: Timestamp.fromMillis(Date.now() - 3_600_000),
      transfer: {
        status: 'running', transferred: 1, total: 2,
        heartbeatAt: Timestamp.fromMillis(Date.now() - 3_600_000),
      },
      files: [
        { kind: 'manifest', name: 'existing-distinta.html', driveFileId: 'manifest' },
        { kind: 'original', assetId: 'asset_one', transferKey: 'asset_one:original', driveFileId: 'already-copied' },
      ],
    });
    return { ...fixture, drive };
  }

  it('exposes stale running transfers as retryable without changing the stored lease', async () => {
    const { service, db } = recoveryFixture();
    expect((await service.listLabShipments('recovery_order'))[0].transfer).toMatchObject({
      status: 'partial', transferred: 1, total: 2,
    });
    expect(db.value('labShipments/recovery_shipment').transfer.status).toBe('running');
    await db.collection('labShipments').doc('recovery_shipment').update({ 'transfer.heartbeatAt': Timestamp.now() });
    expect((await service.listLabShipments('recovery_order'))[0].transfer.status).toBe('running');
    await expect(service.transferLabShipment('recovery_shipment')).rejects.toMatchObject({ code: 'transfer_running' });
  });

  it('preserves the existing folder and files and uploads only the missing photo', async () => {
    const { service, db, drive } = recoveryFixture();
    await service.transferLabShipment('recovery_shipment');
    expect(drive.createShipmentFolder).not.toHaveBeenCalled();
    expect(drive.uploadStreamToDriveFolder).toHaveBeenCalledTimes(1);
    expect(drive.uploadStreamToDriveFolder.mock.calls[0][1]).toContain('asset_two');
    expect(db.value('labShipments/recovery_shipment').files[1].driveFileId).toBe('already-copied');
    expect(db.value('labShipments/recovery_shipment').transfer).toMatchObject({
      status: 'completed', transferred: 2, total: 2,
    });
  });

  it('reconciles an upload committed on Drive but not recorded locally', async () => {
    const { service, db, drive } = recoveryFixture();
    drive.findDriveFilesInFolder.mockResolvedValue([{ fileId: 'unrecorded-remote', size: 4 }]);
    await service.transferLabShipment('recovery_shipment');
    expect(drive.uploadStreamToDriveFolder).not.toHaveBeenCalled();
    expect(db.value('labShipments/recovery_shipment').files.at(-1).driveFileId).toBe('unrecorded-remote');
  });

  it('stops on ambiguous remote matches without uploading or deleting anything', async () => {
    const { service, db, drive } = recoveryFixture();
    drive.findDriveFilesInFolder.mockResolvedValue([{ fileId: 'one' }, { fileId: 'two' }]);
    await expect(service.transferLabShipment('recovery_shipment')).rejects.toThrow('Più file omonimi');
    expect(drive.uploadStreamToDriveFolder).not.toHaveBeenCalled();
    expect(db.value('labShipments/recovery_shipment').transfer.status).toBe('failed');
  });

  it('fails closed if Drive reconciliation is unavailable', async () => {
    const { service, drive } = recoveryFixture();
    drive.findDriveFilesInFolder.mockRejectedValue(new Error('Drive unavailable'));
    await expect(service.transferLabShipment('recovery_shipment')).rejects.toThrow('Drive unavailable');
    expect(drive.uploadStreamToDriveFolder).not.toHaveBeenCalled();
  });

  it('does not overwrite a newer worker lease after ownership is lost', async () => {
    const { service, db, drive } = recoveryFixture();
    drive.findDriveFilesInFolder.mockImplementation(async () => {
      await db.collection('labShipments').doc('recovery_shipment').update({ 'transfer.runId': 'new-worker' });
      return [];
    });
    await expect(service.transferLabShipment('recovery_shipment')).rejects.toMatchObject({ code: 'transfer_superseded' });
    expect(drive.uploadStreamToDriveFolder).not.toHaveBeenCalled();
    expect(db.value('labShipments/recovery_shipment').transfer.runId).toBe('new-worker');
    expect(db.value('labShipments/recovery_shipment').transfer.status).toBe('running');
  });
});

function paypalFake() {
  return {
    config: {
      environment: 'sandbox',
      clientId: 'client',
      clientSecret: 'secret',
      webhookId: '',
    },
    publicConfig: () => ({
      enabled: true,
      checkoutEnabled: true,
      webhookReady: false,
      environment: 'sandbox',
      clientId: 'client',
    }),
    createOrder: vi.fn(async (input: any) => ({
      id: 'PAYPAL-ORDER-123',
      status: 'CREATED',
      links: [{ rel: 'approve', href: 'https://paypal.test/approve' }],
      input,
    })),
    captureOrder: vi.fn(),
    getOrder: vi.fn(),
    verifyWebhook: vi.fn(async () => true),
  } as any;
}

function createService(options: {
  db?: FakeFirestore;
  storage?: FakeStorage;
  paypal?: any;
  mail?: any;
  drive?: any;
  now?: () => Timestamp;
  siteUrl?: () => string;
} = {}) {
  const db = options.db || new FakeFirestore();
  const storage = options.storage || new FakeStorage();
  const paypal = options.paypal || paypalFake();
  if (!db.value('settings/studio')) {
    db.seed('settings/studio', {
      name: 'Image Studio Fotografico',
      email: 'studio@example.com',
      phone: '+39 334 0000000',
      fiscalVia: 'Via Roma 1',
      fiscalCap: '81031',
      fiscalComune: 'Aversa',
      fiscalProvincia: 'CE',
      partitaIVA: '01234567890',
      codiceFiscale: 'RSSMRA85M01F839X',
    });
  }
  return {
    db,
    storage,
    paypal,
    service: new PrintShopService({
      db,
      storage,
      paypal,
      mail: options.mail,
      drive: options.drive,
      now: options.now,
      siteUrl: options.siteUrl,
    }),
  };
}

function baseOrder(overrides: Record<string, any> = {}) {
  return {
    orderType: 'print_shop',
    ownerUid: identity.uid,
    clienteId: 'client_1',
    orderNumber: 'ST-2026-TEST0001',
    customer: { name: 'Mario Rossi', email: identity.email },
    nomeCliente: 'Mario Rossi',
    emailCliente: identity.email,
    catalogVersion: 1,
    currency: 'EUR',
    totals: { subtotalCents: 0, discountCents: 0, totalCents: 0 },
    totale: 0,
    acconto: 0,
    saldo: 0,
    transactions: [],
    stato: 'bozza',
    fulfillment: { method: 'studio_pickup', status: 'draft' },
    payment: { method: 'paypal', status: 'pending' },
    printShop: {
      items: [],
      requestedItems: [],
      assetCount: 0,
      copyCount: 0,
      assetRetentionDays: 90,
      lowResolutionAccepted: false,
      qualityWarnings: [],
    },
    createdAt: Timestamp.now(),
    updatedAt: Timestamp.now(),
    ...overrides,
  };
}

function seedProduct(db: FakeFirestore, product: any) {
  db.seed(`products/${product.id}`, { ...product, attivo: true });
}

function seedCoupon(
  db: FakeFirestore,
  id: string,
  overrides: Record<string, any> = {},
) {
  const now = Date.UTC(2026, 0, 2);
  db.seed(`printShopCoupons/${id}`, {
    code: id.toUpperCase(),
    normalizedCode: id.toUpperCase(),
    discountType: 'percentage',
    value: 10,
    startsAt: Timestamp.fromMillis(now - 86_400_000),
    endsAt: Timestamp.fromMillis(now + 7 * 86_400_000),
    maxUses: null,
    usedCount: 0,
    reservedCount: 0,
    active: true,
    showOnPromotionsPage: false,
    ...overrides,
  });
}

function seedReadyAsset(
  db: FakeFirestore,
  orderId: string,
  assetId: string,
  overrides: Record<string, any> = {},
) {
  const fingerprint = createHash('sha256').update(assetId).digest('hex');
  db.seed(`orders/${orderId}/assets/${assetId}`, {
    ownerUid: identity.uid,
    orderId,
    status: 'ready',
    originalName: `${assetId}.jpg`,
    contentType: 'image/jpeg',
    sizeBytes: 1000,
    widthPx: 6000,
    heightPx: 4000,
    sha256: `hash_${assetId}`,
    perceptualHash: fingerprint.slice(0, 16),
    perceptualColor: {
      r: Number.parseInt(fingerprint.slice(16, 18), 16),
      g: Number.parseInt(fingerprint.slice(18, 20), 16),
      b: Number.parseInt(fingerprint.slice(20, 22), 16),
    },
    storagePath: `print-orders/${identity.uid}/${orderId}/${assetId}/original.jpg`,
    ...overrides,
  });
}

function checkoutInput(db: FakeFirestore, orderId: string, overrides: Record<string, any> = {}) {
  const order = db.value(`orders/${orderId}`);
  return {
    termsAccepted: true,
    privacyAccepted: true,
    personalizedProductionAccepted: true,
    expectedQuoteFingerprint: order.quoteFingerprint,
    expectedTotalCents: order.totals.totalCents,
    ...overrides,
  };
}

async function jpeg(color: { r: number; g: number; b: number }, quality = 90): Promise<Buffer> {
  return sharp({
    create: { width: 32, height: 32, channels: 3, background: color },
  }).jpeg({ quality }).toBuffer();
}

function seedPreparedAsset(
  db: FakeFirestore,
  storage: FakeStorage,
  orderId: string,
  assetId: string,
  buffer: Buffer,
  ownerUid = identity.uid,
) {
  const storagePath = `print-orders/${ownerUid}/${orderId}/${assetId}/original.jpg`;
  db.seed(`orders/${orderId}/assets/${assetId}`, {
    ownerUid,
    orderId,
    status: 'prepared',
    originalName: `${assetId}.jpg`,
    declaredContentType: 'image/jpeg',
    declaredSizeBytes: buffer.length,
    storagePath,
    expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
  });
  storage.put(storagePath, buffer);
}

function snapshotItem(assetIds: string[]) {
  const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
  const assignments = assetIds.map(assetId => ({ assetId, copies: 1 }));
  return {
    productId: product.id,
    sku: product.sku,
    productName: product.nome,
    category: product.categoria,
    catalogVersion: product.catalogVersion,
    widthMm: product.printSpec.widthMm,
    heightMm: product.printSpec.heightMm,
    finish: 'matte' as const,
    fitMode: 'border' as const,
    pricingModel: 'tiered' as const,
    unitPriceCents: 50,
    lineSubtotalCents: assetIds.length * 50,
    lineDiscountCents: 0,
    lineTotalCents: assetIds.length * 50,
    assetCount: assetIds.length,
    copyCount: assetIds.length,
    assignments,
  };
}

describe('confirmed order studio notifications and recovery access', () => {
  function paymentFixture(failStudio = false) {
    const mail = {
      studio: vi.fn(async () => ({ name: 'Studio', email: 'fallback@example.com', phone: '' })),
      send: vi.fn(async (to: string, ..._args: any[]) => {
        if (failStudio && to === 'studio@example.com') throw new Error('studio delivery failed');
      }),
    };
    const f = createService({ mail, siteUrl: () => 'https://studio.example.test' });
    const orderId = 'notified-order';
    f.db.seed(`orders/${orderId}`, baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
      payment: { method: 'paypal', status: 'pending', paypalOrderId: 'PAYPAL-ORDER-123' },
    }));
    const capture = { id: 'CAPTURE-NOTIFIED', status: 'COMPLETED',
      amount: { currency_code: 'EUR', value: '10.00' } };
    f.paypal.captureOrder.mockResolvedValue({
      id: 'PAYPAL-ORDER-123', status: 'COMPLETED',
      purchase_units: [{ custom_id: orderId, invoice_id: 'ST-2026-TEST0001',
        payments: { captures: [capture] } }],
    });
    const event = { id: 'EVENT-NOTIFIED', event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: { ...capture, custom_id: orderId, invoice_id: 'ST-2026-TEST0001',
        supplementary_data: { related_ids: { order_id: 'PAYPAL-ORDER-123' } } } };
    return { ...f, mail, orderId, event };
  }

  it('capture and duplicate concurrent webhooks share one notification and one financial capture', async () => {
    const f = paymentFixture();
    await Promise.all([
      f.service.capturePaypalOrder(identity, f.orderId, {}),
      f.service.paypalWebhook({}, f.event),
      f.service.paypalWebhook({}, { ...f.event, id: 'EVENT-OTHER' }),
    ]);
    await f.service.paypalWebhook({}, f.event);
    await f.service.orderMail.run();
    expect(f.mail.send.mock.calls.filter(call => call[0] === 'studio@example.com')).toHaveLength(1);
    expect(f.mail.send.mock.calls.filter(call => call[0] === identity.email)).toHaveLength(1);
    expect(f.db.countCollection('printShopPaymentCaptures')).toBe(1);
    expect(f.db.countCollection('adminNotifications')).toBe(1);
    expect(f.db.value('adminNotifications/print-shop-order-notified-order')).toMatchObject({
      type: 'print_shop_order',
      orderId: f.orderId,
      isRead: false,
      deepLink: '/admin/dashboard?printOrderId=notified-order',
    });
  });

  it('studio delivery failure does not cancel payment or suppress the client confirmation', async () => {
    const f = paymentFixture(true);
    await expect(f.service.capturePaypalOrder(identity, f.orderId, {}))
      .resolves.toMatchObject({ status: 'paid' });
    expect(f.db.value(`orders/${f.orderId}`).printAdminMail.status).toBe('failed');
    expect(f.db.value(`orders/${f.orderId}`).notifications.paymentConfirmed.status).toBe('sent');
    expect(f.db.countCollection('cashMovements')).toBe(1);
  });

  it('customer delivery failure does not suppress the studio notification', async () => {
    const f = paymentFixture();
    f.mail.send.mockImplementation(async (to: string) => {
      if (to === identity.email) throw new Error('customer failed');
    });
    await f.service.capturePaypalOrder(identity, f.orderId, {});
    expect(f.db.value(`orders/${f.orderId}`).printAdminMail.status).toBe('sent');
    expect(f.db.value(`orders/${f.orderId}`).notifications.paymentConfirmed.status).toBe('failed');
  });

  it('new recovery retention stays anchored when contacts and quote change and does not affect historical drafts', async () => {
    let clock = Date.UTC(2026, 0, 1);
    const f = createService({ now: () => Timestamp.fromMillis(clock) });
    const draft = await f.service.createDraft(identity, {});
    const before = f.db.value(`orders/${draft.id}`);
    const expiry = before.retention.deleteAfter.toMillis();
    expect(expiry - clock).toBeGreaterThanOrEqual(8 * 86_400_000);
    clock += 2 * 86_400_000;
    await f.service.updateDraft(identity, draft.id, { customer: { name: 'New name', phone: '3271234567' } });
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(f.db, product); seedReadyAsset(f.db, draft.id, 'ready');
    await f.service.quote(identity, draft.id, { items: [{ sku: product.sku, finish: 'matte',
      fitMode: 'border', assignments: [{ assetId: 'ready', copies: 1 }] }] });
    const after = f.db.value(`orders/${draft.id}`);
    expect(after.retention.deleteAfter.toMillis()).toBe(expiry);
    expect(after.printRecoveryDueAt.toMillis()).toBe(before.printRecoveryDueAt.toMillis());
    expect(after.printRecovery.sentCount).toBe(0);
    expect(after.printAdminMail).toBeUndefined();
    f.db.seed('orders/historical', baseOrder());
    await f.service.updateDraft(identity, 'historical', { customer: { name: 'Legacy' } });
    expect(f.db.value('orders/historical').printRecovery).toBeUndefined();
    expect(f.db.value('orders/historical').retention.deleteAfter.toMillis() - clock).toBe(7 * 86_400_000);
  });

  it('resumes only saved content for the owner, refuses other accounts and rejects expired or missing originals', async () => {
    let clock = Date.UTC(2026, 0, 1);
    const f = createService({ now: () => Timestamp.fromMillis(clock) });
    const draft = await f.service.createDraft(identity, { customer: { phone: '3271234567' } });
    seedReadyAsset(f.db, draft.id, 'ready');
    const path = f.db.value(`orders/${draft.id}/assets/ready`).storagePath;
    f.storage.put(path, Buffer.from('fake'));
    const resumed = await f.service.resumeOwnerOrder(identity, draft.id);
    expect(resumed).toMatchObject({ id: draft.id, customer: { phone: '3271234567' },
      assets: [{ id: 'ready', status: 'ready' }] });
    await expect(f.service.resumeOwnerOrder({ uid: 'other', email: 'other@example.test' }, draft.id))
      .rejects.toMatchObject({ status: 404 });
    await expect(f.service.stopOwnerReminders({ uid: 'other', email: 'other@example.test' }, draft.id))
      .rejects.toMatchObject({ status: 404 });
    f.storage.files.delete(path);
    await expect(f.service.resumeOwnerOrder(identity, draft.id)).rejects.toMatchObject({ status: 410 });
    f.storage.put(path, Buffer.from('fake'));
    clock += 8 * 86_400_000;
    await expect(f.service.resumeOwnerOrder(identity, draft.id)).rejects.toMatchObject({ status: 410 });
  });
});

describe('PrintShopService durable idempotency', () => {
  it('creates one draft under concurrent retries and rejects payload reuse', async () => {
    const { db, service } = createService();
    const key = '2b53678d-9cc7-4a70-a1a1-draft';
    const input = { customer: { name: 'Mario Rossi', phone: '+39123456' } };

    const [first, second] = await Promise.all([
      service.createDraft(identity, input, key),
      service.createDraft(identity, input, key),
    ]);

    expect(first.id).toBe(second.id);
    expect(db.countCollection('orders')).toBe(1);
    expect([first.idempotentReplay, second.idempotentReplay]).toContain(true);

    await expect(
      service.createDraft(identity, { customer: { name: 'Payload diverso' } }, key),
    ).rejects.toMatchObject({
      status: 409,
      code: 'idempotency_payload_mismatch',
    });
    expect(db.countCollection('orders')).toBe(1);
  });

  it('replays the same prepared upload resource under concurrency', async () => {
    const { db, storage, service } = createService();
    db.seed('orders/order_upload', baseOrder());
    const candidate = {
      fileName: 'ritratto.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 1234,
    };
    const key = '34392b16-8953-4f1d-upload';
    const [first, second] = await Promise.all([
      service.prepareUpload(identity, 'order_upload', candidate, key, 'https://imagestudiofotografico.com'),
      service.prepareUpload(identity, 'order_upload', candidate, key, 'https://imagestudiofotografico.com'),
    ]);
    expect(first.assetId).toBe(second.assetId);
    expect(db.countCollection('orders/order_upload/assets')).toBe(1);
    expect([first.idempotentReplay, second.idempotentReplay]).toContain(true);
    expect(first.uploadUrl).toMatch(/^https:\/\/storage\.test\/upload\//);
    expect(storage.resumableUploads).toHaveLength(2);
    expect(storage.resumableUploads[0]).toMatchObject({
      path: first.storagePath,
      options: {
        origin: 'https://imagestudiofotografico.com',
        preconditionOpts: { ifGenerationMatch: 0 },
        metadata: {
          contentType: 'image/jpeg',
          cacheControl: 'private,max-age=0,no-store',
          metadata: {
            ownerUid: identity.uid,
            orderId: 'order_upload',
            assetId: first.assetId,
            originalFileName: candidate.fileName,
          },
        },
      },
    });
  });
});

describe('Polaroid production composition', () => {
  it('carries a one-euro Polaroid crop through checkout into the admin order and preview', async () => {
    const paypal = paypalFake();
    const { db, storage, service } = createService({ paypal });
    const product = PRINT_SHOP_CATALOG.find(item => item.sku === POLAROID_SKU)!;
    seedProduct(db, product);
    const draft = await service.createDraft(identity, {});
    const assetId = 'asset_polaroid_checkout';
    const storagePath = `print-orders/${identity.uid}/${draft.id}/${assetId}/original.jpg`;
    storage.put(storagePath, await jpeg({ r: 210, g: 80, b: 40 }));
    seedReadyAsset(db, draft.id, assetId, { storagePath });
    const composition = { version: 1 as const, x: 0.73, y: 0.38, zoom: 1.3 };
    const items = [{
      sku: POLAROID_SKU,
      finish: product.printSpec.finishes[0],
      fitMode: 'cover' as const,
      assignments: [{ assetId, copies: 1, composition }],
    }];

    const quote = await service.quote(identity, draft.id, { items });
    expect(quote.totals.totalCents).toBe(100);
    expect(quote.items[0]).toMatchObject({
      sku: POLAROID_SKU,
      unitPriceCents: 100,
      lineTotalCents: 100,
      assignments: [{ assetId, copies: 1, composition }],
    });

    const paypalOrder = await service.createPaypalOrder(
      identity,
      draft.id,
      checkoutInput(db, draft.id),
    );
    expect(paypalOrder).toMatchObject({ paypalOrderId: 'PAYPAL-ORDER-123' });
    paypal.captureOrder.mockImplementation(async (paypalOrderId: string) => {
      const order = db.value(`orders/${draft.id}`);
      return {
        id: paypalOrderId,
        status: 'COMPLETED',
        purchase_units: [{
          custom_id: draft.id,
          invoice_id: order.payment.invoiceId,
          payments: {
            captures: [{
              id: 'CAPTURE-POLAROID-123',
              status: 'COMPLETED',
              amount: { currency_code: 'EUR', value: '1.00' },
            }],
          },
        }],
      };
    });
    await expect(service.capturePaypalOrder(identity, draft.id, {}))
      .resolves.toMatchObject({ success: true, status: 'paid' });

    const adminList = await service.adminOrders();
    expect(adminList.find(order => order.id === draft.id)).toMatchObject({
      payment: { status: 'paid' },
      totals: { totalCents: 100 },
      printShop: { copyCount: 1 },
    });
    const adminOrder = await service.adminOrder(draft.id);
    expect(adminOrder.printShop.items[0].assignments[0]).toMatchObject({
      assetId,
      copies: 1,
      composition,
    });
    expect(adminOrder.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: assetId, status: 'ready' }),
    ]));
    const preview = await service.adminAssetPreview(draft.id, assetId);
    expect(preview.contentType).toBe('image/jpeg');
    expect((await sharp(preview.body).metadata()).format).toBe('jpeg');
  });

  it('renders a 1200x1800 sheet with the expected white frame and crop', async () => {
    const { db, storage, service } = createService();
    const orderId = 'order_polaroid_render';
    const path = `print-orders/${identity.uid}/${orderId}/asset_polaroid/original.jpg`;
    const source = await sharp({
      create: {
        width: 200,
        height: 200,
        channels: 3,
        background: { r: 255, g: 0, b: 0 },
      },
    }).composite([{
      input: await sharp({
        create: { width: 100, height: 200, channels: 3, background: { r: 0, g: 0, b: 255 } },
      }).png().toBuffer(),
      left: 100,
      top: 0,
    }]).jpeg().toBuffer();
    storage.put(path, source);
    db.seed(`orders/${orderId}`, baseOrder({
      orderNumber: 'ST-POLAROID-RENDER',
      printShop: {
        ...baseOrder().printShop,
        items: [{
          ...snapshotItem(['asset_polaroid']),
          sku: 'PRINT-POLAROID-100X150',
          widthMm: 100,
          heightMm: 150,
          fitMode: 'cover',
          assignments: [{
            assetId: 'asset_polaroid',
            copies: 1,
            composition: { version: 1, x: 0.75, y: 0.5, zoom: 1 },
          }],
        }],
      },
    }));
    db.seed(`orders/${orderId}/assets/asset_polaroid`, {
      ownerUid: identity.uid,
      orderId,
      status: 'ready',
      originalName: 'portrait.jpg',
      storagePath: path,
      widthPx: 200,
      heightPx: 200,
    });

    const archive = await service.archiveData(orderId);
    const composed = archive.files.find(file => file.kind === 'composed')!;
    const metadata = await sharp(composed.body!).metadata();
    expect(metadata.width).toBe(1200);
    expect(metadata.height).toBe(1800);
    const pixels = await sharp(composed.body!).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => {
      const offset = (y * pixels.info.width + x) * pixels.info.channels;
      return [...pixels.data.subarray(offset, offset + 3)];
    };
    expect(at(10, 10)).toEqual([255, 255, 255]);
    // x=.75 selects the blue half of this deliberately split source.
    expect(at(600, 700)[2]).toBeGreaterThan(at(600, 700)[0]);
  });

  it('distinguishes composed and standard archive files and manifest rows', async () => {
    const { db, storage, service } = createService();
    const orderId = 'order_polaroid_archive';
    const path = (id: string) => `print-orders/${identity.uid}/${orderId}/${id}/original.jpg`;
    const source = await jpeg({ r: 30, g: 120, b: 200 });
    for (const id of ['asset_composed', 'asset_standard']) storage.put(path(id), source);
    db.seed(`orders/${orderId}`, baseOrder({
      printShop: {
        ...baseOrder().printShop,
        items: [
          {
            ...snapshotItem(['asset_composed']),
            sku: 'PRINT-POLAROID-100X150',
            widthMm: 100, heightMm: 150, fitMode: 'cover',
            assignments: [{ assetId: 'asset_composed', copies: 1, composition: { version: 1, x: .5, y: .5, zoom: 1 } }],
          },
          snapshotItem(['asset_standard']),
        ],
      },
    }));
    for (const id of ['asset_composed', 'asset_standard']) {
      db.seed(`orders/${orderId}/assets/${id}`, {
        ownerUid: identity.uid, orderId, status: 'ready', originalName: `${id}.jpg`,
        storagePath: path(id), widthPx: 32, heightPx: 32,
      });
    }
    const archive = await service.archiveData(orderId);
    expect(archive.files.map(file => file.kind)).toEqual(['composed', 'original']);
    const manifest = await service.manifest(orderId);
    expect(manifest.rows.map(row => row.fileKind)).toEqual(['composed', undefined]);
    expect(await service.manifestCsv(orderId)).toContain('composito Polaroid');
    expect(await service.manifestHtml(orderId)).toContain('Composito Polaroid');
  });

  it('rejects a missing composition and changes the quote fingerprint when framing changes', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(item => item.sku === 'PRINT-POLAROID-100X150')!;
    seedProduct(db, product);
    const orderId = 'order_polaroid_quote';
    db.seed(`orders/${orderId}`, baseOrder({ printShop: { ...baseOrder().printShop } }));
    seedReadyAsset(db, orderId, 'asset_quote');
    const input = (composition?: any) => ({
      items: [{
        sku: product.sku,
        finish: 'matte' as const,
        fitMode: 'cover' as const,
        assignments: [{ assetId: 'asset_quote', copies: 1, ...(composition ? { composition } : {}) }],
      }],
    });
    await expect(service.quote(identity, orderId, input())).rejects.toMatchObject({
      code: 'invalid_quote',
    });
    const first = await service.quote(identity, orderId, input({ version: 1, x: .25, y: .5, zoom: 1 }));
    const second = await service.quote(identity, orderId, input({ version: 1, x: .75, y: .5, zoom: 1 }));
    expect(first.quoteFingerprint).toBeTruthy();
    expect(second.quoteFingerprint).not.toBe(first.quoteFingerprint);
  });

  it('returns a bounded private preview instead of the original upload', async () => {
    const { db, storage, service } = createService();
    const orderId = 'order_polaroid_preview';
    const path = `print-orders/${identity.uid}/${orderId}/asset_preview/original.jpg`;
    const source = await sharp({
      create: { width: 2400, height: 1600, channels: 3, background: { r: 220, g: 30, b: 40 } },
    }).jpeg().toBuffer();
    storage.put(path, source);
    db.seed(`orders/${orderId}`, baseOrder());
    db.seed(`orders/${orderId}/assets/asset_preview`, {
      ownerUid: identity.uid, orderId, status: 'ready', storagePath: path,
    });
    const preview = await service.ownerAssetPreview(identity, orderId, 'asset_preview');
    const metadata = await sharp(preview.body).metadata();
    expect(metadata.width).toBe(800);
    expect(metadata.height).toBeLessThanOrEqual(800);
    expect(preview.body.length).toBeLessThan(source.length);
  });
});

describe('print shop coupon quotes and payment reservations', () => {
  const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
  const secondProduct = PRINT_SHOP_CATALOG.find(item =>
    item.sku !== product.sku && item.printSpec.pricing.model === 'tiered',
  )!;
  const quoteInput = (
    assetId: string,
    couponCode: string,
    method: 'studio_pickup' | 'shipping' = 'studio_pickup',
  ) => ({
    items: [{
      sku: product.sku,
      finish: product.printSpec.finishes[0],
      fitMode: product.printSpec.fitModes[0],
      assignments: [{ assetId, copies: 1 }],
    }],
    fulfillment: { method },
    couponCode,
  });

  it('replaces an active coupon instead of stacking it and caps fixed discounts at the subtotal', async () => {
    let clock = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(clock) });
    const orderId = 'coupon-quote-order';
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedProduct(f.db, product);
    seedReadyAsset(f.db, orderId, 'coupon-asset');
    f.db.seed('settings/printShop', {
      shipping: { enabled: true, priceCents: 500, estimatedMinDays: 2, estimatedMaxDays: 5 },
    });
    seedCoupon(f.db, 'HALF', { value: 50 });

    const percentQuote = await f.service.quote(identity, orderId, quoteInput('coupon-asset', 'half', 'shipping'));
    expect(percentQuote.totals).toEqual({
      subtotalCents: 70,
      discountCents: 35,
      shippingCents: 500,
      totalCents: 535,
    });
    expect(percentQuote.coupon).toMatchObject({ code: 'HALF', discountType: 'percentage', discountCents: 35 });

    seedCoupon(f.db, 'NEXT20', { value: 20 });
    const replacementQuote = await f.service.quote(
      identity,
      orderId,
      quoteInput('coupon-asset', 'NEXT20', 'shipping'),
    );
    expect(replacementQuote.coupon).toMatchObject({ code: 'NEXT20', discountCents: 14 });
    expect(replacementQuote.totals).toEqual({
      subtotalCents: 70,
      discountCents: 14,
      shippingCents: 500,
      totalCents: 556,
    });
    const persistedReplacement = f.db.value(`orders/${orderId}`);
    expect(persistedReplacement.printShop.requestedCouponCode).toBe('NEXT20');
    expect(persistedReplacement.printShop.coupon.code).toBe('NEXT20');
    expect(persistedReplacement.totals).toEqual(replacementQuote.totals);

    seedCoupon(f.db, 'BIGFIXED', { discountType: 'fixed', value: 20_000 });
    const fixedQuote = await f.service.quote(identity, orderId, quoteInput('coupon-asset', 'BIGFIXED', 'shipping'));
    expect(fixedQuote.totals).toEqual({
      subtotalCents: 70,
      discountCents: 70,
      shippingCents: 500,
      totalCents: 500,
    });

    f.db.seed('settings/printShop', {
      shipping: { enabled: true, priceCents: 0, estimatedMinDays: 2, estimatedMaxDays: 5 },
    });
    const zeroQuote = await f.service.quote(identity, orderId, {
      ...quoteInput('coupon-asset', 'BIGFIXED'),
      fulfillment: { method: 'studio_pickup' },
    });
    expect(zeroQuote.totals.totalCents).toBe(0);
    expect(zeroQuote.totals.discountCents).toBe(zeroQuote.totals.subtotalCents);
  });

  it('keeps the coupon discount stable when delivery changes and recalculates shipping', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-delivery-change-order';
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedProduct(f.db, product);
    seedReadyAsset(f.db, orderId, 'coupon-delivery-change-asset');
    f.db.seed('settings/printShop', {
      shipping: { enabled: true, priceCents: 500, estimatedMinDays: 2, estimatedMaxDays: 5 },
    });
    seedCoupon(f.db, 'DELIVERYHALF', { value: 50 });

    const shippingQuote = await f.service.quote(
      identity,
      orderId,
      quoteInput('coupon-delivery-change-asset', 'DELIVERYHALF', 'shipping'),
    );
    const pickupQuote = await f.service.quote(
      identity,
      orderId,
      quoteInput('coupon-delivery-change-asset', 'DELIVERYHALF', 'studio_pickup'),
    );

    expect(pickupQuote.coupon?.discountCents).toBe(shippingQuote.coupon?.discountCents);
    expect(pickupQuote.totals.discountCents).toBe(shippingQuote.totals.discountCents);
    expect(shippingQuote.totals.shippingCents).toBe(500);
    expect(pickupQuote.totals.shippingCents).toBe(0);
    expect(shippingQuote.totals.totalCents - pickupQuote.totals.totalCents).toBe(500);
    expect(shippingQuote.quoteFingerprint).not.toBe(pickupQuote.quoteFingerprint);
  });

  it('resumes a pending PayPal order with its saved coupon and totals after current terms and prices change', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const draft = await f.service.createDraft(identity, {});
    const assetId = 'coupon-resume-asset';
    seedProduct(f.db, product);
    seedReadyAsset(f.db, draft.id, assetId);
    const storagePath = f.db.value(`orders/${draft.id}/assets/${assetId}`).storagePath;
    f.storage.put(storagePath, Buffer.from('saved image'));
    seedCoupon(f.db, 'RESUME25', { value: 10 });

    const quote = await f.service.quote(identity, draft.id, quoteInput(assetId, 'RESUME25'));
    await f.service.createPaypalOrder(identity, draft.id, {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: quote.quoteFingerprint!,
      expectedTotalCents: quote.totals.totalCents,
    });
    expect(f.db.value(`orders/${draft.id}`)).toMatchObject({
      fulfillment: { status: 'awaiting_payment' },
      payment: { status: 'pending' },
    });

    // Simula un cambiamento delle condizioni correnti: la ripresa deve restituire
    // lo snapshot già salvato, non ricalcolare il riepilogo col coupon/listino attuali.
    seedCoupon(f.db, 'RESUME25', { active: false, value: 90 });
    seedProduct(f.db, {
      ...product,
      catalogVersion: product.catalogVersion + 1,
      printSpec: {
        ...product.printSpec,
        pricing: {
          ...product.printSpec.pricing,
          tiers: [{ minQuantity: 1, unitPriceCents: 7000 }],
        },
      },
    });

    const resumed = await f.service.resumeOwnerOrder(identity, draft.id);
    expect(resumed).toMatchObject({
      id: draft.id,
      catalogVersion: quote.catalogVersion,
      quoteFingerprint: quote.quoteFingerprint,
      fulfillment: { status: 'awaiting_payment' },
      payment: { status: 'pending' },
      totals: quote.totals,
      printShop: {
        coupon: {
          code: 'RESUME25',
          value: 10,
          discountCents: quote.coupon?.discountCents,
        },
        items: quote.items,
      },
    });
    expect(resumed.totals).toEqual(quote.totals);
    expect(resumed.printShop.coupon.code).toBe(quote.coupon?.code);
    expect(resumed.printShop.coupon.discountCents).toBe(quote.totals.discountCents);
  });

  it('applies a format-specific coupon only to selected SKUs', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-selected-format-order';
    const assetId = 'coupon-selected-format-asset';
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedProduct(f.db, product);
    seedProduct(f.db, secondProduct);
    seedReadyAsset(f.db, orderId, assetId);
    seedCoupon(f.db, 'FORMAT50', {
      value: 50,
      scope: 'selected',
      eligibleSkus: [product.sku],
    });
    const input = {
      items: [product, secondProduct].map(item => ({
        sku: item.sku,
        finish: item.printSpec.finishes[0],
        fitMode: item.printSpec.fitModes[0],
        assignments: [{ assetId, copies: 1 }],
      })),
      couponCode: 'FORMAT50',
    };

    const quote = await f.service.quote(identity, orderId, input);
    const selectedLine = quote.items.find(item => item.sku === product.sku)!;
    const otherLine = quote.items.find(item => item.sku === secondProduct.sku)!;
    expect(quote.coupon).toMatchObject({
      scope: 'selected',
      eligibleSkus: [product.sku],
      discountCents: Math.round(selectedLine.lineTotalCents / 2),
    });
    expect(quote.totals.discountCents).toBe(Math.round(selectedLine.lineTotalCents / 2));
    expect(otherLine.lineTotalCents).toBeGreaterThan(0);
    expect(quote.totals.totalCents).toBe(
      quote.totals.subtotalCents - Math.round(selectedLine.lineTotalCents / 2),
    );

    const otherOrderId = 'coupon-unselected-format-order';
    f.db.seed(`orders/${otherOrderId}`, baseOrder());
    seedReadyAsset(f.db, otherOrderId, 'coupon-unselected-format-asset');
    await expect(f.service.quote(identity, otherOrderId, {
      items: [{
        sku: secondProduct.sku,
        finish: secondProduct.printSpec.finishes[0],
        fitMode: secondProduct.printSpec.fitModes[0],
        assignments: [{ assetId: 'coupon-unselected-format-asset', copies: 1 }],
      }],
      couponCode: 'FORMAT50',
    })).rejects.toMatchObject({ code: 'coupon_not_applicable' });
  });

  it('requires the minimum number of copies among coupon-eligible formats', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-minimum-copies-order';
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedProduct(f.db, product);
    seedProduct(f.db, secondProduct);
    seedReadyAsset(f.db, orderId, 'coupon-minimum-copies-asset');
    seedCoupon(f.db, 'MINCOPIES', {
      scope: 'selected',
      eligibleSkus: [product.sku],
      minPrintQuantity: 3,
    });
    const input = {
      items: [
        {
          sku: product.sku,
          finish: product.printSpec.finishes[0],
          fitMode: product.printSpec.fitModes[0],
          assignments: [{ assetId: 'coupon-minimum-copies-asset', copies: 2 }],
        },
        {
          sku: secondProduct.sku,
          finish: secondProduct.printSpec.finishes[0],
          fitMode: secondProduct.printSpec.fitModes[0],
          assignments: [{ assetId: 'coupon-minimum-copies-asset', copies: 5 }],
        },
      ],
      couponCode: 'MINCOPIES',
    };

    await expect(f.service.quote(identity, orderId, input))
      .rejects.toMatchObject({
        code: 'coupon_min_quantity_not_met',
        message: 'Per applicare questo coupon servono almeno 3 copie nei formati selezionati. Nel carrello ne hai 2.',
      });

    input.items[0].assignments[0].copies = 3;
    const quote = await f.service.quote(identity, orderId, input);
    const eligibleSubtotalCents = quote.items
      .filter(item => item.sku === product.sku)
      .reduce((total, item) => total + item.lineTotalCents, 0);
    expect(quote.coupon).toMatchObject({
      minPrintQuantity: 3,
      scope: 'selected',
      eligibleSkus: [product.sku],
    });
    expect(quote.coupon?.discountCents).toBe(Math.round(eligibleSubtotalCents / 10));
    expect(quote.totals.discountCents).toBe(quote.coupon?.discountCents);
    expect(quote.totals.totalCents).toBe(quote.totals.subtotalCents - quote.totals.discountCents);
  });

  it('applies a fixed package price only to exactly the configured total print quantity', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-exact-package-order';
    const assetId = 'coupon-exact-package-asset';
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedProduct(f.db, product);
    seedReadyAsset(f.db, orderId, assetId);
    seedCoupon(f.db, 'PACK100', {
      discountType: 'fixed_total',
      value: 5,
      minPrintQuantity: 3,
    });
    const makeInput = (copies: number) => ({
      items: [{
        sku: product.sku,
        finish: product.printSpec.finishes[0],
        fitMode: product.printSpec.fitModes[0],
        assignments: [{ assetId, copies }],
      }],
      couponCode: 'PACK100',
    });

    await expect(f.service.quote(identity, orderId, makeInput(2)))
      .rejects.toMatchObject({ code: 'coupon_exact_quantity_not_met' });
    await expect(f.service.quote(identity, orderId, makeInput(4)))
      .rejects.toMatchObject({ code: 'coupon_exact_quantity_not_met' });

    const quote = await f.service.quote(identity, orderId, makeInput(3));
    expect(quote.coupon).toMatchObject({
      code: 'PACK100',
      discountType: 'fixed_total',
      value: 5,
      minPrintQuantity: 3,
    });
    expect(quote.totals.discountCents).toBe(quote.totals.subtotalCents - 5);
    expect(quote.totals.totalCents - (quote.totals.shippingCents ?? 0)).toBe(5);
  });

  it('reports unknown, disabled, expired, scheduled, and exhausted coupon codes', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-invalid-order';
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedProduct(f.db, product);
    seedReadyAsset(f.db, orderId, 'coupon-invalid-asset');
    const input = (code: string) => quoteInput('coupon-invalid-asset', code);

    await expect(f.service.quote(identity, orderId, input('MISSING')))
      .rejects.toMatchObject({ code: 'coupon_invalid' });
    seedCoupon(f.db, 'OFF', { active: false });
    await expect(f.service.quote(identity, orderId, input('OFF')))
      .rejects.toMatchObject({ code: 'coupon_inactive' });
    seedCoupon(f.db, 'OLD', { endsAt: Timestamp.fromMillis(now - 1) });
    await expect(f.service.quote(identity, orderId, input('OLD')))
      .rejects.toMatchObject({ code: 'coupon_expired' });
    seedCoupon(f.db, 'LATER', { startsAt: Timestamp.fromMillis(now + 60_000) });
    await expect(f.service.quote(identity, orderId, input('LATER')))
      .rejects.toMatchObject({ code: 'coupon_not_started' });
    seedCoupon(f.db, 'USED', { maxUses: 1, usedCount: 1 });
    await expect(f.service.quote(identity, orderId, input('USED')))
      .rejects.toMatchObject({ code: 'coupon_exhausted' });
  });

  it('preserves the applied coupon and total when a replacement coupon is invalid', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-invalid-does-not-change-total';
    const assetId = 'coupon-invalid-does-not-change-asset';
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedProduct(f.db, product);
    seedReadyAsset(f.db, orderId, assetId);
    seedCoupon(f.db, 'SAVE10');

    await f.service.quote(identity, orderId, quoteInput(assetId, 'SAVE10'));
    const before = f.db.value(`orders/${orderId}`);
    const savedTotals = { ...before.totals };
    const savedCoupon = { ...before.printShop.coupon };
    const savedFingerprint = before.quoteFingerprint;

    await expect(f.service.quote(identity, orderId, quoteInput(assetId, 'NOTVALID')))
      .rejects.toMatchObject({ code: 'coupon_invalid' });

    const after = f.db.value(`orders/${orderId}`);
    expect(after.totals).toEqual(savedTotals);
    expect(after.printShop.coupon).toEqual(savedCoupon);
    expect(after.printShop.requestedCouponCode).toBe('SAVE10');
    expect(after.quoteFingerprint).toBe(savedFingerprint);
  });

  it('reserves the last use atomically for only one concurrent checkout', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    seedCoupon(f.db, 'LASTONE', { maxUses: 1, value: 10 });
    seedProduct(f.db, product);
    const orders = ['coupon-race-one', 'coupon-race-two'];
    const quotes: PrintShopQuote[] = [];
    for (const [index, orderId] of orders.entries()) {
      f.db.seed(`orders/${orderId}`, baseOrder({ orderNumber: `ST-RACE-${index}` }));
      seedReadyAsset(f.db, orderId, `coupon-race-asset-${index}`);
      quotes.push(await f.service.quote(
        identity,
        orderId,
        quoteInput(`coupon-race-asset-${index}`, 'LASTONE'),
      ));
    }
    const results = await Promise.allSettled(orders.map((orderId, index) =>
      f.service.createPaypalOrder(identity, orderId, {
        termsAccepted: true,
        privacyAccepted: true,
        personalizedProductionAccepted: true,
        expectedQuoteFingerprint: quotes[index].quoteFingerprint!,
        expectedTotalCents: quotes[index].totals.totalCents,
      }),
    ));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(f.db.countCollection('printShopCouponRedemptions')).toBe(1);
    expect(f.db.value('printShopCoupons/LASTONE')).toMatchObject({ reservedCount: 1, usedCount: 0 });
    expect(f.paypal.createOrder).toHaveBeenCalledTimes(1);
  });

  it('moves an existing coupon reservation when the order quote changes', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-reservation-updated-quote';
    seedCoupon(f.db, 'QUOTECHANGE', { maxUses: 1, value: 10 });
    seedProduct(f.db, product);
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedReadyAsset(f.db, orderId, 'coupon-quote-change-asset');
    const firstQuote = await f.service.quote(
      identity,
      orderId,
      quoteInput('coupon-quote-change-asset', 'QUOTECHANGE'),
    );
    await f.service.createPaypalOrder(identity, orderId, {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: firstQuote.quoteFingerprint!,
      expectedTotalCents: firstQuote.totals.totalCents,
    });

    const revisedInput = quoteInput('coupon-quote-change-asset', 'QUOTECHANGE');
    revisedInput.items[0].assignments[0].copies = 2;
    const revisedQuote = await f.service.quote(identity, orderId, revisedInput, {
      allowPendingPaypal: true,
    });
    expect(f.db.value(`orders/${orderId}`).fulfillment.status).toBe('draft');
    expect(f.db.value(`orders/${orderId}`).payment.paypalOrderId).toBeUndefined();
    await f.service.createPaypalOrder(identity, orderId, {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: revisedQuote.quoteFingerprint!,
      expectedTotalCents: revisedQuote.totals.totalCents,
    });

    expect(f.db.value(`printShopCouponRedemptions/${orderId}`)).toMatchObject({
      state: 'reserved',
      quoteFingerprint: revisedQuote.quoteFingerprint,
    });
    expect(f.db.value('printShopCoupons/QUOTECHANGE')).toMatchObject({
      usedCount: 0,
      reservedCount: 1,
    });
  });

  it('prevents editing coupon terms while a checkout holds a reservation', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-locked-admin-edit';
    const input = {
      code: 'LOCKED',
      discountType: 'percentage' as const,
      value: 15,
      scope: 'all' as const,
      eligibleSkus: [],
      startsAt: '2026-01-01T00:00:00.000Z',
      endsAt: '2026-02-01T00:00:00.000Z',
      maxUses: 5,
      active: true,
      showOnPromotionsPage: false,
    };
    const coupon = await f.service.saveAdminPrintShopCoupon(input, 'admin@example.com') as any;
    seedProduct(f.db, product);
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedReadyAsset(f.db, orderId, 'coupon-locked-asset');
    const quote = await f.service.quote(identity, orderId, quoteInput('coupon-locked-asset', 'LOCKED'));
    await f.service.createPaypalOrder(identity, orderId, {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: quote.quoteFingerprint!,
      expectedTotalCents: quote.totals.totalCents,
    });

    await expect(f.service.saveAdminPrintShopCoupon(
      { ...input, active: false },
      'admin@example.com',
      coupon.id,
    )).rejects.toMatchObject({ code: 'coupon_has_active_checkouts' });
    expect(f.db.value(`printShopCoupons/${coupon.id}`)).toMatchObject({ active: true });
  });

  it('does not subtract an expired reservation from another checkout’s active usage', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-expired-reservation';
    seedCoupon(f.db, 'LASTUSE', { maxUses: 1, value: 10 });
    seedProduct(f.db, product);
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedReadyAsset(f.db, orderId, 'coupon-expired-asset');
    const quote = await f.service.quote(identity, orderId, quoteInput('coupon-expired-asset', 'LASTUSE'));
    f.db.seed(`printShopCouponRedemptions/${orderId}`, {
      couponId: 'LASTUSE',
      state: 'reserved',
      quoteFingerprint: quote.quoteFingerprint,
      expiresAt: Timestamp.fromMillis(now - 1),
    });
    f.db.seed('printShopCouponRedemptions/competing-checkout', {
      couponId: 'LASTUSE',
      state: 'reserved',
      expiresAt: Timestamp.fromMillis(now + 60_000),
    });

    // Exercise the atomic capacity check after another checkout takes the last
    // use between this order's quote and its reservation attempt.
    await expect((f.service as any).reserveCouponForPayment(
      identity, orderId, quote.quoteFingerprint, Timestamp.fromMillis(now),
    )).rejects.toMatchObject({ code: 'coupon_exhausted' });
    expect(f.db.value('printShopCouponRedemptions/competing-checkout')).toMatchObject({
      state: 'reserved',
    });
  });

  it('releases a reserved coupon when an unpaid checkout is cancelled so another order can use it', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    seedCoupon(f.db, 'RETRY', { maxUses: 1, value: 10 });
    seedProduct(f.db, product);
    const firstOrder = 'coupon-cancelled-checkout';
    f.db.seed(`orders/${firstOrder}`, baseOrder());
    seedReadyAsset(f.db, firstOrder, 'coupon-cancelled-asset');
    await f.service.quote(identity, firstOrder, quoteInput('coupon-cancelled-asset', 'RETRY'));
    await f.service.createPaypalOrder(identity, firstOrder, checkoutInput(f.db, firstOrder));
    await f.service.cancelOwnerDraft(identity, firstOrder);
    expect(f.db.value(`printShopCouponRedemptions/${firstOrder}`)).toMatchObject({ state: 'released' });
    expect(f.db.value('printShopCoupons/RETRY')).toMatchObject({ usedCount: 0, reservedCount: 0 });

    const retryOrder = 'coupon-retry-checkout';
    f.db.seed(`orders/${retryOrder}`, baseOrder({ orderNumber: 'ST-COUPON-RETRY' }));
    seedReadyAsset(f.db, retryOrder, 'coupon-retry-asset');
    await f.service.quote(identity, retryOrder, quoteInput('coupon-retry-asset', 'RETRY'));
    await expect(f.service.createPaypalOrder(identity, retryOrder, checkoutInput(f.db, retryOrder)))
      .resolves.toMatchObject({ paypalOrderId: 'PAYPAL-ORDER-123' });
    expect(f.db.value('printShopCoupons/RETRY')).toMatchObject({ usedCount: 0, reservedCount: 1 });
  });

  it('records a redemption against its paid order', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-paid-order';
    seedCoupon(f.db, 'PAYONCE', { maxUses: 1, value: 10 });
    seedProduct(f.db, product);
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedReadyAsset(f.db, orderId, 'coupon-paid-asset');
    const quote = await f.service.quote(
      identity,
      orderId,
      quoteInput('coupon-paid-asset', 'PAYONCE'),
    );
    await f.service.createPaypalOrder(identity, orderId, {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: quote.quoteFingerprint!,
      expectedTotalCents: quote.totals.totalCents,
    });
    const payable = f.db.value(`orders/${orderId}`);
    f.paypal.captureOrder.mockImplementation(async (paypalOrderId: string) => ({
      id: paypalOrderId,
      status: 'COMPLETED',
      purchase_units: [{
        custom_id: orderId,
        invoice_id: payable.payment.invoiceId,
        payments: {
          captures: [{
            id: 'CAPTURE-COUPON-PAID',
            status: 'COMPLETED',
            amount: {
              currency_code: 'EUR',
              value: (payable.totals.totalCents / 100).toFixed(2),
            },
          }],
        },
      }],
    }));
    await f.service.capturePaypalOrder(identity, orderId, {});
    expect(f.db.value('printShopCouponRedemptions/coupon-paid-order')).toMatchObject({
      orderId,
      couponId: 'PAYONCE',
      code: 'PAYONCE',
      state: 'redeemed',
      captureId: 'CAPTURE-COUPON-PAID',
    });
    expect(f.db.value('printShopCoupons/PAYONCE')).toMatchObject({ usedCount: 1, reservedCount: 0 });
    expect(f.db.value(`orders/${orderId}`)).toMatchObject({
      payment: { status: 'paid' },
      printShop: { coupon: { code: 'PAYONCE' } },
    });
  });

  it('blocks PayPal capture if an admin disables the coupon after checkout opens', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-capture-recheck';
    seedCoupon(f.db, 'RECHECK', { value: 10 });
    seedProduct(f.db, product);
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedReadyAsset(f.db, orderId, 'coupon-recheck-asset');
    const quote = await f.service.quote(
      identity,
      orderId,
      quoteInput('coupon-recheck-asset', 'RECHECK'),
    );
    await f.service.createPaypalOrder(identity, orderId, {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: quote.quoteFingerprint!,
      expectedTotalCents: quote.totals.totalCents,
    });
    f.db.seed('printShopCoupons/RECHECK', {
      ...f.db.value('printShopCoupons/RECHECK'),
      active: false,
    });
    await expect(f.service.capturePaypalOrder(identity, orderId, {}))
      .rejects.toMatchObject({ code: 'coupon_inactive' });
    expect(f.paypal.captureOrder).not.toHaveBeenCalled();
  });

  it('records a completed PayPal capture if coupon settings change after capture starts', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-settings-change-during-capture';
    seedCoupon(f.db, 'CAPTURERACE', { maxUses: 1, value: 10 });
    seedProduct(f.db, product);
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedReadyAsset(f.db, orderId, 'coupon-capture-race-asset');
    const quote = await f.service.quote(
      identity,
      orderId,
      quoteInput('coupon-capture-race-asset', 'CAPTURERACE'),
    );
    await f.service.createPaypalOrder(identity, orderId, {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: quote.quoteFingerprint!,
      expectedTotalCents: quote.totals.totalCents,
    });
    const payable = f.db.value(`orders/${orderId}`);
    f.paypal.captureOrder.mockImplementation(async (paypalOrderId: string) => {
      f.db.seed('printShopCoupons/CAPTURERACE', {
        ...f.db.value('printShopCoupons/CAPTURERACE'),
        active: false,
      });
      return {
        id: paypalOrderId,
        status: 'COMPLETED',
        purchase_units: [{
          custom_id: orderId,
          invoice_id: payable.payment.invoiceId,
          payments: {
            captures: [{
              id: 'CAPTURE-COUPON-EDIT-RACE',
              status: 'COMPLETED',
              amount: {
                currency_code: 'EUR',
                value: (payable.totals.totalCents / 100).toFixed(2),
              },
            }],
          },
        }],
      };
    });

    await expect(f.service.capturePaypalOrder(identity, orderId, {}))
      .resolves.toMatchObject({ success: true, status: 'paid' });
    expect(f.db.value(`orders/${orderId}`)).toMatchObject({ payment: { status: 'paid' } });
    expect(f.db.value(`printShopCouponRedemptions/${orderId}`)).toMatchObject({
      state: 'redeemed',
      captureId: 'CAPTURE-COUPON-EDIT-RACE',
    });
    expect(f.db.value('printShopCoupons/CAPTURERACE')).toMatchObject({
      usedCount: 1,
      reservedCount: 0,
      active: false,
    });
  });

  it('completes a fully discounted order without attempting a zero-value PayPal payment', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const orderId = 'coupon-zero-total-order';
    seedCoupon(f.db, 'FREEPRINTS', { value: 100 });
    seedProduct(f.db, product);
    f.db.seed(`printShopUnitCosts/${product.sku}`, {
      sku: product.sku,
      unitCostCents: 16,
    });
    f.db.seed(`orders/${orderId}`, baseOrder());
    seedReadyAsset(f.db, orderId, 'coupon-free-asset');
    const quote = await f.service.quote(
      identity,
      orderId,
      quoteInput('coupon-free-asset', 'FREEPRINTS'),
    );
    expect(quote.totals.totalCents).toBe(0);

    const result = await f.service.completeZeroTotalOrder(identity, orderId, {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: quote.quoteFingerprint!,
      expectedTotalCents: 0,
    });
    expect(result).toMatchObject({ success: true, orderId, status: 'paid' });
    expect(f.paypal.createOrder).not.toHaveBeenCalled();
    expect(f.db.value(`orders/${orderId}`)).toMatchObject({
      payment: { status: 'paid', amountCents: 0, zeroTotal: true },
      fulfillment: { status: 'submitted' },
      printShop: { zeroTotalCouponCompleted: true },
    });
    expect(f.db.value('printShopCoupons/FREEPRINTS')).toMatchObject({ usedCount: 1 });
    expect(f.db.value(`printShopCouponRedemptions/${orderId}`)).toMatchObject({
      state: 'redeemed',
      zeroTotal: true,
      orderId,
    });
    expect(f.db.value(`printShopOrderFinancials/${orderId}`)).toMatchObject({
      paymentMethod: 'other',
      paypalFeeStatus: 'not_applicable',
      unitCostSnapshot: { complete: true, totalCostCents: 16 },
    });
  });

  it('creates and edits admin coupons with unique normalized codes and optional use limits', async () => {
    const { service } = createService();
    const input = {
      code: 'SPRINGPRINT',
      discountType: 'fixed' as const,
      value: 500,
      scope: 'all' as const,
      eligibleSkus: [],
      minPrintQuantity: 4,
      startsAt: '2026-01-01T00:00:00.000Z',
      endsAt: '2026-02-01T00:00:00.000Z',
      maxUses: 12,
      active: true,
      showOnPromotionsPage: true,
    };
    const created = await service.saveAdminPrintShopCoupon(input, 'ADMIN@example.com') as any;
    expect(created).toMatchObject({
      code: 'SPRINGPRINT',
      discountType: 'fixed',
      value: 500,
      minPrintQuantity: 4,
      maxUses: 12,
      active: true,
      showOnPromotionsPage: true,
    });
    const updated = await service.saveAdminPrintShopCoupon(
      { ...input, code: 'springprint', maxUses: null, active: false },
      'admin@example.com',
      created.id,
    ) as any;
    expect(updated).toMatchObject({
      id: created.id,
      code: 'SPRINGPRINT',
      maxUses: null,
      active: false,
      usedCount: 0,
    });
    await expect(service.saveAdminPrintShopCoupon(
      { ...input, code: 'SPRINGPRINT' },
      'admin@example.com',
    )).rejects.toMatchObject({ code: 'coupon_code_conflict' });
  });

  it('returns only explicitly published, currently usable print promotions with public-safe fields', async () => {
    const now = Date.UTC(2026, 0, 2);
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    seedProduct(f.db, product);
    seedCoupon(f.db, 'PUBLICSELECTED', {
      showOnPromotionsPage: true,
      scope: 'selected',
      eligibleSkus: [product.sku],
      minPrintQuantity: 3,
    });
    seedCoupon(f.db, 'PUBLICALL', { showOnPromotionsPage: true });
    seedCoupon(f.db, 'PRIVATE', { showOnPromotionsPage: false });
    seedCoupon(f.db, 'EXPIRED', {
      showOnPromotionsPage: true,
      endsAt: Timestamp.fromMillis(now - 1),
    });
    seedCoupon(f.db, 'INACTIVE', { showOnPromotionsPage: true, active: false });
    seedCoupon(f.db, 'EXHAUSTED', {
      showOnPromotionsPage: true,
      maxUses: 1,
      usedCount: 1,
    });

    const promotions = await f.service.publicPrintShopPromotions();
    expect(promotions).toEqual([
      {
        code: 'PUBLICALL',
        discountType: 'percentage',
        value: 10,
        startsAt: new Date(now - 86_400_000).toISOString(),
        endsAt: new Date(now + 7 * 86_400_000).toISOString(),
        scope: 'all',
        eligibleFormats: [],
        minPrintQuantity: 0,
      },
      {
        code: 'PUBLICSELECTED',
        discountType: 'percentage',
        value: 10,
        startsAt: new Date(now - 86_400_000).toISOString(),
        endsAt: new Date(now + 7 * 86_400_000).toISOString(),
        scope: 'selected',
        eligibleFormats: [{ sku: product.sku, name: product.nome }],
        minPrintQuantity: 3,
      },
    ]);
    expect(promotions[0]).not.toHaveProperty('remainingUses');
    expect(promotions[0]).not.toHaveProperty('maxUses');
  });
});

describe('Print shop coupon artwork', () => {
  const now = Date.UTC(2026, 0, 2);
  const input = {
    code: 'ARTWORK10',
    discountType: 'percentage' as const,
    value: 10,
    scope: 'all' as const,
    eligibleSkus: [],
    minPrintQuantity: 0,
    startsAt: '2026-01-01T00:00:00.000Z',
    endsAt: '2026-02-01T00:00:00.000Z',
    maxUses: null,
    active: true,
    showOnPromotionsPage: true,
  };

  it('stores optimized artwork, preserves it through coupon edits, and exposes only its public URL', async () => {
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const coupon = await f.service.saveAdminPrintShopCoupon(input, 'admin@example.com') as any;
    const jpg = await sharp({
      create: { width: 1080, height: 1440, channels: 3, background: { r: 235, g: 229, b: 215 } },
    }).jpeg().toBuffer();

    const graphic = await f.service.saveAdminCouponGraphic(coupon.id, {
      image: jpg,
      templateId: 'contact-sheet',
      placementId: 'instagram-organic-34',
      width: 1080,
      height: 1440,
    }, 'admin@example.com');
    expect(graphic).toMatchObject({
      templateId: 'contact-sheet',
      placementId: 'instagram-organic-34',
      width: 1080,
      height: 1440,
      contentType: 'image/jpeg',
      imageUrl: expect.stringContaining('firebasestorage.googleapis.com'),
    });
    expect(f.storage.files.get(graphic.storagePath)?.buffer.length).toBeLessThan(jpg.length + 1000);

    const edited = await f.service.saveAdminPrintShopCoupon(
      { ...input, maxUses: 12 },
      'admin@example.com',
      coupon.id,
    ) as any;
    expect(edited.graphic).toMatchObject({ imageUrl: graphic.imageUrl, storagePath: graphic.storagePath });

    const promotions = await f.service.publicPrintShopPromotions();
    expect(promotions[0].graphic).toEqual({
      imageUrl: graphic.imageUrl,
      width: 1080,
      height: 1440,
      contentType: 'image/jpeg',
    });
    expect(promotions[0].graphic).not.toHaveProperty('storagePath');
  });

  it('replaces the previous graphic and rejects dimensions that do not match the placement', async () => {
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const coupon = await f.service.saveAdminPrintShopCoupon(input, 'admin@example.com') as any;
    const jpg = await sharp({
      create: { width: 1080, height: 1080, channels: 3, background: { r: 238, g: 232, b: 220 } },
    }).jpeg().toBuffer();
    const previous = await f.service.saveAdminCouponGraphic(coupon.id, {
      image: jpg,
      templateId: 'darkroom',
      placementId: 'instagram-organic-square',
      width: 1080,
      height: 1080,
    }, 'admin@example.com');

    await expect(f.service.saveAdminCouponGraphic(coupon.id, {
      image: jpg,
      templateId: 'darkroom',
      placementId: 'instagram-organic-34',
      width: 1080,
      height: 1080,
    }, 'admin@example.com')).rejects.toMatchObject({ code: 'invalid_coupon_graphic_dimensions' });

    await expect(f.service.saveAdminCouponGraphic(coupon.id, {
      image: await sharp(jpg).png().toBuffer(),
      templateId: 'darkroom',
      placementId: 'instagram-organic-square',
      width: 1080,
      height: 1080,
    }, 'admin@example.com')).rejects.toMatchObject({ code: 'invalid_coupon_graphic' });

    const replacement = await f.service.saveAdminCouponGraphic(coupon.id, {
      image: jpg,
      templateId: 'gallery-label',
      placementId: 'meta-feed-square',
      width: 1080,
      height: 1080,
    }, 'admin@example.com');
    expect(f.storage.deleted).toContain(previous.storagePath);
    expect(f.db.value(`printShopCoupons/${coupon.id}`).graphic.storagePath).toBe(replacement.storagePath);
  });

  it('removes an artwork when coupon conditions change so an outdated offer cannot be shared', async () => {
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const coupon = await f.service.saveAdminPrintShopCoupon(input, 'admin@example.com') as any;
    const jpg = await sharp({
      create: { width: 1080, height: 1080, channels: 3, background: { r: 238, g: 232, b: 220 } },
    }).jpeg().toBuffer();
    const graphic = await f.service.saveAdminCouponGraphic(coupon.id, {
      image: jpg,
      templateId: 'field-notes',
      placementId: 'instagram-organic-square',
      width: 1080,
      height: 1080,
    }, 'admin@example.com');

    const updated = await f.service.saveAdminPrintShopCoupon(
      { ...input, value: 20 },
      'admin@example.com',
      coupon.id,
    ) as any;
    expect(updated.graphic).toBeUndefined();
    expect(f.storage.deleted).toContain(graphic.storagePath);
    expect(await f.service.publicPrintShopPromotions()).toMatchObject([{ code: 'ARTWORK10' }]);
    expect((await f.service.publicPrintShopPromotions())[0]).not.toHaveProperty('graphic');
  });

  it('does not leak a saved graphic for a coupon hidden from the promotions page', async () => {
    const f = createService({ now: () => Timestamp.fromMillis(now) });
    const coupon = await f.service.saveAdminPrintShopCoupon(
      { ...input, showOnPromotionsPage: false },
      'admin@example.com',
    ) as any;
    const jpg = await sharp({
      create: { width: 1080, height: 1080, channels: 3, background: { r: 238, g: 232, b: 220 } },
    }).jpeg().toBuffer();
    await f.service.saveAdminCouponGraphic(coupon.id, {
      image: jpg,
      templateId: 'field-notes',
      placementId: 'whatsapp-channel-square',
      width: 1080,
      height: 1080,
    }, 'admin@example.com');
    expect(await f.service.publicPrintShopPromotions()).toEqual([]);
  });
});

describe('PrintShopService production validation', () => {
  it('rejects a PayPal capture whose amount does not match the frozen server total', async () => {
    const paypal = paypalFake();
    paypal.captureOrder.mockResolvedValue({
      id: 'PAYPAL-ORDER-123',
      status: 'COMPLETED',
      purchase_units: [{
        reference_id: 'order_capture_bad',
        custom_id: 'order_capture_bad',
        invoice_id: 'ST-2026-TEST0001',
        payments: { captures: [{
          id: 'CAPTURE-BAD-123',
          status: 'COMPLETED',
          amount: { currency_code: 'EUR', value: '9.99' },
        }] },
      }],
    });
    const { db, service } = createService({ paypal });
    db.seed('orders/order_capture_bad', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      totale: 10,
      saldo: 10,
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
      payment: { method: 'paypal', status: 'pending', paypalOrderId: 'PAYPAL-ORDER-123' },
    }));
    await expect(
      service.capturePaypalOrder(identity, 'order_capture_bad', {
        paypalOrderId: 'PAYPAL-ORDER-123',
      }),
    ).rejects.toMatchObject({ code: 'paypal_capture_mismatch', status: 409 });
    expect(db.countCollection('cashMovements')).toBe(0);
  });

  it('records revenue and PayPal fee once, then replays an already captured payment', async () => {
    const paypal = paypalFake();
    paypal.captureOrder.mockResolvedValue({
      id: 'PAYPAL-ORDER-123',
      status: 'COMPLETED',
      payer: { email_address: 'payer@example.com' },
      purchase_units: [{
        reference_id: 'order_capture_ok',
        custom_id: 'order_capture_ok',
        invoice_id: 'ST-2026-TEST0001',
        payments: { captures: [{
          id: 'CAPTURE-OK-123',
          status: 'COMPLETED',
          amount: { currency_code: 'EUR', value: '10.00' },
          seller_receivable_breakdown: {
            paypal_fee: { currency_code: 'EUR', value: '0.45' },
          },
        }] },
      }],
    });
    const { db, service } = createService({ paypal });
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);
    db.seed(`printShopUnitCosts/${product.sku}`, { sku: product.sku, unitCostCents: 16 });
    db.seed('orders/order_capture_ok', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      totale: 10,
      saldo: 10,
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
      payment: { method: 'paypal', status: 'pending', paypalOrderId: 'PAYPAL-ORDER-123' },
      printShop: {
        ...baseOrder().printShop,
        items: [snapshotItem(['asset_capture'])],
        assetCount: 1,
        copyCount: 1,
      },
    }));
    const first = await service.capturePaypalOrder(identity, 'order_capture_ok', {});
    const replay = await service.capturePaypalOrder(identity, 'order_capture_ok', {});
    expect(first).toMatchObject({ success: true, duplicate: false, captureId: 'CAPTURE-OK-123' });
    expect(replay).toMatchObject({ success: true, duplicate: true, captureId: 'CAPTURE-OK-123' });
    expect(paypal.captureOrder).toHaveBeenCalledTimes(1);
    expect(db.countCollection('cashMovements')).toBe(2);
    expect(db.value('orders/order_capture_ok').payment).toMatchObject({
      status: 'paid',
      paypalFeeCents: 45,
      netAmountCents: 955,
    });
    expect(db.value('orders/order_capture_ok').printShop).not.toHaveProperty('estimatedMarginCents');
    const financials = db.value('printShopOrderFinancials/order_capture_ok');
    expect(financials.unitCostSnapshot).toMatchObject({
      complete: true,
      totalCostCents: 16,
      items: [{ sku: product.sku, copyCount: 1, unitCostCents: 16, lineCostCents: 16 }],
    });
    expect(financials).toMatchObject({ paypalFeeStatus: 'known', paypalFeeCents: 45 });
    await service.updateAdminCatalogUnitCost(product.sku, 35, 'admin@example.com');
    const report = await service.adminPrintShopFinancialReport();
    expect(report.find(row => row.orderId === 'order_capture_ok')).toMatchObject({
      revenueCents: 1000,
      estimatedPrintCostCents: 16,
      paypalFeeCents: 45,
      marginCents: 939,
      marginStatus: 'estimated',
    });
    const customerOrder = await service.ownerOrder(identity, 'order_capture_ok');
    expect(JSON.stringify(customerOrder)).not.toContain('unitCostCents');
    expect(JSON.stringify(customerOrder)).not.toContain('marginCents');
    expect(db.value(`cashMovements/print_paypal_fee_${createHash('sha256').update('CAPTURE-OK-123').digest('hex').slice(0, 32)}`)).toMatchObject({
      tipo: 'uscita',
      categoria: 'Commissioni di pagamento',
      importo: 0.45,
      origine: 'print_shop',
    });
  });

  it('preserves an explicitly reported zero PayPal fee as known', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);
    db.seed(`printShopUnitCosts/${product.sku}`, { sku: product.sku, unitCostCents: 16 });
    db.seed('orders/order_zero_paypal_fee', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      payment: { method: 'paypal', status: 'pending', paypalOrderId: 'PAYPAL-ZERO-FEE' },
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
      printShop: {
        ...baseOrder().printShop,
        items: [snapshotItem(['asset_zero_fee'])],
        copyCount: 1,
      },
    }));

    await service.paypalWebhook({}, {
      id: 'WEBHOOK-ZERO-FEE',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: 'CAPTURE-ZERO-FEE',
        status: 'COMPLETED',
        custom_id: 'order_zero_paypal_fee',
        invoice_id: 'ST-2026-TEST0001',
        amount: { currency_code: 'EUR', value: '10.00' },
        seller_receivable_breakdown: {
          paypal_fee: { currency_code: 'EUR', value: '0.00' },
        },
        supplementary_data: { related_ids: { order_id: 'PAYPAL-ZERO-FEE' } },
      },
    });

    expect(db.value('printShopOrderFinancials/order_zero_paypal_fee')).toMatchObject({
      paypalFeeStatus: 'known',
      paypalFeeCents: 0,
    });
    expect((await service.adminPrintShopFinancialReport()).find(row =>
      row.orderId === 'order_zero_paypal_fee')).toMatchObject({
      paypalFeeCents: 0,
      marginCents: 984,
      marginStatus: 'estimated',
    });
  });

  it('computes authoritative DPI warnings and blocks checkout until accepted', async () => {
    const paypal = paypalFake();
    const { db, service } = createService({ paypal });
    const product = PRINT_SHOP_CATALOG.find(
      item => item.printSpec.pricing.model === 'tiered',
    )!;
    seedProduct(db, product);
    db.seed('orders/order_dpi', baseOrder());
    seedReadyAsset(db, 'order_dpi', 'asset_low', {
      widthPx: 300,
      heightPx: 200,
    });
    const request = {
      items: [{
        sku: product.sku,
        finish: 'glossy' as const,
        fitMode: 'cover' as const,
        assignments: [{ assetId: 'asset_low', copies: 1 }],
      }],
    };
    const quote = await service.quote(identity, 'order_dpi', request);
    expect(quote.qualityWarnings).toHaveLength(1);
    expect(quote.qualityWarnings![0].effectiveDpi).toBeLessThan(
      product.printSpec.qualityWarningDpi,
    );
    expect(db.value('orders/order_dpi/assets/asset_low').qualityWarning).toBeTruthy();

    await expect(
      service.createPaypalOrder(identity, 'order_dpi', {
        ...checkoutInput(db, 'order_dpi'),
      }),
    ).rejects.toMatchObject({ code: 'low_resolution_confirmation_required' });
    expect(paypal.createOrder).not.toHaveBeenCalled();

    await service.updateDraft(identity, 'order_dpi', { lowResolutionAccepted: true });
    await expect(service.createPaypalOrder(
      identity,
      'order_dpi',
      checkoutInput(db, 'order_dpi'),
    )).resolves.toMatchObject({ paypalOrderId: 'PAYPAL-ORDER-123' });
    expect(paypal.createOrder).toHaveBeenCalledTimes(1);
  });

  it('adds the configured shipping fee and requires shipping and billing data before PayPal', async () => {
    const paypal = paypalFake();
    const { db, service } = createService({ paypal });
    const product = PRINT_SHOP_CATALOG.find(
      item => item.printSpec.pricing.model === 'tiered',
    )!;
    seedProduct(db, product);
    db.seed('settings/printShop', {
      shipping: { enabled: true, priceCents: 690, estimatedMinDays: 2, estimatedMaxDays: 5 },
    });
    db.seed('orders/order_shipping', baseOrder());
    db.seed('clienti/client_1', {
      nome: 'Mario',
      cognome: 'Rossi',
      email: identity.email,
      source: 'print_shop',
    });
    seedReadyAsset(db, 'order_shipping', 'asset_shipping');
    const request = {
      items: [{
        sku: product.sku,
        finish: 'matte' as const,
        fitMode: 'border' as const,
        assignments: [{ assetId: 'asset_shipping', copies: 1 }],
      }],
      fulfillment: { method: 'shipping' as const },
    };

    const quote = await service.quote(identity, 'order_shipping', request);
    expect(quote.fulfillment).toEqual({ method: 'shipping' });
    expect(quote.totals.shippingCents).toBe(690);
    expect(quote.totals.totalCents).toBe(quote.totals.subtotalCents + 690);
    expect(db.value('orders/order_shipping').fulfillment.method).toBe('shipping');

    await expect(
      service.createPaypalOrder(identity, 'order_shipping', checkoutInput(db, 'order_shipping')),
    ).rejects.toMatchObject({ code: 'shipping_address_required' });
    expect(paypal.createOrder).not.toHaveBeenCalled();

    const address = {
      street: 'Via Roma',
      houseNumber: '12',
      postalCode: '81031',
      city: 'Aversa',
      province: 'CE',
      country: 'IT' as const,
    };
    await service.updateDraft(identity, 'order_shipping', {
      customer: { name: 'Mario Rossi', phone: '+39 333 1234567' },
      fulfillment: { method: 'shipping', shippingAddress: address },
      billingDetails: { fiscalCode: 'RSSMRA85M01H501Q', residenceAddress: address },
    });
    expect(db.value('clienti/client_1')).toMatchObject({
      codiceFiscale: 'RSSMRA85M01H501Q',
      indirizzo: 'Via Roma 12',
      cap: '81031',
      citta: 'Aversa',
      provincia: 'CE',
    });
    await expect(
      service.createPaypalOrder(identity, 'order_shipping', checkoutInput(db, 'order_shipping')),
    ).resolves.toMatchObject({ paypalOrderId: 'PAYPAL-ORDER-123' });
    expect(paypal.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ amountCents: quote.totals.totalCents }),
      expect.any(String),
    );
  });

  it('keeps shipping disabled by default and rejects a shipping quote', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(
      item => item.printSpec.pricing.model === 'tiered',
    )!;
    seedProduct(db, product);
    db.seed('orders/order_shipping_disabled', baseOrder());
    seedReadyAsset(db, 'order_shipping_disabled', 'asset_shipping_disabled');

    expect(await service.shippingConfiguration()).toEqual({
      enabled: false,
      priceCents: 0,
      estimatedMinDays: 2,
      estimatedMaxDays: 5,
    });
    await expect(service.quote(identity, 'order_shipping_disabled', {
      items: [{
        sku: product.sku,
        finish: 'glossy',
        fitMode: 'cover',
        assignments: [{ assetId: 'asset_shipping_disabled', copies: 1 }],
      }],
      fulfillment: { method: 'shipping' },
    })).rejects.toMatchObject({ code: 'shipping_disabled', status: 409 });
  });

  it('stores a valid admin shipping configuration and rejects invalid delivery times', async () => {
    const { db, service } = createService();
    await expect(service.updateShippingConfiguration({
      enabled: true,
      priceCents: 790,
      estimatedMinDays: 3,
      estimatedMaxDays: 6,
    }, 'admin@example.com')).resolves.toEqual({
      enabled: true,
      priceCents: 790,
      estimatedMinDays: 3,
      estimatedMaxDays: 6,
    });
    expect(db.value('settings/printShop').shipping).toMatchObject({ enabled: true, priceCents: 790 });
    await expect(service.updateShippingConfiguration({
      enabled: true,
      priceCents: 790,
      estimatedMinDays: 7,
      estimatedMaxDays: 4,
    }, 'admin@example.com')).rejects.toMatchObject({
      code: 'invalid_shipping_configuration',
      status: 400,
    });
  });

  it('requires all legal acceptances and stores their audit versions', async () => {
    const paypal = paypalFake();
    const { db, service } = createService({ paypal });
    const product = PRINT_SHOP_CATALOG.find(
      item => item.printSpec.pricing.model === 'tiered',
    )!;
    seedProduct(db, product);
    db.seed('orders/order_legal', baseOrder({
      printShop: { ...baseOrder().printShop, lowResolutionAccepted: true },
    }));
    seedReadyAsset(db, 'order_legal', 'asset_high');
    await service.quote(identity, 'order_legal', {
      items: [{
        sku: product.sku,
        finish: 'matte',
        fitMode: 'border',
        assignments: [{ assetId: 'asset_high', copies: 1 }],
      }],
    });

    await expect(
      service.createPaypalOrder(identity, 'order_legal', {
        ...checkoutInput(db, 'order_legal'),
        privacyAccepted: false,
      }),
    ).rejects.toMatchObject({ code: 'legal_acceptance_required' });

    const result = await service.createPaypalOrder(
      identity,
      'order_legal',
      checkoutInput(db, 'order_legal'),
    );
    expect(result.paypalOrderId).toBe('PAYPAL-ORDER-123');
    const legal = db.value('orders/order_legal').legal;
    expect(legal.termsAcceptedAt).toBeTruthy();
    expect(legal.privacyAcceptedAt).toBeTruthy();
    expect(legal.personalizedProductionAcceptedAt).toBeTruthy();
    expect(legal.termsVersion).toBeTruthy();
    expect(legal.manifestHash).toBe(printShopLegalManifestHash());
    expect(legal.sellerSnapshot).toMatchObject({
      name: 'Image Studio Fotografico',
      vatNumber: '01234567890',
      fiscalAddress: { city: 'Aversa', province: 'CE' },
    });
    expect(db.countCollection('orders/order_legal/legalAcceptances')).toBe(1);
    expect(printShopLegalManifestHash({
      ...PRINT_SHOP_LEGAL_MANIFEST,
      termsVersion: '2026-09-01',
    })).not.toBe(legal.manifestHash);
  });

  it('reuses PayPal only with the complete current legal proof and replaces legacy pending orders', async () => {
    const paypal = paypalFake();
    let providerAttempt = 0;
    paypal.createOrder.mockImplementation(async () => ({
      id: `PAYPAL-LEGAL-${++providerAttempt}`,
      status: 'CREATED',
      links: [],
    }));
    const { db, service } = createService({ paypal });
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);
    db.seed('orders/order_legal_reuse', baseOrder());
    seedReadyAsset(db, 'order_legal_reuse', 'asset');
    await service.quote(identity, 'order_legal_reuse', {
      items: [{
        sku: product.sku,
        finish: 'matte',
        fitMode: 'border',
        assignments: [{ assetId: 'asset', copies: 1 }],
      }],
    });
    const accepted = checkoutInput(db, 'order_legal_reuse');
    const first = await service.createPaypalOrder(identity, 'order_legal_reuse', accepted);
    const replay = await service.createPaypalOrder(identity, 'order_legal_reuse', accepted);
    expect(first.paypalOrderId).toBe('PAYPAL-LEGAL-1');
    expect(replay).toMatchObject({ paypalOrderId: 'PAYPAL-LEGAL-1', reused: true });
    expect(paypal.createOrder).toHaveBeenCalledTimes(1);

    const pending = db.value('orders/order_legal_reuse');
    db.seed('orders/order_legal_reuse', {
      ...pending,
      // Simula un pending creato prima dell'introduzione dello snapshot venditore/manifesto.
      legal: {
        termsAcceptedAt: pending.legal.termsAcceptedAt,
        quoteFingerprint: pending.quoteFingerprint,
        totalCents: pending.totals.totalCents,
      },
    });
    const replacement = await service.createPaypalOrder(identity, 'order_legal_reuse', accepted);
    expect(replacement).toMatchObject({ paypalOrderId: 'PAYPAL-LEGAL-2', reused: false });
    expect(paypal.createOrder).toHaveBeenCalledTimes(2);
    expect(db.value('orders/order_legal_reuse').payment.attempt).toBe(2);
  });

  it.each(['interrupted', 'requoted', 'legacy-draft', 'coupon'] as const)(
    'completes a reused PayPal checkout after %s without duplicate collection', async (scenario) => {
      const { db, service, paypal } = createService({
        now: () => Timestamp.fromMillis(Date.UTC(2026, 0, 2)),
      });
      const orderId = `order_checkout_${scenario}`;
      const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
      seedProduct(db, product);
      db.seed(`orders/${orderId}`, baseOrder());
      seedReadyAsset(db, orderId, 'asset_retry');
      if (scenario === 'coupon') {
        seedCoupon(db, 'RETRY15', {
          discountType: 'fixed_total', value: 1500, minPrintQuantity: 50,
          scope: 'selected', eligibleSkus: [product.sku],
        });
      }
      const input = {
        items: [{
          sku: product.sku, finish: 'matte' as const, fitMode: 'border' as const,
          assignments: [{ assetId: 'asset_retry', copies: 50 }],
        }],
        ...(scenario === 'coupon' ? { couponCode: 'RETRY15' } : {}),
      };
      await service.quote(identity, orderId, input);
      const first = await service.createPaypalOrder(identity, orderId, checkoutInput(db, orderId));
      const original = db.value(`orders/${orderId}`);
      if (scenario === 'legacy-draft') {
        await db.collection('orders').doc(orderId).update({ 'fulfillment.status': 'draft' });
      }
      if (scenario === 'requoted') {
        await service.quote(identity, orderId, input, { allowPendingPaypal: true });
        expect(db.value(`orders/${orderId}`).fulfillment.status).toBe('awaiting_payment');
      }
      const retry = await service.createPaypalOrder(identity, orderId, checkoutInput(db, orderId));
      expect(retry).toMatchObject({ reused: true, paypalOrderId: first.paypalOrderId });
      const payable = db.value(`orders/${orderId}`);
      expect(payable.fulfillment.status).toBe('awaiting_payment');
      expect(payable.payment).toEqual(original.payment);
      expect(payable.totals).toEqual(original.totals);
      expect(db.countCollection(`orders/${orderId}/legalAcceptances`)).toBe(1);
      if (scenario === 'coupon') expect(payable.totals.totalCents).toBe(1500);
      paypal.captureOrder.mockResolvedValue({
        id: first.paypalOrderId, status: 'COMPLETED',
        purchase_units: [{
          custom_id: orderId, invoice_id: payable.payment.invoiceId,
          payments: { captures: [{
            id: 'CAPTURE-RETRY-123', status: 'COMPLETED',
            amount: { currency_code: 'EUR', value: (payable.totals.totalCents / 100).toFixed(2) },
          }] },
        }],
      });
      await expect(service.capturePaypalOrder(identity, orderId, {})).resolves.toMatchObject({ success: true });
      await expect(service.capturePaypalOrder(identity, orderId, {})).resolves.toMatchObject({ duplicate: true });
      expect(paypal.createOrder).toHaveBeenCalledTimes(1);
      expect(paypal.captureOrder).toHaveBeenCalledTimes(1);
      expect(db.value(`orders/${orderId}`).payment.status).toBe('paid');
      expect(db.countCollection('cashMovements')).toBe(1);
      if (scenario === 'coupon') {
        expect(db.value(`printShopCouponRedemptions/${orderId}`).state).toBe('redeemed');
        expect(db.value('printShopCoupons/RETRY15').usedCount).toBe(1);
      }
    },
  );

  it('uses a fresh PayPal idempotency key after a failed payment attempt', async () => {
    const paypal = paypalFake();
    let providerAttempt = 0;
    paypal.createOrder.mockImplementation(async () => ({
      id: `PAYPAL-ORDER-${++providerAttempt}`,
      status: 'CREATED',
      links: [],
    }));
    const { db, service } = createService({ paypal });
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);
    db.seed('orders/order_paypal_retry', baseOrder());
    seedReadyAsset(db, 'order_paypal_retry', 'asset_retry');
    await service.quote(identity, 'order_paypal_retry', {
      items: [{
        sku: product.sku,
        finish: 'matte',
        fitMode: 'border',
        assignments: [{ assetId: 'asset_retry', copies: 1 }],
      }],
    });
    const legal = checkoutInput(db, 'order_paypal_retry');
    const first = await service.createPaypalOrder(identity, 'order_paypal_retry', legal);
    const failedOrder = db.value('orders/order_paypal_retry');
    db.seed('orders/order_paypal_retry', {
      ...failedOrder,
      payment: { ...failedOrder.payment, status: 'failed', paypalStatus: 'DENIED' },
      fulfillment: { ...failedOrder.fulfillment, status: 'awaiting_payment' },
    });
    const second = await service.createPaypalOrder(identity, 'order_paypal_retry', legal);

    expect(first.paypalOrderId).toBe('PAYPAL-ORDER-1');
    expect(second.paypalOrderId).toBe('PAYPAL-ORDER-2');
    expect(paypal.createOrder.mock.calls[0][1]).not.toBe(paypal.createOrder.mock.calls[1][1]);
    expect(paypal.createOrder.mock.calls[0][0].invoiceId).toBe('ST-2026-TEST0001-A1');
    expect(paypal.createOrder.mock.calls[1][0].invoiceId).toBe('ST-2026-TEST0001-A2');
    expect(db.value('orders/order_paypal_retry').payment.attempt).toBe(2);
    expect(db.value('orders/order_paypal_retry').printShop.paypalAttempt).toBe(2);
  });

  it('binds legal consent to the exact quote fingerprint and amount', async () => {
    const paypal = paypalFake();
    const { db, service } = createService({ paypal });
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);
    db.seed('orders/order_quote_binding', baseOrder());
    seedReadyAsset(db, 'order_quote_binding', 'asset_binding');
    await service.quote(identity, 'order_quote_binding', {
      items: [{
        sku: product.sku,
        finish: 'matte',
        fitMode: 'border',
        assignments: [{ assetId: 'asset_binding', copies: 1 }],
      }],
    });

    await expect(service.createPaypalOrder(identity, 'order_quote_binding', {
      ...checkoutInput(db, 'order_quote_binding'),
      expectedTotalCents: db.value('orders/order_quote_binding').totals.totalCents + 1,
    })).rejects.toMatchObject({ code: 'quote_changed', status: 409 });
    expect(paypal.createOrder).not.toHaveBeenCalled();
    expect(db.value('orders/order_quote_binding').legal).toBeUndefined();
  });

  it('gates live checkout on the verified GCS lifecycle rule', async () => {
    const paypal = paypalFake();
    paypal.config.environment = 'live';
    const created = createService({ paypal });
    const input = {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: 'a'.repeat(64),
      expectedTotalCents: 100,
    };
    await expect(created.service.createPaypalOrder(identity, 'missing_order', input))
      .rejects.toMatchObject({ code: 'retention_lifecycle_not_configured', status: 503 });
    created.storage.lifecycleRules = [{
      action: { type: 'Delete' },
      condition: { daysSinceCustomTime: 90, matchesPrefix: ['print-orders/'] },
    }];
    const verified = createService({ db: created.db, storage: created.storage, paypal });
    await expect(verified.service.createPaypalOrder(identity, 'missing_order', input))
      .rejects.toMatchObject({ code: 'order_not_found', status: 404 });
  });

  it('locks quote changes while PayPal capture is in progress', async () => {
    let releaseCapture!: () => void;
    const captureGate = new Promise<void>(resolve => { releaseCapture = resolve; });
    const paypal = paypalFake();
    paypal.captureOrder.mockImplementation(async () => {
      await captureGate;
      return {
        id: 'PAYPAL-CAPTURE-RACE',
        status: 'COMPLETED',
        purchase_units: [{
          reference_id: 'order_capture_race',
          custom_id: 'order_capture_race',
          invoice_id: 'ST-2026-TEST0001-A1',
          payments: { captures: [{
            id: 'CAPTURE-RACE-1',
            status: 'COMPLETED',
            amount: { currency_code: 'EUR', value: '10.00' },
          }] },
        }],
      };
    });
    const { db, service } = createService({ paypal });
    const fingerprint = 'a'.repeat(64);
    db.seed('orders/order_capture_race', baseOrder({
      quoteFingerprint: fingerprint,
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      totale: 10,
      saldo: 10,
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
      payment: {
        method: 'paypal',
        status: 'pending',
        paypalOrderId: 'PAYPAL-CAPTURE-RACE',
        invoiceId: 'ST-2026-TEST0001-A1',
      },
    }));

    const capture = service.capturePaypalOrder(identity, 'order_capture_race', {});
    await vi.waitFor(() => {
      expect(db.value('orders/order_capture_race').retention.status).toBe('capture_in_progress');
    });
    await expect(service.createPaypalOrder(identity, 'order_capture_race', {
      termsAccepted: true,
      privacyAccepted: true,
      personalizedProductionAccepted: true,
      expectedQuoteFingerprint: fingerprint,
      expectedTotalCents: 1000,
    })).rejects.toMatchObject({ code: 'order_locked', status: 409 });
    releaseCapture();
    await expect(capture).resolves.toMatchObject({ success: true, status: 'paid' });
    expect(db.value('orders/order_capture_race').payment.status).toBe('paid');
  });

  it('reconciles a completed PayPal capture when the local order is inconsistent', async () => {
    const paypal = paypalFake();
    paypal.getOrder.mockResolvedValue({
      id: 'PAYPAL-RECONCILE-1',
      status: 'COMPLETED',
      purchase_units: [{
        reference_id: 'order_reconcile_paid',
        custom_id: 'order_reconcile_paid',
        invoice_id: 'ST-2026-TEST0001-A1',
        payments: { captures: [{
          id: 'CAPTURE-RECONCILE-1',
          status: 'COMPLETED',
          amount: { currency_code: 'EUR', value: '10.00' },
        }] },
      }],
    });
    const { db, service } = createService({ paypal });
    db.seed('orders/order_reconcile_paid', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      totale: 10,
      saldo: 10,
      payment: {
        method: 'paypal',
        status: 'failed',
        paypalOrderId: 'PAYPAL-RECONCILE-1',
        invoiceId: 'ST-2026-TEST0001-A1',
      },
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
    }));

    await expect(service.capturePaypalOrder(identity, 'order_reconcile_paid', {}))
      .resolves.toMatchObject({ success: true, duplicate: true, status: 'paid' });
    expect(paypal.captureOrder).not.toHaveBeenCalled();
    expect(db.value('orders/order_reconcile_paid').payment).toMatchObject({
      status: 'paid',
      paypalCaptureId: 'CAPTURE-RECONCILE-1',
    });
    expect(db.value('orders/order_reconcile_paid').fulfillment.status).toBe('submitted');
  });

  it('deduplicates the same PayPal refund delivered under different webhook event IDs', async () => {
    const paypal = paypalFake();
    const { db, service } = createService({ paypal });
    db.seed('orders/order_refund_dedup', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      payment: {
        method: 'paypal',
        status: 'paid',
        amountCents: 1000,
        paypalOrderId: 'PAYPAL-REFUND-ORDER',
        paypalCaptureId: 'CAPTURE-REFUND-1',
      },
      fulfillment: { method: 'studio_pickup', status: 'submitted' },
    }));
    const resource = {
      id: 'REFUND-SAME-1',
      status: 'COMPLETED',
      amount: { currency_code: 'EUR', value: '5.00' },
      supplementary_data: {
        related_ids: { capture_id: 'CAPTURE-REFUND-1' },
      },
    };
    await service.paypalWebhook({}, {
      id: 'WH-REFUND-EVENT-A',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource,
    });
    await service.paypalWebhook({}, {
      id: 'WH-REFUND-EVENT-B',
      event_type: 'PAYMENT.CAPTURE.REFUNDED',
      resource,
    });
    const payment = db.value('orders/order_refund_dedup').payment;
    expect(payment.refundedCents).toBe(500);
    expect(payment.refunds).toHaveLength(1);
    expect(db.countCollection('cashMovements')).toBe(1);
    expect(db.countCollection('printShopPaymentRefunds')).toBe(1);
  });

  it('marks a pending order as failed for the current Payments V2 declined event', async () => {
    const paypal = paypalFake();
    const { db, service } = createService({ paypal });
    db.seed('orders/order_declined_webhook', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      payment: {
        method: 'paypal',
        status: 'pending',
        paypalOrderId: 'PAYPAL-DECLINED-ORDER',
      },
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
    }));

    await expect(service.paypalWebhook({}, {
      id: 'WH-DECLINED-EVENT',
      event_type: 'PAYMENT.CAPTURE.DECLINED',
      resource: {
        id: 'CAPTURE-DECLINED-1',
        status: 'DECLINED',
        custom_id: 'order_declined_webhook',
        amount: { currency_code: 'EUR', value: '10.00' },
        supplementary_data: {
          related_ids: { order_id: 'PAYPAL-DECLINED-ORDER' },
        },
      },
    })).resolves.toMatchObject({ ok: true, orderId: 'order_declined_webhook' });

    expect(db.value('orders/order_declined_webhook').payment).toMatchObject({
      status: 'failed',
      paypalStatus: 'DECLINED',
    });
    expect(db.value('orders/order_declined_webhook').fulfillment.status)
      .toBe('awaiting_payment');
  });

});

describe('PrintShopService notifications and retention', () => {
  it('skips customer notifications safely without a mail adapter', async () => {
    const { db, service } = createService();
    db.seed('orders/order_no_mail', baseOrder());
    await expect(
      service.sendCustomerNotificationBestEffort('order_no_mail', 'payment_confirmed'),
    ).resolves.toEqual({ sent: false, skipped: true });
  });

  it('sends a customer notification only once', async () => {
    const send = vi.fn(async (..._args: any[]) => undefined);
    const mail = {
      send,
      studio: vi.fn(async () => ({
        name: 'Image Studio',
        email: 'studio@example.com',
        phone: '+39000',
      })),
    };
    const { db, service } = createService({ mail });
    db.seed('orders/order_notify', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      printShop: { ...baseOrder().printShop, items: [] },
    }));
    expect(await service.sendCustomerNotificationBestEffort(
      'order_notify',
      'payment_confirmed',
    )).toEqual({ sent: true, skipped: false });
    expect(await service.sendCustomerNotificationBestEffort(
      'order_notify',
      'payment_confirmed',
    )).toEqual({ sent: false, skipped: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][2]).toContain('IMAGE STUDIO');
    expect(send.mock.calls[0][2]).toContain('#708594');
    expect(send.mock.calls[0][2]).toContain('PAGAMENTO CONFERMATO');
    expect(send.mock.calls[0][2]).toContain('Totale pagato');
    expect(send.mock.calls[0][2]).toContain('10,00');
    expect(db.value('orders/order_notify').notifications.paymentConfirmed.status).toBe('sent');
  });

  it('purges a paid delivered order after the 90-day deadline even when GCS customTime retries fail', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const { db, storage, service } = createService({ now: () => now });
    db.seed('orders/order_old', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'delivered', deliveredAt: Timestamp.fromMillis(now.toMillis() - 91 * 86_400_000) },
      retention: {
        status: 'scheduled',
        reason: 'delivered',
        deleteAfter: Timestamp.fromMillis(now.toMillis() - 1),
        gcsLifecycle: { status: 'partial', failedAssetCount: 1 },
      },
    }));
    const path = `print-orders/${identity.uid}/order_old/asset_old/original.jpg`;
    seedReadyAsset(db, 'order_old', 'asset_old', { storagePath: path });
    storage.put(path, Buffer.from('jpeg'));
    storage.failMetadataPaths.add(path);

    expect(await service.purgeExpiredAssets({ dryRun: true })).toMatchObject({
      eligible: 1,
      purged: 0,
      dryRun: true,
    });
    expect(storage.files.has(path)).toBe(true);
    expect(await service.purgeExpiredAssets()).toMatchObject({ eligible: 1, purged: 1 });
    expect(storage.files.has(path)).toBe(false);
    expect(db.value('orders/order_old')).toMatchObject({
      payment: { status: 'paid' },
      fulfillment: { status: 'delivered' },
      retention: { status: 'purged', gcsLifecycle: { status: 'purged' } },
    });
    expect(db.value('orders/order_old/assets/asset_old')).toMatchObject({
      status: 'purged',
    });
    expect(db.value('orders/order_old/assets/asset_old').assetsPurgedAt).toBeTruthy();
    expect(await service.purgeExpiredAssets()).toMatchObject({ eligible: 0, purged: 0 });
  });

  it('never purges a paid order before delivery even if an obsolete deleteAfter is already due', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const { db, storage, service } = createService({ now: () => now });
    const path = `print-orders/${identity.uid}/order_paid_in_production/asset/original.jpg`;
    db.seed('orders/order_paid_in_production', baseOrder({
      payment: { method: 'paypal', status: 'paid', paidAt: now },
      fulfillment: { method: 'studio_pickup', status: 'printing' },
      retention: {
        status: 'scheduled',
        reason: 'draft',
        deleteAfter: Timestamp.fromMillis(now.toMillis() - 1),
        gcsLifecycle: { status: 'partial', failedAssetCount: 1 },
      },
    }));
    seedReadyAsset(db, 'order_paid_in_production', 'asset', { storagePath: path });
    storage.put(path, Buffer.from('jpeg'));

    expect(await service.purgeExpiredAssets({ dryRun: true })).toMatchObject({
      eligible: 0,
      purged: 0,
    });
    expect(await service.purgeExpiredAssets()).toMatchObject({ eligible: 0, purged: 0 });
    expect(storage.files.has(path)).toBe(true);
    expect(db.value('orders/order_paid_in_production')).toMatchObject({
      payment: { status: 'paid' },
      fulfillment: { status: 'printing' },
      retention: { status: 'scheduled' },
    });
    expect(db.value('orders/order_paid_in_production/assets/asset')).toMatchObject({
      status: 'ready',
    });
  });

  it('recovers a stale purge claim for a paid delivered order without racing a recent claim', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const { db, storage, service } = createService({ now: () => now });
    const stalePath = `print-orders/${identity.uid}/order_stale_purge/asset/original.jpg`;
    const recentPath = `print-orders/${identity.uid}/order_recent_purge/asset/original.jpg`;
    const deliveredAt = Timestamp.fromMillis(now.toMillis() - 91 * 86_400_000);
    const dueRetention = {
      status: 'purging',
      reason: 'delivered',
      deleteAfter: Timestamp.fromMillis(now.toMillis() - 1),
    };
    db.seed('orders/order_stale_purge', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'delivered', deliveredAt },
      retention: {
        ...dueRetention,
        purgeClaimToken: 'stale-claim',
        purgeClaimedAt: Timestamp.fromMillis(now.toMillis() - 31 * 60 * 1000),
      },
    }));
    db.seed('orders/order_recent_purge', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'delivered', deliveredAt },
      retention: {
        ...dueRetention,
        purgeClaimToken: 'recent-claim',
        purgeClaimedAt: Timestamp.fromMillis(now.toMillis() - 60 * 1000),
      },
    }));
    seedReadyAsset(db, 'order_stale_purge', 'asset', { storagePath: stalePath });
    seedReadyAsset(db, 'order_recent_purge', 'asset', { storagePath: recentPath });
    storage.put(stalePath, Buffer.from('stale'));
    storage.put(recentPath, Buffer.from('recent'));

    expect(await service.purgeExpiredAssets()).toMatchObject({ eligible: 1, purged: 1 });
    expect(storage.files.has(stalePath)).toBe(false);
    expect(storage.files.has(recentPath)).toBe(true);
    expect(db.value('orders/order_stale_purge').retention.status).toBe('purged');
    expect(db.value('orders/order_recent_purge').retention.status).toBe('purging');
  });

  it('expires unpaid drafts and prepared orphan uploads idempotently', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const { db, storage, service } = createService({ now: () => now });
    db.seed('orders/order_abandoned', baseOrder({
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
      payment: { method: 'paypal', status: 'pending', paypalOrderId: 'OLD-PAYPAL' },
      retention: {
        status: 'scheduled',
        reason: 'draft',
        deleteAfter: Timestamp.fromMillis(now.toMillis() - 1),
      },
    }));
    const readyPath = 'print-orders/user_one/order_abandoned/ready/original.jpg';
    seedReadyAsset(db, 'order_abandoned', 'ready', { storagePath: readyPath });
    storage.put(readyPath, Buffer.from('ready'));

    const orphanPath = 'print-orders/user_one/missing_order/orphan/original.jpg';
    db.seed('orders/missing_order/assets/orphan', {
      ownerUid: identity.uid,
      orderId: 'missing_order',
      status: 'prepared',
      storagePath: orphanPath,
      expiresAt: Timestamp.fromMillis(now.toMillis() - 1),
    });
    storage.put(orphanPath, Buffer.from('prepared'));

    expect(await service.purgeExpiredAssets({ dryRun: true })).toMatchObject({
      eligible: 1,
      purged: 0,
      preparedPurged: 1,
    });
    expect(await service.purgeExpiredAssets()).toMatchObject({
      eligible: 1,
      purged: 1,
      preparedPurged: 1,
      failed: [],
    });
    expect(storage.files.has(readyPath)).toBe(false);
    expect(storage.files.has(orphanPath)).toBe(false);
    expect(db.value('orders/order_abandoned')).toMatchObject({
      payment: { status: 'expired' },
      fulfillment: { status: 'cancelled' },
      retention: { status: 'purged' },
    });
    expect(db.value('orders/missing_order/assets/orphan')).toMatchObject({
      status: 'purged',
      purgeReason: 'prepared_upload_expired',
    });
    expect(await service.purgeExpiredAssets()).toMatchObject({
      eligible: 0,
      purged: 0,
      preparedPurged: 0,
    });
  });

  it('never overwrites a completed-payment reconciliation during retention purge', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const { db, storage, service } = createService({ now: () => now });
    const path = 'print-orders/user_one/order_purge_payment/asset/original.jpg';
    db.seed('orders/order_purge_payment', baseOrder({
      payment: { method: 'paypal', status: 'pending', paypalOrderId: 'PAYPAL-LATE' },
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
      retention: { status: 'scheduled', deleteAfter: Timestamp.fromMillis(now.toMillis() - 1) },
    }));
    seedReadyAsset(db, 'order_purge_payment', 'asset', { storagePath: path });
    storage.put(path, Buffer.from('jpeg'));
    storage.onDelete = async () => {
      const current = db.value('orders/order_purge_payment');
      db.seed('orders/order_purge_payment', {
        ...current,
        payment: { ...current.payment, status: 'paid_action_required' },
        fulfillment: { ...current.fulfillment, status: 'cancelled' },
      });
    };

    await service.purgeExpiredAssets();
    expect(db.value('orders/order_purge_payment')).toMatchObject({
      payment: { status: 'paid_action_required' },
      retention: { status: 'purged' },
    });
  });

  it('records a late completed PayPal webhook as manual action when originals are purging', async () => {
    const paypal = paypalFake();
    const { db, service } = createService({ paypal });
    db.seed('orders/order_late_webhook', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      totale: 10,
      saldo: 10,
      payment: {
        method: 'paypal',
        status: 'pending',
        paypalOrderId: 'PAYPAL-LATE-WEBHOOK',
        invoiceId: 'ST-2026-TEST0001-A1',
      },
      fulfillment: { method: 'studio_pickup', status: 'awaiting_payment' },
      retention: { status: 'purging', purgeClaimToken: 'cleanup-claim' },
    }));
    const event = {
      id: 'WH-EVENT-LATE-1',
      event_type: 'PAYMENT.CAPTURE.COMPLETED',
      resource: {
        id: 'CAPTURE-LATE-1',
        status: 'COMPLETED',
        custom_id: 'order_late_webhook',
        invoice_id: 'ST-2026-TEST0001-A1',
        amount: { currency_code: 'EUR', value: '10.00' },
        supplementary_data: { related_ids: { order_id: 'PAYPAL-LATE-WEBHOOK' } },
      },
    };

    await expect(service.paypalWebhook({}, event)).resolves.toMatchObject({
      ok: true,
      orderId: 'order_late_webhook',
    });
    expect(db.value('orders/order_late_webhook')).toMatchObject({
      payment: { status: 'paid_action_required' },
      fulfillment: { status: 'cancelled' },
      retention: { status: 'purging', reconciliationRequired: true },
    });
    expect(db.countCollection('cashMovements')).toBe(1);
  });

  it('claims an expired prepared upload before deletion so finalize cannot win the race', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const { db, storage, service } = createService({ now: () => now });
    const path = 'print-orders/user_one/order_prepare_race/asset/original.jpg';
    db.seed('orders/order_prepare_race', baseOrder({
      printShop: {
        ...baseOrder().printShop,
        uploadQuota: { assetCount: 1, totalDeclaredBytes: 4, readyCount: 0, finalizingCount: 0 },
      },
    }));
    db.seed('orders/order_prepare_race/assets/asset', {
      ownerUid: identity.uid,
      orderId: 'order_prepare_race',
      status: 'prepared',
      originalName: 'asset.jpg',
      declaredContentType: 'image/jpeg',
      declaredSizeBytes: 4,
      storagePath: path,
      expiresAt: Timestamp.fromMillis(now.toMillis() - 1),
    });
    storage.put(path, Buffer.from('jpeg'));
    let finalizeError: any;
    storage.onDelete = async () => {
      try {
        await service.finalizeUpload(identity, 'order_prepare_race', 'asset');
      } catch (error) {
        finalizeError = error;
      }
    };

    await service.purgeExpiredAssets();
    expect(finalizeError).toMatchObject({ code: 'asset_not_prepared', status: 409 });
    expect(db.value('orders/order_prepare_race/assets/asset').status).toBe('purged');
  });

  it('arms GCS customTime on every ready original when delivered', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const { db, storage, service } = createService({ now: () => now });
    db.seed('orders/order_delivered_lifecycle', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'ready_for_pickup' },
      printShop: {
        ...baseOrder().printShop,
        items: [snapshotItem(['asset_used'])],
        assetCount: 1,
      },
    }));
    seedReadyAsset(db, 'order_delivered_lifecycle', 'asset_used');
    seedReadyAsset(db, 'order_delivered_lifecycle', 'asset_unused');
    const used = db.value('orders/order_delivered_lifecycle/assets/asset_used').storagePath;
    const unused = db.value('orders/order_delivered_lifecycle/assets/asset_unused').storagePath;
    storage.put(used, Buffer.from('used'));
    storage.put(unused, Buffer.from('unused'));

    await service.updateAdminStatus('order_delivered_lifecycle', 'delivered', 'admin@example.com');
    await vi.waitFor(() => {
      expect(storage.metadataUpdates.map(update => update.path).sort()).toEqual([used, unused].sort());
      expect(db.value('orders/order_delivered_lifecycle').retention.gcsLifecycle)
        .toMatchObject({ status: 'armed', originalAssetCount: 2, failedAssetCount: 0 });
    });
    expect(storage.files.get(unused)?.metadata).toBeTruthy();
  });

  it('records a paid order delivered outside the platform without requiring assets', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const { db, service } = createService({ now: () => now });
    db.seed('orders/order_external_delivery', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'submitted' },
    }));

    const result = await service.recordOutsidePlatformDelivery(
      'order_external_delivery',
      'Admin@Example.com',
      { confirmed: true, note: 'Ritirato in studio il 30 agosto', notifyCustomer: false },
    );

    expect(result).toMatchObject({
      idempotentReplay: false,
      notification: null,
      order: {
        fulfillment: {
          status: 'delivered',
          deliveredAt: now,
          deliveryRecord: {
            source: 'outside_platform',
            previousStatus: 'submitted',
            recordedAt: now,
            recordedBy: 'admin@example.com',
            note: 'Consegna già avvenuta fuori piattaforma: Ritirato in studio il 30 agosto',
            notifyCustomer: false,
          },
          history: [{
            from: 'submitted',
            to: 'delivered',
            at: now,
            by: 'admin@example.com',
            source: 'outside_platform',
            note: 'Consegna già avvenuta fuori piattaforma: Ritirato in studio il 30 agosto',
          }],
        },
      },
    });
    expect(db.value('orders/order_external_delivery')).toMatchObject({
      stato: 'completato',
      retention: {
        status: 'scheduled',
        reason: 'delivered',
        assetRetentionDays: 90,
        gcsLifecycle: { status: 'armed', originalAssetCount: 0, failedAssetCount: 0 },
      },
    });
    expect(db.countCollection('orders/order_external_delivery/assets')).toBe(0);
  });

  it('corrects outside delivery details with an immutable audit and idempotent retries', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const originalRecord = {
      source: 'outside_platform',
      previousStatus: 'ready_for_pickup',
      recordedAt: Timestamp.fromMillis(Date.UTC(2026, 7, 30)),
      recordedBy: 'admin@example.com',
      note: 'Consegna già avvenuta fuori piattaforma: ritirato il 29 agosto',
      notifyCustomer: true,
    };
    const mail = {
      studio: vi.fn(async () => ({ name: 'Studio', email: 'studio@example.com', phone: '' })),
      send: vi.fn(async () => undefined),
    };
    const { db, service } = createService({ now: () => now, mail });
    db.seed('orders/order_external_delivery_correction', baseOrder({
      payment: { method: 'paypal', status: 'paid', paypalCaptureId: 'capture-preserved' },
      fulfillment: {
        method: 'studio_pickup',
        status: 'delivered',
        deliveredAt: originalRecord.recordedAt,
        deliveryRecord: originalRecord,
        history: [{
          from: 'ready_for_pickup',
          to: 'delivered',
          at: originalRecord.recordedAt,
          by: 'admin@example.com',
          source: 'outside_platform',
          note: originalRecord.note,
        }],
      },
      retention: {
        status: 'scheduled',
        reason: 'delivered',
        deleteAfter: Timestamp.fromMillis(Date.UTC(2026, 10, 28)),
        gcsLifecycle: { status: 'armed', originalAssetCount: 2 },
      },
      labShipments: [{ id: 'shipment-preserved', status: 'completato' }],
    }));
    const before = db.value('orders/order_external_delivery_correction');
    const input = {
      confirmed: true as const,
      correctionId: 'c5a67867-23aa-44da-a188-1444b5a7f779',
      reason: 'La data nella nota era errata',
      correctedNote: 'ritirato il 30 agosto',
    };

    const [first, retry] = await Promise.all([
      service.correctOutsidePlatformDelivery(
        'order_external_delivery_correction',
        'admin@example.com',
        input,
      ),
      service.correctOutsidePlatformDelivery(
        'order_external_delivery_correction',
        'admin@example.com',
        input,
      ),
    ]);
    const after = db.value('orders/order_external_delivery_correction');

    expect([first.idempotentReplay, retry.idempotentReplay].sort()).toEqual([false, true]);
    expect(after.fulfillment.deliveryCorrections).toHaveLength(1);
    expect(after.fulfillment.deliveryCorrections[0]).toMatchObject({
      correctionId: input.correctionId,
      correctedAt: now,
      correctedBy: 'admin@example.com',
      reason: input.reason,
      correctedNote: 'Consegna già avvenuta fuori piattaforma: ritirato il 30 agosto',
      previousDeliveryRecord: originalRecord,
    });
    expect(after.fulfillment.deliveryRecord).toMatchObject({
      ...originalRecord,
      note: 'Consegna già avvenuta fuori piattaforma: ritirato il 30 agosto',
      lastCorrectedAt: now,
      lastCorrectedBy: 'admin@example.com',
    });
    expect(after.payment).toEqual(before.payment);
    expect(after.fulfillment.status).toBe(before.fulfillment.status);
    expect(after.fulfillment.deliveredAt).toEqual(before.fulfillment.deliveredAt);
    expect(after.fulfillment.history).toEqual(before.fulfillment.history);
    expect(after.retention).toEqual(before.retention);
    expect(after.labShipments).toEqual(before.labShipments);
    expect(mail.send).not.toHaveBeenCalled();

    await expect(service.correctOutsidePlatformDelivery(
      'order_external_delivery_correction',
      'admin@example.com',
      { ...input, reason: 'Tentativo diverso con la stessa chiave' },
    )).rejects.toMatchObject({ status: 409, code: 'delivery_correction_id_reused' });
    expect(db.value('orders/order_external_delivery_correction').fulfillment.deliveryCorrections)
      .toHaveLength(1);
  });

  it('only corrects an outside-platform delivery that is already recorded', async () => {
    const { db, service } = createService();
    db.seed('orders/order_not_delivered', baseOrder());
    db.seed('orders/order_delivered_in_shop', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: {
        method: 'studio_pickup',
        status: 'delivered',
        deliveryRecord: { source: 'online_shop', note: 'Consegna standard' },
      },
    }));
    const input = {
      confirmed: true as const,
      correctionId: 'c5a67867-23aa-44da-a188-1444b5a7f779',
      reason: 'Nota da correggere',
      correctedNote: 'Nota corretta',
    };

    await expect(service.correctOutsidePlatformDelivery(
      'order_not_delivered',
      'admin@example.com',
      input,
    )).rejects.toMatchObject({ status: 409, code: 'outside_delivery_not_correctable' });
    await expect(service.correctOutsidePlatformDelivery(
      'order_delivered_in_shop',
      'admin@example.com',
      input,
    )).rejects.toMatchObject({ status: 409, code: 'outside_delivery_not_correctable' });
    expect(db.value('orders/order_not_delivered').fulfillment.status).toBe('draft');
    expect(db.value('orders/order_delivered_in_shop').fulfillment.deliveryCorrections).toBeUndefined();
  });

  it('updates retention for available originals and sends the delivery notice only once', async () => {
    const now = Timestamp.fromMillis(Date.UTC(2026, 7, 31));
    const mail = {
      studio: vi.fn(async () => ({ name: 'Studio', email: 'studio@example.com', phone: '' })),
      send: vi.fn(async (_to: string, _subject: string, _html: string) => undefined),
    };
    const { db, storage, service } = createService({
      now: () => now,
      mail,
      siteUrl: () => 'https://studio.example.test',
    });
    db.seed('orders/order_external_with_assets', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'shipping', status: 'ready_for_pickup' },
    }));
    seedReadyAsset(db, 'order_external_with_assets', 'ready_asset');
    const storagePath = db.value('orders/order_external_with_assets/assets/ready_asset').storagePath;
    storage.put(storagePath, Buffer.from('jpeg'));

    const input = { confirmed: true as const, note: 'Consegnato dal corriere esterno', notifyCustomer: true };
    const [first, duplicate] = await Promise.all([
      service.recordOutsidePlatformDelivery('order_external_with_assets', 'admin@example.com', input),
      service.recordOutsidePlatformDelivery('order_external_with_assets', 'admin@example.com', input),
    ]);

    expect([first.idempotentReplay, duplicate.idempotentReplay].sort()).toEqual([false, true]);
    expect(first.notification).toEqual({ sent: true, skipped: false });
    expect(duplicate.notification).toBeNull();
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(storage.metadataUpdates).toEqual([{
      path: storagePath,
      metadata: { customTime: now.toDate().toISOString() },
    }]);
    expect(db.value('orders/order_external_with_assets').fulfillment.history).toHaveLength(1);
    expect(db.value('orders/order_external_with_assets').notifications.delivered.status).toBe('sent');
    expect(mail.send.mock.calls[0][2]).toContain('consegnato fuori dal flusso dello shop');
  });

  it('rejects unpaid, cancelled and already platform-delivered orders', async () => {
    const { db, service } = createService();
    db.seed('orders/order_external_unpaid', baseOrder());
    db.seed('orders/order_external_deferred', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      quoteFingerprint: 'confirmed-quote',
      payment: {
        method: 'pay_on_delivery',
        status: 'deferred',
        deferredAuthorization: {
          authorizedAt: Timestamp.now(),
          by: 'admin@example.com',
          note: 'Pagamento alla consegna',
          amountCents: 1000,
          quoteFingerprint: 'confirmed-quote',
        },
      },
    }));
    db.seed('orders/order_external_cancelled', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'cancelled' },
    }));
    db.seed('orders/order_external_platform_delivered', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'delivered' },
    }));
    const input = { confirmed: true as const, note: 'Consegnato fuori piattaforma', notifyCustomer: false };

    await expect(service.recordOutsidePlatformDelivery('order_external_unpaid', 'admin@example.com', input))
      .rejects.toMatchObject({ status: 409, code: 'payment_required' });
    await expect(service.recordOutsidePlatformDelivery('order_external_deferred', 'admin@example.com', input))
      .rejects.toMatchObject({ status: 409, code: 'payment_required' });
    await expect(service.recordOutsidePlatformDelivery('order_external_cancelled', 'admin@example.com', input))
      .rejects.toMatchObject({ status: 409, code: 'terminal_order' });
    await expect(service.recordOutsidePlatformDelivery('order_external_platform_delivered', 'admin@example.com', input))
      .rejects.toMatchObject({ status: 409, code: 'terminal_order' });
    expect(db.value('orders/order_external_unpaid').fulfillment.status).toBe('draft');
    expect(db.value('orders/order_external_deferred').fulfillment.status).toBe('draft');
  });

  it('does not reveal another customer order', async () => {
    const { db, service } = createService();
    db.seed('orders/order_private', baseOrder({ ownerUid: 'someone_else' }));
    await expect(service.ownerOrder(identity, 'order_private')).rejects.toBeInstanceOf(
      PrintShopHttpError,
    );
    await expect(service.ownerOrder(identity, 'order_private')).rejects.toMatchObject({
      status: 404,
      code: 'order_not_found',
    });
  });
});

describe('PrintShopService privacy, quotas and abuse guardrails', () => {
  it('returns an allowlisted customer projection for create, list and detail', async () => {
    const { db, service } = createService();
    const created = await service.createDraft(identity, {}, 'projection-create-key');
    expect(created.ownerUid).toBeUndefined();
    expect(created.clienteId).toBeUndefined();
    expect(created.retention).toBeUndefined();

    const internal = db.value(`orders/${created.id}`);
    db.seed(`orders/${created.id}`, {
      ...internal,
      cashMovementId: 'cash-secret',
      retention: { status: 'scheduled', deleteAfter: Timestamp.now() },
      payment: {
        ...internal.payment,
        paypalOrderId: 'provider-secret',
        providerPayload: { secret: true },
      },
      fulfillment: {
        ...internal.fulfillment,
        laboratory: { laboratoryId: 'lab-secret', laboratoryName: 'Costo Lab' },
        history: [{ by: 'admin@example.com', note: 'nota interna' }],
        deliveryRecord: {
          source: 'outside_platform',
          note: 'Nota riservata della consegna',
          recordedBy: 'autore-riservato@example.com',
          audit: { correctionId: 'audit-riservato' },
        },
      },
      printShop: {
        ...internal.printShop,
        supplierCosts: [{ amountCents: 999 }],
        estimatedMarginCents: 1,
      },
    });
    seedReadyAsset(db, created.id, 'asset_projection', {
      storagePath: 'private/storage/path.jpg',
      sha256: 'private-sha',
      finalizeClaimToken: 'claim-secret',
    });

    const [listed] = await service.listOwnerOrders(identity);
    const detail = await service.ownerOrder(identity, created.id);
    for (const response of [listed, detail]) {
      const serialized = JSON.stringify(response);
      expect(serialized).not.toContain('cash-secret');
      expect(serialized).not.toContain('provider-secret');
      expect(serialized).not.toContain('lab-secret');
      expect(serialized).not.toContain('supplierCosts');
      expect(serialized).not.toContain('estimatedMargin');
      expect(serialized).not.toContain('nota interna');
      expect(serialized).not.toContain('Nota riservata della consegna');
      expect(serialized).not.toContain('autore-riservato@example.com');
      expect(serialized).not.toContain('audit-riservato');
      expect(serialized).not.toContain('ownerUid');
      expect(serialized).not.toContain('clienteId');
      expect(serialized).not.toContain('retention');
    }
    expect(listed.fulfillment).toMatchObject({ deliveredOutsideShop: true });
    expect(detail.fulfillment).toMatchObject({ deliveredOutsideShop: true });
    expect(JSON.stringify(detail)).not.toContain('private/storage');
    expect(JSON.stringify(detail)).not.toContain('private-sha');
    expect(JSON.stringify(detail)).not.toContain('claim-secret');
  });

  it('synchronizes checkout contact data into the CRM without overwriting external records', async () => {
    const { db, service } = createService();
    const created = await service.createDraft(identity, {}, 'crm-create-key');
    const clientId = db.value(`orders/${created.id}`).clienteId;
    await service.updateDraft(identity, created.id, {
      customer: { name: 'Mario De Rossi', phone: '+39 333 1234567' },
    });
    expect(db.value(`clienti/${clientId}`)).toMatchObject({
      nome: 'Mario',
      cognome: 'De Rossi',
      whatsapp: '+39 333 1234567',
      cellulare1: '+39 333 1234567',
    });

    db.seed('clienti/external_client', {
      source: 'booking',
      nome: 'Nome Curato',
      cognome: 'CRM',
      whatsapp: '+39000111',
    });
    db.seed('orders/external_order', baseOrder({ clienteId: 'external_client' }));
    await service.updateDraft(identity, 'external_order', {
      customer: { name: 'Nome Shop', phone: '+39000999' },
    });
    expect(db.value('clienti/external_client')).toMatchObject({
      nome: 'Nome Curato',
      cognome: 'CRM',
      whatsapp: '+39000111',
    });
  });

  it('neutralizes spreadsheet formulas in customer-controlled manifest filenames', async () => {
    const { db, service } = createService();
    db.seed('orders/order_csv', baseOrder({
      printShop: { ...baseOrder().printShop, items: [snapshotItem(['asset_csv'])] },
    }));
    seedReadyAsset(db, 'order_csv', 'asset_csv', {
      originalName: '  =HYPERLINK("https://evil.invalid","x").jpg',
    });
    const csv = await service.manifestCsv('order_csv');
    expect(csv).toContain("'  =HYPERLINK");
    expect(csv).not.toContain('"  =HYPERLINK');
  });

  it('creates a self-contained HTML manifest readable in a browser', async () => {
    const { db, service } = createService();
    db.seed('orders/order_html', baseOrder({
      totals: { subtotalCents: 12345, discountCents: 0, totalCents: 12345 },
      payment: { method: 'paypal', status: 'paid' },
      printShop: {
        ...baseOrder().printShop,
        assetCount: 1,
        copyCount: 3,
        items: [{
          ...snapshotItem(['asset_html']),
          assignments: [{ assetId: 'asset_html', copies: 3 }],
          copyCount: 3,
        }],
      },
    }));
    seedReadyAsset(db, 'order_html', 'asset_html', {
      originalName: '<foto & prova>.jpg',
      widthPx: 2400,
      heightPx: 3600,
    });
    const html = await service.manifestHtml('order_html');
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('Distinta di stampa');
    expect(html).toContain('Ordine ST-2026-TEST0001');
    expect(html).toContain('&lt;foto &amp; prova&gt;.jpg');
    expect(html).toContain('Formato');
    expect(html).toContain('Opaca');
    expect(html).toContain('Foto intera con bordo bianco');
    expect(html).toContain('class="copies">3</td>');
    expect(html).toContain('2400 × 3600 px');
    expect(html).not.toContain('Totale ordine');
    expect(html).not.toContain('123,45');
    expect(html).not.toContain('€');
    expect(html).not.toContain('<foto & prova>');

    expect(await service.adminOrders()).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'order_html',
        totals: { subtotalCents: 12345, discountCents: 0, totalCents: 12345 },
        payment: expect.objectContaining({ status: 'paid' }),
      }),
    ]));
  });

  it('hides admin-deleted orders while retaining paid financial records', async () => {
    const { db, service } = createService();
    db.seed('orders/order_admin_paid', baseOrder({
      payment: { method: 'paypal', status: 'paid', paypalCaptureId: 'CAPTURE-ADMIN' },
      fulfillment: { method: 'studio_pickup', status: 'submitted' },
    }));
    await expect(service.removeAdminOrder('order_admin_paid', 'admin@example.com'))
      .resolves.toEqual({ success: true, financialRecordRetained: true });
    expect(db.value('orders/order_admin_paid')).toMatchObject({
      payment: { status: 'paid', paypalCaptureId: 'CAPTURE-ADMIN' },
      adminVisibility: { hidden: true, financialRecordRetained: true },
    });
    expect(await service.adminOrders()).toEqual([]);
  });

  it('keeps the asset retryable when Storage deletion fails', async () => {
    const { db, storage, service } = createService();
    const path = 'print-orders/user_one/order_remove/asset/original.jpg';
    db.seed('orders/order_remove', baseOrder({
      printShop: {
        ...baseOrder().printShop,
        uploadQuota: { assetCount: 1, totalDeclaredBytes: 4, readyCount: 1, finalizingCount: 0 },
      },
    }));
    seedReadyAsset(db, 'order_remove', 'asset', {
      storagePath: path,
      declaredSizeBytes: 4,
      sizeBytes: 4,
    });
    storage.put(path, Buffer.from('jpeg'));
    storage.failDeletePaths.add(path);

    await expect(service.removeAsset(identity, 'order_remove', 'asset'))
      .rejects.toMatchObject({ code: 'asset_delete_failed', status: 503 });
    expect(storage.files.has(path)).toBe(true);
    expect(db.value('orders/order_remove/assets/asset').status).toBe('delete_failed');
    storage.failDeletePaths.delete(path);
    await expect(service.removeAsset(identity, 'order_remove', 'asset')).resolves.toEqual({
      quoteInvalidated: false,
    });
    expect(storage.files.has(path)).toBe(false);
    expect(db.value('orders/order_remove/assets/asset')).toBeUndefined();
    expect(db.value('orders/order_remove').printShop.uploadQuota.assetCount).toBe(0);
  });

  it('cancels and purges an unpaid owner draft idempotently but never deletes paid orders', async () => {
    const { db, storage, service } = createService();
    const path = 'print-orders/user_one/order_cancel/asset/original.jpg';
    db.seed('orders/order_cancel', baseOrder({
      printShop: {
        ...baseOrder().printShop,
        uploadQuota: { assetCount: 1, totalDeclaredBytes: 4, readyCount: 1, finalizingCount: 0 },
      },
    }));
    seedReadyAsset(db, 'order_cancel', 'asset', { storagePath: path });
    storage.put(path, Buffer.from('jpeg'));

    await expect(service.cancelOwnerDraft(identity, 'order_cancel')).resolves.toMatchObject({
      success: true,
      cancelled: true,
      idempotentReplay: false,
    });
    expect(storage.files.has(path)).toBe(false);
    expect(db.value('orders/order_cancel')).toMatchObject({
      payment: { status: 'expired' },
      fulfillment: { status: 'cancelled' },
      retention: { status: 'purged' },
    });
    await expect(service.cancelOwnerDraft(identity, 'order_cancel')).resolves.toMatchObject({
      idempotentReplay: true,
    });
    await expect(service.ownerOrder(identity, 'order_cancel')).rejects.toMatchObject({
      code: 'order_not_found',
      status: 404,
    });
    expect((await service.listOwnerOrders(identity)).map(order => order.id))
      .not.toContain('order_cancel');

    db.seed('orders/order_paid_delete', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'submitted' },
    }));
    await expect(service.cancelOwnerDraft(identity, 'order_paid_delete'))
      .rejects.toMatchObject({ code: 'paid_order_not_deletable', status: 409 });
  });

  it('enforces the durable 500-asset quota without rescanning asset documents per upload', async () => {
    const { db, service } = createService();
    db.seed('orders/order_500', baseOrder());
    for (let index = 0; index < 500; index++) {
      await service.prepareUpload(identity, 'order_500', {
        fileName: `photo-${index}.jpg`,
        contentType: 'image/jpeg',
        sizeBytes: 100,
      });
    }
    expect(db.countCollection('orders/order_500/assets')).toBe(500);
    await expect(service.prepareUpload(identity, 'order_500', {
      fileName: 'photo-over-limit.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 100,
    })).rejects.toMatchObject({ code: 'user_upload_quota_exceeded', status: 409 });
  });

  it('limits active drafts and aggregate UID upload usage across orders', async () => {
    const { db, service } = createService();
    for (let index = 0; index < 10; index++) {
      db.seed(`orders/active_${index}`, baseOrder({
        printShop: {
          ...baseOrder().printShop,
          uploadQuota: index === 0
            ? { assetCount: 500, totalDeclaredBytes: 50_000, readyCount: 0, finalizingCount: 0 }
            : { assetCount: 0, totalDeclaredBytes: 0, readyCount: 0, finalizingCount: 0 },
        },
      }));
    }
    await expect(service.createDraft(identity, {}, 'draft-over-limit'))
      .rejects.toMatchObject({ code: 'active_draft_limit', status: 409 });
    await expect(service.prepareUpload(identity, 'active_1', {
      fileName: 'over-account-limit.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 100,
    })).rejects.toMatchObject({ code: 'user_upload_quota_exceeded', status: 409 });
  });

  it('enforces the persistent per-UID finalization concurrency limit across orders', async () => {
    const { db, storage, service } = createService();
    for (let index = 0; index < 4; index++) {
      db.seed(`orders/finalizing_${index}`, baseOrder({
        printShop: {
          ...baseOrder().printShop,
          uploadQuota: { assetCount: 1, totalDeclaredBytes: 100, readyCount: 0, finalizingCount: 1 },
        },
      }));
    }
    const buffer = await jpeg({ r: 1, g: 2, b: 3 });
    db.seed('orders/finalizing_candidate', baseOrder({
      printShop: {
        ...baseOrder().printShop,
        uploadQuota: {
          assetCount: 1,
          totalDeclaredBytes: buffer.length,
          readyCount: 0,
          finalizingCount: 0,
        },
      },
    }));
    seedPreparedAsset(db, storage, 'finalizing_candidate', 'asset', buffer);
    await expect(service.finalizeUpload(identity, 'finalizing_candidate', 'asset'))
      .rejects.toMatchObject({ code: 'finalize_user_concurrency_limit', status: 429 });
    expect(db.value('orders/finalizing_candidate/assets/asset').status).toBe('prepared');
  });

  it('enforces a process-wide Sharp semaphore across different users', async () => {
    const previous = process.env.PRINT_SHOP_MAX_PROCESS_FINALIZATIONS;
    process.env.PRINT_SHOP_MAX_PROCESS_FINALIZATIONS = '2';
    try {
      const { db, storage, service } = createService();
      const buffer = await jpeg({ r: 80, g: 120, b: 160 });
      let downloads = 0;
      let releaseDownloads!: () => void;
      const gate = new Promise<void>(resolve => { releaseDownloads = resolve; });
      storage.onDownload = async () => {
        downloads++;
        await gate;
      };
      const identities = Array.from({ length: 3 }, (_, index) => ({
        uid: `semaphore_user_${index}`,
        email: `semaphore${index}@example.com`,
      }));
      identities.forEach((user, index) => {
        db.seed(`orders/semaphore_${index}`, baseOrder({
          ownerUid: user.uid,
          customer: { name: 'Cliente', email: user.email },
          emailCliente: user.email,
          printShop: {
            ...baseOrder().printShop,
            uploadQuota: {
              assetCount: 1,
              totalDeclaredBytes: buffer.length,
              readyCount: 0,
              finalizingCount: 0,
            },
          },
        }));
        seedPreparedAsset(db, storage, `semaphore_${index}`, 'asset', buffer, user.uid);
      });
      const first = service.finalizeUpload(identities[0], 'semaphore_0', 'asset');
      await vi.waitFor(() => expect(downloads).toBe(1));
      const second = service.finalizeUpload(identities[1], 'semaphore_1', 'asset');
      await vi.waitFor(() => expect(downloads).toBe(2));
      await expect(service.finalizeUpload(identities[2], 'semaphore_2', 'asset'))
        .rejects.toMatchObject({ code: 'finalize_busy', status: 429 });
      releaseDownloads();
      await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    } finally {
      if (previous === undefined) delete process.env.PRINT_SHOP_MAX_PROCESS_FINALIZATIONS;
      else process.env.PRINT_SHOP_MAX_PROCESS_FINALIZATIONS = previous;
    }
  });

  it('rejects decompression bombs above the configured pixel ceiling', async () => {
    const previous = process.env.PRINT_SHOP_MAX_IMAGE_PIXELS;
    process.env.PRINT_SHOP_MAX_IMAGE_PIXELS = '1000000';
    try {
      const { db, storage, service } = createService();
      const oversizedPixels = await sharp({
        create: {
          width: 1_100,
          height: 1_000,
          channels: 3,
          background: { r: 10, g: 20, b: 30 },
        },
      }).jpeg().toBuffer();
      db.seed('orders/order_pixel_limit', baseOrder({
        printShop: {
          ...baseOrder().printShop,
          uploadQuota: {
            assetCount: 1,
            totalDeclaredBytes: oversizedPixels.length,
            readyCount: 0,
            finalizingCount: 0,
          },
        },
      }));
      seedPreparedAsset(db, storage, 'order_pixel_limit', 'asset', oversizedPixels);
      await expect(service.finalizeUpload(identity, 'order_pixel_limit', 'asset'))
        .rejects.toMatchObject({ code: 'invalid_jpeg', status: 400 });
      expect(db.value('orders/order_pixel_limit/assets/asset').status).toBe('prepared');
    } finally {
      if (previous === undefined) delete process.env.PRINT_SHOP_MAX_IMAGE_PIXELS;
      else process.env.PRINT_SHOP_MAX_IMAGE_PIXELS = previous;
    }
  });

  it('fails closed when any active shop catalog product has invalid pricing', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);
    seedProduct(db, {
      ...product,
      id: 'invalid-price-product',
      sku: product.sku,
      printSpec: {
        ...product.printSpec,
        pricing: { model: 'tiered', tiers: [{ minQuantity: 1, unitPriceCents: -1 }] },
      },
    });
    await expect(service.publicCatalog()).rejects.toMatchObject({
      code: 'catalog_invalid',
      status: 503,
    });
  });

  it('esclude dal catalogo pubblico i vecchi SKU non più presenti nel listino laboratorio', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG[0];
    seedProduct(db, product);
    seedProduct(db, {
      ...product,
      id: 'legacy-unsupported-format',
      sku: 'PRINT-130X180',
      nome: 'Stampa 13×18 cm',
      printSpec: { ...product.printSpec, widthMm: 130, heightMm: 180 },
    });

    const catalog = await service.publicCatalog() as {
      catalogBuildVersion: number;
      catalogVersion: number;
      products: Array<{ sku: string }>;
    };

    expect(catalog.products.map(item => item.sku)).toEqual([product.sku]);
    expect(catalog.catalogBuildVersion).toBe(PRINT_SHOP_CATALOG_VERSION);
    expect(catalog.catalogVersion).toBe(product.catalogVersion);
  });

  it('updates catalog pricing with immutable SKU, contiguous tiers and version audit', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);
    const pricing = product.printSpec.pricing;
    if (pricing.model !== 'tiered') throw new Error('fixture tiered attesa');
    const updated = await service.updateAdminCatalogProduct(product.sku, {
      printSpec: {
        ...product.printSpec,
        pricing: {
          model: 'tiered',
          tiers: pricing.tiers.map((tier, index) => ({
            ...tier,
            unitPriceCents: tier.unitPriceCents + (index === 0 ? 1 : 0),
          })),
        },
      },
    }, 'admin@example.com');
    expect(updated.sku).toBe(product.sku);
    expect(updated.catalogVersion).toBe(product.catalogVersion + 1);
    expect((updated.printSpec.pricing as any).tiers[0].unitPriceCents)
      .toBe(pricing.tiers[0].unitPriceCents + 1);
    expect(db.value(`products/${product.id}`)).toMatchObject({
      sku: product.sku,
      updatedBy: 'admin@example.com',
      catalogVersion: product.catalogVersion + 1,
    });

    const badTiers = pricing.tiers.map(tier => ({ ...tier }));
    badTiers[1] = { ...badTiers[1], minQuantity: badTiers[1].minQuantity + 1 };
    await expect(service.updateAdminCatalogProduct(product.sku, {
      printSpec: {
        ...product.printSpec,
        pricing: { model: 'tiered', tiers: badTiers },
      },
    }, 'admin@example.com')).rejects.toMatchObject({
      code: 'catalog_validation_failed',
      status: 400,
    });

    await expect(service.updateAdminCatalogProduct(product.sku, {
      printSpec: {
        ...product.printSpec,
        finishes: ['matte'],
      },
    }, 'admin@example.com')).rejects.toMatchObject({
      code: 'catalog_validation_failed',
      status: 400,
    });

    await expect(service.updateAdminCatalogProduct(product.sku, {
      printSpec: {
        ...product.printSpec,
        fitModes: ['border'],
      },
    }, 'admin@example.com')).rejects.toMatchObject({
      code: 'catalog_validation_failed',
      status: 400,
    });
  });

});

describe('PrintShopService laboratory safety', () => {
  it('estimates missing historical costs from current settings without persisting or exposing them publicly', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);

    await service.updateAdminCatalogUnitCost(product.sku, 16, 'admin@example.com');
    expect(await service.adminCatalogUnitCost(product.sku)).toMatchObject({
      sku: product.sku,
      unitCostCents: 16,
    });
    expect(db.value(`products/${product.id}`)).not.toHaveProperty('unitCostCents');
    expect(db.value(`products/${product.id}`)).not.toHaveProperty('costs');

    db.seed('orders/order_historical_cost', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      payment: { method: 'cash', status: 'paid', amountCents: 1000 },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
      printShop: { ...baseOrder().printShop, items: [snapshotItem(['old_asset'])], copyCount: 1 },
    }));
    const row = (await service.adminPrintShopFinancialReport())
      .find((entry) => entry.orderId === 'order_historical_cost');

    expect(row).toMatchObject({
      revenueCents: 1000,
      estimatedPrintCostCents: 16,
      unitCostBasis: 'current_settings',
      productionCostCents: 16,
      marginCents: 984,
      marginStatus: 'estimated',
    });
    expect(row?.missingReasons).toEqual([]);
    expect(db.value('printShopOrderFinancials/order_historical_cost')).toBeUndefined();
    const detail = await service.adminOrder('order_historical_cost');
    expect(detail.printShopFinancials).toMatchObject({
      estimatedPrintCostCents: 16, unitCostBasis: 'current_settings',
    });
    expect(db.value('printShopOrderFinancials/order_historical_cost')).toBeUndefined();
    expect(JSON.stringify(await service.ownerOrder(identity, 'order_historical_cost'))).not.toContain('unitCostCents');
  });

  it('multiplies current costs by copies, including packages, preserving known historical lines', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    const first = { ...snapshotItem(['old_asset']), copyCount: 100 };
    const second = { ...first, sku: 'PACKAGE-TEST', pricingModel: 'package', packageCount: 2, packageSize: 50 };
    db.seed(`printShopUnitCosts/${product.sku}`, { unitCostCents: 16 });
    db.seed('printShopUnitCosts/PACKAGE-TEST', { unitCostCents: 10 });
    db.seed('orders/cost_quantities', baseOrder({
      payment: { method: 'cash', status: 'paid', amountCents: 5000 },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
      printShop: { ...baseOrder().printShop, items: [first, second], copyCount: 200 },
    }));
    db.seed('printShopOrderFinancials/cost_quantities', {
      unitCostSnapshot: { complete: false, items: [
        { sku: product.sku, productName: 'Stampa', copyCount: 100, unitCostCents: 5, lineCostCents: 500 },
        { sku: 'PACKAGE-TEST', productName: 'Pacchetto', copyCount: 100, unitCostCents: null, lineCostCents: null },
      ], totalCostCents: null },
    });
    const before = db.value('printShopOrderFinancials/cost_quantities');
    expect((await service.adminPrintShopFinancialReport()).find(row => row.orderId === 'cost_quantities')).toMatchObject({
      estimatedPrintCostCents: 1500, unitCostBasis: 'current_settings', copyCount: 200,
      items: [
        { copyCount: 100, unitCostCents: 5, lineCostCents: 500 },
        { copyCount: 100, unitCostCents: 10, lineCostCents: 1000 },
      ],
    });
    expect(db.value('printShopOrderFinancials/cost_quantities')).toEqual(before);
  });

  it.each([null, 0, 16])('handles missing, zero and configured current unit cost %s for 100 copies', async (cost) => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    if (cost !== null) db.seed(`printShopUnitCosts/${product.sku}`, { unitCostCents: cost });
    db.seed('orders/cost_100', baseOrder({
      payment: { method: 'cash', status: 'paid', amountCents: 2500 },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
      printShop: { ...baseOrder().printShop, items: [{ ...snapshotItem(['photo']), copyCount: 100 }], copyCount: 100 },
    }));
    const row = (await service.adminPrintShopFinancialReport()).find(row => row.orderId === 'cost_100');
    expect(row?.estimatedPrintCostCents).toBe(cost === null ? null : cost * 100);
    expect(row?.marginCents).toBe(cost === null ? null : 2500 - cost * 100);
    expect(db.value('printShopOrderFinancials/cost_100')).toBeUndefined();
  });

  it('does not treat a missing PayPal fee as zero', async () => {
    const { db, service } = createService();
    const product = PRINT_SHOP_CATALOG.find(item => item.printSpec.pricing.model === 'tiered')!;
    seedProduct(db, product);
    const at = Timestamp.fromMillis(Date.UTC(2026, 10, 12));
    db.seed('orders/order_unknown_paypal_fee', baseOrder({
      totals: { subtotalCents: 1000, discountCents: 0, totalCents: 1000 },
      payment: { method: 'paypal', status: 'paid', amountCents: 1000 },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
    }));
    db.seed('printShopOrderFinancials/order_unknown_paypal_fee', {
      unitCostSnapshot: {
        version: 1, capturedAt: at, complete: true,
        items: [{ sku: product.sku, productName: product.nome, copyCount: 1, unitCostCents: 20, lineCostCents: 20 }],
        totalCostCents: 20,
      },
      paymentMethod: 'paypal',
      paypalFeeStatus: 'unknown',
    });

    const row = (await service.adminPrintShopFinancialReport())
      .find((entry) => entry.orderId === 'order_unknown_paypal_fee');
    expect(row).toMatchObject({
      estimatedPrintCostCents: 20,
      paypalFeeCents: null,
      marginCents: null,
      marginStatus: 'incomplete',
    });
    expect(row?.missingReasons).toContain('La commissione PayPal effettiva non è disponibile.');
  });

  it('records and updates laboratory costs in the financial cash ledger without duplicates', async () => {
    const { db, service } = createService();
    const at = Timestamp.fromMillis(Date.UTC(2026, 10, 12));
    db.seed('orders/order_lab_cost', baseOrder({
      totals: { subtotalCents: 2000, discountCents: 0, totalCents: 2000 },
      payment: { method: 'paypal', status: 'paid', paypalFeeCents: 50 },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
    }));
    db.seed('printShopOrderFinancials/order_lab_cost', {
      orderId: 'order_lab_cost',
      paymentMethod: 'paypal',
      paymentStatus: 'paid',
      paypalFeeStatus: 'known',
      paypalFeeCents: 50,
      unitCostSnapshot: {
        version: 1,
        capturedAt: at,
        complete: true,
        items: [{ sku: 'PRINT-10X15', productName: 'Stampa 10x15', copyCount: 10, unitCostCents: 50, lineCostCents: 500 }],
        totalCostCents: 500,
      },
    });
    db.seed('labShipments/shipment_cost', {
      sourceType: 'print_shop',
      orderId: 'order_lab_cost',
      labId: 'lab_cost',
      labNome: 'Laboratorio Test',
      status: 'da_inviare',
    });

    await service.setLabShipmentCost('order_lab_cost', 'shipment_cost', 6.5, 'admin@example.com');
    expect(db.countCollection('cashMovements')).toBe(1);
    const movementId = `print_lab_cost_${createHash('sha256').update('shipment_cost').digest('hex').slice(0, 32)}`;
    expect(db.value(`cashMovements/${movementId}`)).toMatchObject({
      tipo: 'uscita',
      categoria: 'Produzione stampe',
      importo: 6.5,
      origine: 'print_shop',
      orderId: 'order_lab_cost',
    });
    expect(db.value('orders/order_lab_cost').printShop).not.toHaveProperty('estimatedMarginCents');
    expect((await service.adminPrintShopFinancialReport()).find(row => row.orderId === 'order_lab_cost')).toMatchObject({
      estimatedPrintCostCents: 500,
      supplierCostCents: 650,
      supplierCostComplete: true,
      productionCostCents: 650,
      productionCostBasis: 'actual',
      marginCents: 1300,
    });

    await service.setLabShipmentCost('order_lab_cost', 'shipment_cost', 7, 'admin@example.com');
    expect(db.countCollection('cashMovements')).toBe(1);
    expect(db.value(`cashMovements/${movementId}`).importo).toBe(7);
    expect((await service.adminPrintShopFinancialReport()).find(row => row.orderId === 'order_lab_cost')).toMatchObject({
      supplierCostCents: 700,
      productionCostCents: 700,
      marginCents: 1250,
    });

    await service.setLabShipmentCost('order_lab_cost', 'shipment_cost', 0, 'admin@example.com');
    expect(db.countCollection('cashMovements')).toBe(0);
    expect((await service.adminPrintShopFinancialReport()).find(row => row.orderId === 'order_lab_cost')).toMatchObject({
      supplierCostCents: 0,
      productionCostCents: 0,
      marginCents: 1950,
    });
  });

  it('includes only assets referenced by the paid quote in archive and Drive transfer', async () => {
    const uploads: Array<{ name: string; body: Buffer }> = [];
    const drive = {
      findOrCreateLabParentFolder: vi.fn(async () => 'parent'),
      createShipmentFolder: vi.fn(async (_parent: string, _name: string, _metadata?: any) => ({
        folderId: 'folder',
        webViewLink: 'https://drive.test/folder',
      })),
      uploadStreamToDriveFolder: vi.fn(async (_folder: string, name: string, _mime: string, body: any) => {
        const chunks: Buffer[] = [];
        for await (const chunk of body) chunks.push(Buffer.from(chunk));
        const buffer = Buffer.concat(chunks);
        uploads.push({ name, body: buffer });
        return { fileId: `file_${uploads.length}`, size: buffer.length };
      }),
    };
    const { db, storage, service } = createService({ drive });
    db.seed('orders/order_lab_files', baseOrder({
      totals: { subtotalCents: 98765, discountCents: 0, totalCents: 98765 },
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
      printShop: {
        ...baseOrder().printShop,
        items: [snapshotItem(['asset_used'])],
        assetCount: 1,
        copyCount: 1,
      },
    }));
    seedReadyAsset(db, 'order_lab_files', 'asset_used');
    seedReadyAsset(db, 'order_lab_files', 'asset_unused');
    storage.put(
      db.value('orders/order_lab_files/assets/asset_used').storagePath,
      Buffer.from('used'),
    );
    storage.put(
      db.value('orders/order_lab_files/assets/asset_unused').storagePath,
      Buffer.from('unused'),
    );
    db.seed('labs/lab_files', {
      nome: 'Lab File',
      email: 'lab-files@example.com',
      attivo: true,
      dataProcessingAgreementStatus: 'signed',
      dataProcessingAgreementSignedAt: Timestamp.now(),
      dataProcessingAgreementReference: 'DPA-LAB-FILES',
    });
    db.seed('labShipments/shipment_files', {
      sourceType: 'print_shop',
      orderId: 'order_lab_files',
      labId: 'lab_files',
      files: [],
      status: 'da_inviare',
      expiryDays: 20,
      transfer: { status: 'pending', total: 1, transferred: 0, failed: [] },
    });

    const archive = await service.archiveData('order_lab_files');
    expect(archive.assets.map(asset => asset.id)).toEqual(['asset_used']);
    expect(archive.manifestJson).toEqual({
      order: {
        orderNumber: 'ST-2026-TEST0001',
        assetCount: 1,
        copyCount: 1,
      },
      rows: expect.arrayContaining([
        expect.objectContaining({
          orderNumber: 'ST-2026-TEST0001',
          sku: expect.any(String),
          assetId: 'asset_used',
          copies: 1,
        }),
      ]),
    });
    const archiveManifestJson = JSON.stringify(archive.manifestJson);
    expect(archiveManifestJson).not.toContain('customer');
    expect(archiveManifestJson).not.toContain('Mario Rossi');
    expect(archiveManifestJson).not.toContain(identity.email);
    expect(archiveManifestJson).not.toContain('totals');
    expect(archiveManifestJson).not.toContain('98765');
    expect(archiveManifestJson).not.toContain('payment');
    expect(archiveManifestJson).not.toContain('fulfillment');
    expect(archive.manifestHtml).toContain('Distinta di stampa');
    expect(archive.manifestHtml).not.toContain('987,65');
    expect(archive.manifestHtml).not.toContain('€');
    const adminOrder = await service.adminOrder('order_lab_files');
    expect(adminOrder).toMatchObject({
      totals: { subtotalCents: 98765, totalCents: 98765 },
      payment: { status: 'paid' },
    });
    await service.transferLabShipment('shipment_files');
    expect(drive.createShipmentFolder.mock.calls[0][1]).toBe('ST-2026-TEST0001');
    expect(drive.createShipmentFolder.mock.calls[0][2]).toMatchObject({
      deferPublicAccess: true,
    });
    expect(db.value('labShipments/shipment_files').expiresAt).toBeTruthy();
    expect(uploads).toHaveLength(2);
    const uploadedManifest = uploads.find(upload => upload.name.endsWith('-distinta.html'));
    expect(uploadedManifest).toBeDefined();
    expect(uploadedManifest!.body.toString('utf8')).toContain('Distinta di stampa');
    expect(uploadedManifest!.body.toString('utf8')).not.toContain('987,65');
    expect(uploadedManifest!.body.toString('utf8')).not.toContain('€');
    expect(uploads.some(upload => upload.name.includes('asset_used'))).toBe(true);
    expect(uploads.some(upload => upload.name.includes('asset_unused'))).toBe(false);
    expect(db.value('labShipments/shipment_files').files
      .filter((file: any) => file.kind === 'original')
      .map((file: any) => file.assetId)).toEqual(['asset_used']);
  });

  it('rejects laboratory actions for refunded or terminal orders', async () => {
    const drive = {
      findOrCreateLabParentFolder: vi.fn(),
      createShipmentFolder: vi.fn(),
      uploadStreamToDriveFolder: vi.fn(),
    };
    const { db, service } = createService({ drive });
    db.seed('orders/order_terminal', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'delivered' },
      printShop: { ...baseOrder().printShop, items: [snapshotItem(['asset_one'])] },
    }));
    await expect(
      service.createLabShipment('order_terminal', { labId: 'lab_one' }, 'admin@example.com'),
    ).rejects.toMatchObject({ code: 'lab_action_not_allowed', status: 409 });

    db.seed('orders/order_terminal', baseOrder({
      payment: { method: 'paypal', status: 'refunded' },
      fulfillment: { method: 'studio_pickup', status: 'cancelled' },
      printShop: { ...baseOrder().printShop, items: [snapshotItem(['asset_one'])] },
    }));
    db.seed('labShipments/shipment_terminal', {
      sourceType: 'print_shop',
      orderId: 'order_terminal',
      status: 'da_inviare',
      transfer: { status: 'pending', total: 1, transferred: 0, failed: [] },
    });
    await expect(service.transferLabShipment('shipment_terminal')).rejects.toMatchObject({
      code: 'payment_required',
      status: 409,
    });
    expect(drive.findOrCreateLabParentFolder).not.toHaveBeenCalled();
  });

  it('claims lab email delivery once and replays without duplicate messages', async () => {
    let releaseSend!: () => void;
    const sendGate = new Promise<void>(resolve => { releaseSend = resolve; });
    const send = vi.fn(async (..._args: any[]) => sendGate);
    const mail = {
      send,
      studio: vi.fn(async () => ({
        name: 'Image Studio',
        email: 'studio@example.com',
        phone: '+39000',
      })),
    };
    const drive = {
      shareShipmentFolderWithUser: vi.fn(async () => ({
        webViewLink: 'https://drive.test/send',
        permissionId: 'permission_send',
      })),
      revokeShipmentFolderPermission: vi.fn(async () => undefined),
    };
    const { db, service } = createService({ mail, drive });
    db.seed('orders/order_send', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
      printShop: {
        ...baseOrder().printShop,
        items: [snapshotItem(['asset_send'])],
        assetCount: 1,
      },
    }));
    db.seed('labs/lab_send', {
      nome: 'Lab Test',
      email: 'lab@example.com',
      attivo: true,
      dataProcessingAgreementStatus: 'signed',
      dataProcessingAgreementSignedAt: Timestamp.now(),
      dataProcessingAgreementReference: 'DPA-LAB-SEND',
    });
    db.seed('labShipments/shipment_send', {
      sourceType: 'print_shop',
      orderId: 'order_send',
      labId: 'lab_send',
      status: 'da_inviare',
      expiryDays: 20,
      shareableLink: 'https://drive.test/send',
      driveFolderId: 'folder_send',
      transfer: { status: 'completed', total: 1, transferred: 1, failed: [] },
    });

    const first = service.sendLabShipment(
      'order_send',
      'shipment_send',
      {},
      'admin@example.com',
    );
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await expect(service.sendLabShipment(
      'order_send',
      'shipment_send',
      {},
      'admin@example.com',
    )).rejects.toMatchObject({ code: 'send_running', status: 409 });
    releaseSend();
    await expect(first).resolves.toMatchObject({ idempotentReplay: false, status: 'inviato' });
    await expect(service.sendLabShipment(
      'order_send',
      'shipment_send',
      {},
      'admin@example.com',
    )).resolves.toMatchObject({ idempotentReplay: true, status: 'inviato' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.filter(call => call[0] === 'lab@example.com')).toHaveLength(1);
    expect(send.mock.calls.filter(call => call[0] === identity.email)).toHaveLength(1);
    expect(drive.shareShipmentFolderWithUser).toHaveBeenCalledWith(
      'folder_send',
      'lab@example.com',
    );
    expect(db.value('labShipments/shipment_send')).toMatchObject({
      drivePermissionId: 'permission_send',
      drivePermissionEmail: 'lab@example.com',
    });
    expect(db.value('orders/order_send').fulfillment.status).toBe('sent_to_laboratory');
  });

  it('never regresses a concurrently delivered order after the lab email is sent', async () => {
    let db!: FakeFirestore;
    const shareShipmentFolderWithUser = vi.fn(async () => ({
      webViewLink: 'https://drive.test/race',
      permissionId: 'permission_race',
    }));
    const send = vi.fn(async () => {
      const order = db.value('orders/order_race');
      db.seed('orders/order_race', {
        ...order,
        fulfillment: { ...order.fulfillment, status: 'delivered' },
      });
    });
    const created = createService({
      mail: {
        send,
        studio: vi.fn(async () => ({ name: 'Studio', email: 's@test', phone: '' })),
      },
      drive: {
        shareShipmentFolderWithUser,
        revokeShipmentFolderPermission: vi.fn(async () => undefined),
      },
    });
    db = created.db;
    db.seed('orders/order_race', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
      printShop: { ...baseOrder().printShop, items: [snapshotItem(['asset_race'])] },
    }));
    db.seed('labs/lab_race', {
      nome: 'Lab',
      email: 'lab@test',
      attivo: true,
      dataProcessingAgreementStatus: 'signed',
      dataProcessingAgreementSignedAt: Timestamp.now(),
      dataProcessingAgreementReference: 'DPA-LAB-RACE',
    });
    db.seed('labShipments/shipment_race', {
      sourceType: 'print_shop',
      orderId: 'order_race',
      labId: 'lab_race',
      status: 'da_inviare',
      expiryDays: 20,
      shareableLink: 'https://drive.test/race',
      driveFolderId: 'folder_race',
      drivePermissionId: 'permission_race',
      drivePermissionEmail: 'lab@test',
      transfer: { status: 'completed', total: 1, transferred: 1, failed: [] },
    });

    await created.service.sendLabShipment(
      'order_race',
      'shipment_race',
      {},
      'admin@example.com',
    );
    // Anche un permissionId persistito viene verificato: l'helper revoca
    // eventuali permessi `anyone`/reader obsoleti prima dell'email.
    expect(shareShipmentFolderWithUser).toHaveBeenCalledWith('folder_race', 'lab@test');
    expect(db.value('orders/order_race').fulfillment.status).toBe('delivered');
    expect(db.value('labShipments/shipment_race').sendState.orderAdvanceSkipped).toBe(true);
  });

  it('blocks print files until the laboratory DPA is explicitly signed', async () => {
    const { db, service } = createService();
    db.seed('orders/order_dpa', baseOrder({
      payment: { method: 'paypal', status: 'paid' },
      fulfillment: { method: 'studio_pickup', status: 'ready_to_print' },
      printShop: {
        ...baseOrder().printShop,
        items: [
          snapshotItem(['asset_dpa']),
          { ...snapshotItem(['asset_dpa']), sku: POLAROID_SKU },
        ],
      },
    }));
    db.seed('labs/lab_dpa', {
      nome: 'Lab senza accordo',
      email: 'lab@example.com',
      attivo: true,
      dataProcessingAgreementStatus: 'pending',
    });

    await expect(service.createLabShipment(
      'order_dpa',
      { labId: 'lab_dpa' },
      'admin@example.com',
    )).rejects.toMatchObject({ code: 'lab_dpa_required', status: 409 });

    db.seed('labs/lab_dpa', {
      nome: 'Lab con stato ma prova incompleta',
      email: 'lab@example.com',
      attivo: true,
      dataProcessingAgreementStatus: 'signed',
      dataProcessingAgreementReference: 'DPA-SENZA-DATA',
    });
    await expect(service.createLabShipment(
      'order_dpa',
      { labId: 'lab_dpa' },
      'admin@example.com',
    )).rejects.toMatchObject({ code: 'lab_dpa_required', status: 409 });

    db.seed('labs/lab_dpa', {
      nome: 'Lab con accordo completo',
      email: 'lab@example.com',
      attivo: true,
      dataProcessingAgreementStatus: 'signed',
      dataProcessingAgreementSignedAt: Timestamp.now(),
      dataProcessingAgreementReference: 'DPA-COMPLETO',
    });
    const created = await service.createLabShipment(
      'order_dpa',
      { labId: 'lab_dpa' },
      'admin@example.com',
    );
    expect(created).toMatchObject({ labId: 'lab_dpa', reused: false });
    expect(db.countCollection('labShipments')).toBe(1);
    expect(created.transfer.total).toBe(2);
  });
});
