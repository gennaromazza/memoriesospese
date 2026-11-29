import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { hasValidLabDpa } from '../lab-dpa.js';
import {
  PRINT_FINISH_OPTIONS,
  PRINT_FIT_OPTIONS,
  PRINT_SHOP_CATEGORIES,
  PRINT_SHOP_CATALOG_SKUS,
  POLAROID_SKU,
  POLAROID_FRAME,
  calculatePrintQuote,
  validateJpegUpload,
} from '@shared/print-shop-catalog';
import {
  PRINT_SHOP_ASSET_RETENTION_DAYS,
  PRINT_SHOP_CATALOG_VERSION,
  PRINT_SHOP_CURRENCY,
  PRINT_SHOP_MAX_JPEG_BYTES,
  PrintShopValidationError,
  hasPrintProductionPayment,
  type PrintShopManualPaymentMethod,
  type PrintOrderItemInput,
  type PrintOrderItemSnapshot,
  type PrintShopCatalogProduct,
  type PrintShopBillingDetails,
  type PrintShopDeliveryMethod,
  type PrintShopFulfillmentStatus,
  type PrintShopPostalAddress,
  type PrintShopQuote,
  type PrintShopQuoteInput,
  type PrintShopCouponInput,
  type PrintShopCouponDiscountType,
  type PrintShopCouponGraphic,
  type PrintShopGraphicPlacementId,
  type PrintShopGraphicTemplateId,
  type PrintShopPublicPromotion,
  type PrintShopOrderFinancialRecord,
  type PrintShopOrderFinancialItem,
  type PrintShopShippingConfig,
} from '@shared/print-shop-types';
import {
  PRINT_SHOP_LEGAL_MANIFEST,
  type PrintShopLegalManifest,
} from '../../shared/print-shop-legal.js';
import { normalizeEmail } from '../utils/normalize.js';
import { CommerceHttpError } from '../commerce/errors.js';
import { handleVerifiedBookingPayPalEvent } from '../booking/deposit-payments.js';
import {
  assertDocumentId,
  assertIdempotencyMatch,
  normalizeBillingDetails,
  normalizePostalAddress,
  normalizeRequiredEmail,
  normalizeShippingConfig as normalizeShippingConfigWith,
} from '../commerce/checkout-input.js';
import {
  centsToEuros,
  cleanText,
  createOrderNumber,
  hashId,
  splitCustomerName,
  stableStringify,
  timestampMillis,
} from '../commerce/text.js';
import { PrintOrderMail, newPrintRecovery, PRINT_REMINDER_DAY, recoverablePrintOrder } from './order-mail.js';
import {
  CUSTOMER_STATUS_NOTIFICATIONS, customerNotificationCopy, customerNotificationKey, customerNotificationEvent,
  type CustomerNotificationKind,
} from './customer-status-mail.js';
import {
  PayPalApiError,
  PayPalConfigurationError,
  PayPalOrdersClient,
  paypalRequestId,
  paypalValueToCents,
  type PayPalOrderResponse,
  type PayPalWebhookHeaders,
} from './paypal-orders.js';

export interface PrintShopIdentity {
  uid: string;
  email: string;
}

export interface PrintShopDriveAdapter {
  findDriveFilesInFolder?(
    folderId: string, fileName: string,
  ): Promise<Array<{ fileId: string; webViewLink?: string; size?: number }>>;
  findOrCreateLabParentFolder(): Promise<string>;
  createShipmentFolder(
    parentId: string,
    name: string,
    metadata?: {
      labShipmentId?: string;
      orderId?: string;
      expiresAt?: string;
      deferPublicAccess?: boolean;
    },
  ): Promise<{ folderId: string; webViewLink?: string }>;
  shareShipmentFolderWithUser?(
    folderId: string,
    emailAddress: string,
  ): Promise<{ webViewLink?: string; permissionId: string }>;
  revokeShipmentFolderPermission?(folderId: string, permissionId: string): Promise<void>;
  findShipmentFolderByShipmentId?(
    shipmentId: string,
  ): Promise<{ folderId: string; webViewLink?: string } | null>;
  deleteDriveFile?(fileId: string): Promise<void>;
  uploadStreamToDriveFolder(
    folderId: string,
    fileName: string,
    mimeType: string,
    body: Readable,
  ): Promise<{ fileId: string; webViewLink?: string; size: number }>;
}

export interface PrintShopMailAdapter {
  send(
    to: string,
    subject: string,
    html: string,
    logInfo?: Record<string, unknown>,
  ): Promise<void>;
  studio(): Promise<{ name: string; email: string; phone: string; address?: string }>;
}

export interface PrintShopServiceDependencies {
  db: any;
  storage: any;
  paypal: PayPalOrdersClient;
  drive?: PrintShopDriveAdapter;
  mail?: PrintShopMailAdapter;
  now?: () => Timestamp;
  retentionDays?: number;
  maxJpegBytes?: number;
  siteUrl?: () => string;
}

/** Stessa classe usata dai moduli di vendita online: i controlli instanceof esistenti restano validi. */
export const PrintShopHttpError = CommerceHttpError;
export type PrintShopHttpError = CommerceHttpError;

export interface PrintShopManifestRow {
  orderNumber: string;
  sku: string;
  productName: string;
  widthMm: number;
  heightMm: number;
  finish: 'glossy' | 'matte';
  fitMode: 'border' | 'cover';
  assetId: string;
  fileName: string;
  copies: number;
  widthPx?: number;
  heightPx?: number;
  fileKind?: 'original' | 'composed';
}

export interface PrintShopCatalogAdminUpdate {
  nome?: string;
  descrizione?: string;
  categoria?: string;
  displayOrder?: number;
  attivo?: boolean;
  printSpec: PrintShopCatalogProduct['printSpec'];
}

const DEFAULT_PRINT_SHOP_SHIPPING: PrintShopShippingConfig = {
  enabled: false,
  priceCents: 0,
  estimatedMinDays: 2,
  estimatedMaxDays: 5,
};

function normalizeShippingConfig(value: any): PrintShopShippingConfig {
  return normalizeShippingConfigWith(value, DEFAULT_PRINT_SHOP_SHIPPING);
}

interface PrintShopSellerSnapshot {
  name: string;
  email: string;
  phone: string;
  fiscalAddress: {
    street: string;
    postalCode: string;
    city: string;
    province: string;
    country: 'IT';
  };
  vatNumber: string;
  fiscalCode: string;
}

interface CompletedCapture {
  captureId: string;
  paypalOrderId: string;
  amountCents: number;
  currency: string;
  status: string;
  customId?: string;
  invoiceId?: string;
  merchantId?: string;
  payerEmail?: string;
  paypalFeeCents?: number;
  raw?: unknown;
}

const MODIFIABLE_STATUSES = new Set(['draft', 'awaiting_payment']);
const PRINT_SHOP_CATEGORY_IDS = new Set(PRINT_SHOP_CATEGORIES.map(category => category.id));
const LAB_CREATE_STATUSES = new Set<PrintShopFulfillmentStatus>([
  'submitted',
  'files_check',
  'ready_to_print',
]);
const LAB_TRANSFER_STATUSES = new Set<PrintShopFulfillmentStatus>([
  ...LAB_CREATE_STATUSES,
  'sent_to_laboratory',
]);
const ADMIN_TRANSITIONS: Record<string, readonly PrintShopFulfillmentStatus[]> = {
  submitted: ['files_check', 'ready_to_print', 'cancelled'],
  files_check: ['ready_to_print', 'cancelled'],
  ready_to_print: ['sent_to_laboratory', 'printing', 'cancelled'],
  sent_to_laboratory: ['printing', 'ready_for_pickup', 'cancelled'],
  printing: ['ready_for_pickup', 'cancelled'],
  ready_for_pickup: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const PROMOTION_GRAPHIC_SIZES: Record<PrintShopGraphicPlacementId, readonly [number, number]> = {
  'instagram-organic-34': [1080, 1440],
  'instagram-organic-square': [1080, 1080],
  'meta-feed-45': [1080, 1350],
  'meta-feed-square': [1080, 1080],
  'stories-reels': [1080, 1920],
  'whatsapp-status': [1080, 1920],
  'whatsapp-channel-square': [1080, 1080],
  'whatsapp-channel-45': [1080, 1350],
};
const PROMOTION_GRAPHIC_TEMPLATES = new Set<PrintShopGraphicTemplateId>([
  'contact-sheet',
  'darkroom',
  'gallery-label',
  'field-notes',
]);
const MAX_PROMOTION_GRAPHIC_UPLOAD_BYTES = 4 * 1024 * 1024;

let processFinalizeSlotsInUse = 0;

export class PrintShopService {
  readonly orderMail: PrintOrderMail;
  private readonly now: () => Timestamp;
  private readonly retentionDays: number;
  private readonly maxJpegBytes: number;
  private readonly draftRetentionDays = positiveEnvInt('PRINT_SHOP_DRAFT_RETENTION_DAYS', 7, 1, 30);
  private readonly cancelledRetentionDays = positiveEnvInt(
    'PRINT_SHOP_CANCELLED_RETENTION_DAYS',
    30,
    1,
    90,
  );
  private readonly preparedRetentionHours = positiveEnvInt(
    'PRINT_SHOP_PREPARED_UPLOAD_RETENTION_HOURS',
    24,
    1,
    168,
  );
  private readonly paypalOrderTtlMinutes = positiveEnvInt(
    'PRINT_SHOP_PAYPAL_ORDER_TTL_MINUTES',
    180,
    15,
    1_440,
  );
  private readonly maxAssetsPerOrder = positiveEnvInt(
    'PRINT_SHOP_MAX_ASSETS_PER_ORDER',
    500,
    50,
    2_000,
  );
  private readonly maxDeclaredBytesPerOrder = positiveEnvInt(
    'PRINT_SHOP_MAX_DECLARED_BYTES_PER_ORDER',
    2_147_483_648,
    100_000_000,
    20_000_000_000,
  );
  private readonly maxConcurrentFinalizations = positiveEnvInt(
    'PRINT_SHOP_MAX_CONCURRENT_FINALIZATIONS',
    4,
    1,
    20,
  );
  private readonly maxConcurrentFinalizationsPerUid = positiveEnvInt(
    'PRINT_SHOP_MAX_CONCURRENT_FINALIZATIONS_PER_UID',
    4,
    1,
    10,
  );
  private readonly maxProcessFinalizations = positiveEnvInt(
    'PRINT_SHOP_MAX_PROCESS_FINALIZATIONS',
    2,
    1,
    8,
  );
  private readonly maxImagePixels = positiveEnvInt(
    'PRINT_SHOP_MAX_IMAGE_PIXELS',
    80_000_000,
    1_000_000,
    200_000_000,
  );
  private readonly maxActiveDraftsPerUid = positiveEnvInt(
    'PRINT_SHOP_MAX_ACTIVE_DRAFTS_PER_UID',
    10,
    1,
    30,
  );
  private readonly maxAssetsPerUid = positiveEnvInt(
    'PRINT_SHOP_MAX_ASSETS_PER_UID',
    500,
    50,
    2_000,
  );
  private readonly maxDeclaredBytesPerUid = positiveEnvInt(
    'PRINT_SHOP_MAX_DECLARED_BYTES_PER_UID',
    2_147_483_648,
    100_000_000,
    20_000_000_000,
  );
  private lifecycleCheckCache?: { checkedAt: number; configured: boolean; bucket?: string };

  constructor(private readonly deps: PrintShopServiceDependencies) {
    this.now = deps.now || (() => Timestamp.now());
    this.orderMail = new PrintOrderMail({
      ...deps, now: this.now,
      siteUrl: deps.siteUrl || (() => {
        if (!process.env.SITE_URL) throw new Error('URL sito non configurato');
        return process.env.SITE_URL;
      }),
    });
    this.retentionDays = deps.retentionDays || PRINT_SHOP_ASSET_RETENTION_DAYS;
    this.maxJpegBytes = deps.maxJpegBytes || PRINT_SHOP_MAX_JPEG_BYTES;
  }

  paypalConfig() {
    return {
      ...this.deps.paypal.publicConfig(),
      currency: PRINT_SHOP_CURRENCY,
    };
  }

  async retentionConfiguration(): Promise<{
    configured: boolean;
    bucket?: string;
    daysSinceCustomTime: number;
    prefix: string;
  }> {
    const status = await this.checkGcsLifecycleConfiguration(true);
    return {
      ...status,
      daysSinceCustomTime: this.retentionDays,
      prefix: 'print-orders/',
    };
  }

  async publicCatalog(): Promise<Record<string, unknown>> {
    const [catalog, shipping] = await Promise.all([
      this.loadCatalog(),
      this.shippingConfiguration(),
    ]);
    const categoryIds = new Set(catalog.map(product => product.categoria));
    const categories = PRINT_SHOP_CATEGORIES
      .filter(category => categoryIds.has(category.id))
      .map(category => ({ ...category }));
    const version = catalog.reduce(
      (max, product) => Math.max(max, product.catalogVersion || 1),
      1,
    );
    return {
      currency: PRINT_SHOP_CURRENCY,
      // Distinct from catalogVersion (which comes from Firestore products):
      // release checks can now tell old deployed code from unseeded data.
      catalogBuildVersion: PRINT_SHOP_CATALOG_VERSION,
      catalogVersion: version,
      categories,
      finishOptions: PRINT_FINISH_OPTIONS,
      fitOptions: PRINT_FIT_OPTIONS,
      shipping,
      products: catalog.map(product => ({
        id: product.id,
        nome: product.nome,
        descrizione: product.descrizione,
        prezzo: product.prezzo,
        sconto: product.sconto,
        prezzoFinale: product.prezzoFinale,
        numeroFoto: product.numeroFoto,
        categoria: product.categoria,
        attivo: true,
        immagini: product.immagini || [],
        displayOrder: product.displayOrder,
        sku: product.sku,
        salesChannels: ['print_shop'],
        currency: product.currency,
        catalogVersion: product.catalogVersion,
        printSpec: product.printSpec,
      })),
    };
  }

  async shippingConfiguration(): Promise<PrintShopShippingConfig> {
    const doc = await this.deps.db.collection('settings').doc('printShop').get();
    const value = doc.exists ? doc.data()?.shipping : undefined;
    return normalizeShippingConfig(value);
  }

  async updateShippingConfiguration(
    input: PrintShopShippingConfig,
    adminEmail: string,
  ): Promise<PrintShopShippingConfig> {
    if (
      typeof input.enabled !== 'boolean' ||
      !Number.isSafeInteger(input.priceCents) || input.priceCents < 0 || input.priceCents > 100_000_000 ||
      !Number.isSafeInteger(input.estimatedMinDays) || input.estimatedMinDays < 1 || input.estimatedMinDays > 60 ||
      !Number.isSafeInteger(input.estimatedMaxDays) || input.estimatedMaxDays < input.estimatedMinDays || input.estimatedMaxDays > 90
    ) {
      throw new PrintShopHttpError(
        400,
        'invalid_shipping_configuration',
        'La configurazione della spedizione non è valida',
      );
    }
    const shipping = { ...input };
    const now = this.now();
    await this.deps.db.collection('settings').doc('printShop').set({
      shipping,
      updatedAt: now,
      updatedBy: normalizeRequiredEmail(adminEmail),
    }, { merge: true });
    return shipping;
  }

  async adminPrintShopCoupons(): Promise<Record<string, unknown>[]> {
    const snapshot = await this.deps.db.collection('printShopCoupons').get();
    const coupons = await Promise.all(snapshot.docs.map(async (doc: any) => {
      const data = doc.data();
      const reservations = await this.deps.db.collection('printShopCouponRedemptions')
        .where('couponId', '==', doc.id).get();
      const reservedCount = reservations.docs.filter((entry: any) =>
        entry.data()?.state === 'reserved' &&
        timestampMillis(entry.data()?.expiresAt) > this.now().toMillis(),
      ).length;
      return couponForAdmin(doc.id, { ...data, reservedCount });
    }));
    return coupons.sort((a: any, b: any) => String(a.code).localeCompare(String(b.code)));
  }

  async publicPrintShopPromotions(): Promise<PrintShopPublicPromotion[]> {
    const nowMillis = this.now().toMillis();
    const candidates = (await this.adminPrintShopCoupons()).filter((coupon) => {
      const startsAt = Date.parse(String(coupon.startsAt || ''));
      const endsAt = Date.parse(String(coupon.endsAt || ''));
      return coupon.showOnPromotionsPage === true &&
        coupon.active === true &&
        Number.isFinite(startsAt) &&
        Number.isFinite(endsAt) &&
        startsAt <= nowMillis &&
        endsAt >= nowMillis &&
        coupon.remainingUses !== 0;
    });
    if (candidates.length === 0) return [];

    const selectedSkus = new Set(
      candidates.flatMap((coupon) => couponScope(coupon) === 'selected' ? couponEligibleSkus(coupon) : []),
    );
    const catalog = selectedSkus.size > 0 ? await this.loadCatalog() : [];

    return candidates.flatMap((coupon): PrintShopPublicPromotion[] => {
      const scope = couponScope(coupon);
      const eligibleFormats = scope === 'selected'
        ? couponEligibleSkus(coupon).flatMap((sku) => {
            const product = catalog.find((candidate) => candidate.sku === sku);
            return product ? [{ sku, name: product.nome }] : [];
          })
        : [];
      if (scope === 'selected' && eligibleFormats.length === 0) return [];
      if (
        coupon.discountType !== 'percentage' &&
        coupon.discountType !== 'fixed' &&
        coupon.discountType !== 'fixed_total'
      ) return [];

      return [{
        code: String(coupon.code || ''),
        discountType: coupon.discountType,
        value: Number(coupon.value || 0),
        startsAt: String(coupon.startsAt || ''),
        endsAt: String(coupon.endsAt || ''),
        scope,
        eligibleFormats,
        minPrintQuantity: couponMinPrintQuantity(coupon),
        ...(isPublicPromotionGraphic(coupon.graphic) ? {
          graphic: {
            imageUrl: coupon.graphic.imageUrl,
            width: coupon.graphic.width,
            height: coupon.graphic.height,
            contentType: 'image/jpeg' as const,
          },
        } : {}),
      }];
    });
  }

  async saveAdminPrintShopCoupon(
    input: PrintShopCouponInput,
    adminEmail: string,
    couponId?: string,
  ): Promise<Record<string, unknown>> {
    const coupon = normalizeCouponInput(input);
    if (coupon.scope === 'selected') {
      const catalogSkus = new Set((await this.loadCatalog()).map(product => product.sku));
      if (coupon.eligibleSkus.some(sku => !catalogSkus.has(sku))) {
        throw new PrintShopHttpError(
          400,
          'invalid_coupon_formats',
          'Uno o più formati selezionati non sono più disponibili nello shop',
        );
      }
    }
    const collection = this.deps.db.collection('printShopCoupons');
    const ref = couponId ? collection.doc(couponId) : collection.doc();
    const now = this.now();
    const startsAt = Timestamp.fromMillis(Date.parse(coupon.startsAt));
    const endsAt = Timestamp.fromMillis(Date.parse(coupon.endsAt));
    const editor = normalizeRequiredEmail(adminEmail);
    let staleGraphicPath: string | undefined;

    await this.deps.db.runTransaction(async (transaction: any) => {
      const [existing, duplicates, reservations] = await Promise.all([
        transaction.get(ref),
        transaction.get(collection.where('normalizedCode', '==', coupon.code).limit(2)),
        transaction.get(
          this.deps.db.collection('printShopCouponRedemptions')
            .where('couponId', '==', ref.id),
        ),
      ]);
      if (couponId && !existing.exists) {
        throw new PrintShopHttpError(404, 'coupon_not_found', 'Coupon non trovato');
      }
      if (duplicates.docs.some((doc: any) => doc.id !== ref.id)) {
        throw new PrintShopHttpError(409, 'coupon_code_conflict', 'Questo codice coupon è già in uso');
      }
      const previous = existing.data() || {};
      const hasActiveReservations = reservations.docs.some((entry: any) =>
        entry.data()?.state === 'reserved' &&
        timestampMillis(entry.data()?.expiresAt) > now.toMillis(),
      );
      const termsChanged = existing.exists && (
        normalizeCouponCode(previous.normalizedCode || previous.code) !== coupon.code ||
        previous.discountType !== coupon.discountType ||
        Number(previous.value) !== coupon.value ||
        couponScope(previous) !== coupon.scope ||
        couponEligibleSkus(previous).join('|') !== coupon.eligibleSkus.join('|') ||
        couponMinPrintQuantity(previous) !== coupon.minPrintQuantity ||
        timestampMillis(previous.startsAt) !== Date.parse(coupon.startsAt) ||
        timestampMillis(previous.endsAt) !== Date.parse(coupon.endsAt) ||
        (previous.maxUses == null ? null : Number(previous.maxUses)) !== coupon.maxUses ||
        (previous.active === true) !== coupon.active
      );
      const artworkTermsChanged = Boolean(previous.graphic) && (
        normalizeCouponCode(previous.normalizedCode || previous.code) !== coupon.code ||
        previous.discountType !== coupon.discountType ||
        Number(previous.value) !== coupon.value ||
        couponScope(previous) !== coupon.scope ||
        couponEligibleSkus(previous).join('|') !== coupon.eligibleSkus.join('|') ||
        couponMinPrintQuantity(previous) !== coupon.minPrintQuantity ||
        timestampMillis(previous.startsAt) !== Date.parse(coupon.startsAt) ||
        timestampMillis(previous.endsAt) !== Date.parse(coupon.endsAt)
      );
      if (hasActiveReservations && termsChanged) {
        throw new PrintShopHttpError(
          409,
          'coupon_has_active_checkouts',
          'Questo coupon è in uso in un checkout aperto: attendi che il pagamento termini o scada prima di modificarlo',
        );
      }
      const value = {
        code: coupon.code,
        normalizedCode: coupon.code,
        discountType: coupon.discountType,
        value: coupon.value,
        scope: coupon.scope,
        eligibleSkus: coupon.eligibleSkus,
        minPrintQuantity: coupon.minPrintQuantity,
        startsAt,
        endsAt,
        maxUses: coupon.maxUses,
        usedCount: Number.isSafeInteger(previous.usedCount) ? previous.usedCount : 0,
        reservedCount: Number.isSafeInteger(previous.reservedCount) ? previous.reservedCount : 0,
        active: coupon.active,
        showOnPromotionsPage: coupon.showOnPromotionsPage,
        ...(existing.exists && previous.graphic && !artworkTermsChanged ? { graphic: previous.graphic } : {}),
        ...(existing.exists
          ? { createdAt: previous.createdAt || now }
          : { createdAt: now, createdBy: editor }),
        updatedAt: now,
        updatedBy: editor,
      };
      if (artworkTermsChanged && typeof previous.graphic?.storagePath === 'string') {
        staleGraphicPath = previous.graphic.storagePath;
      }
      transaction.set(ref, value);
    });

    const saved = await ref.get();
    if (staleGraphicPath) {
      await this.deps.storage.bucket().file(staleGraphicPath).delete({ ignoreNotFound: true }).catch(() => undefined);
    }
    return couponForAdmin(ref.id, saved.data());
  }

  async saveAdminCouponGraphic(
    couponId: string,
    input: {
      image: Buffer;
      templateId: PrintShopGraphicTemplateId;
      placementId: PrintShopGraphicPlacementId;
      width: number;
      height: number;
    },
    adminEmail: string,
  ): Promise<PrintShopCouponGraphic> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(couponId)) {
      throw new PrintShopHttpError(400, 'invalid_coupon_id', 'Identificativo coupon non valido');
    }
    const expectedSize = PROMOTION_GRAPHIC_SIZES[input.placementId];
    if (
      !expectedSize ||
      !PROMOTION_GRAPHIC_TEMPLATES.has(input.templateId) ||
      input.width !== expectedSize[0] ||
      input.height !== expectedSize[1]
    ) {
      throw new PrintShopHttpError(400, 'invalid_coupon_graphic_dimensions', 'Formato della grafica coupon non valido');
    }
    if (!Buffer.isBuffer(input.image) || input.image.length === 0) {
      throw new PrintShopHttpError(400, 'invalid_coupon_graphic', 'Immagine vuota o non valida');
    }
    if (input.image.length > MAX_PROMOTION_GRAPHIC_UPLOAD_BYTES) {
      throw new PrintShopHttpError(413, 'coupon_graphic_too_large', 'La grafica non può superare 4 MB');
    }

    let optimized: Buffer;
    try {
      const source = sharp(input.image, { limitInputPixels: 3_000_000 });
      if ((await source.metadata()).format !== 'jpeg') {
        throw new Error('Expected a JPEG source');
      }
      const result = await source
        .jpeg({ quality: 86, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      if (
        result.info.format !== 'jpeg' ||
        result.info.width !== input.width ||
        result.info.height !== input.height ||
        result.data.length === 0 ||
        result.data.length > MAX_PROMOTION_GRAPHIC_UPLOAD_BYTES
      ) {
        throw new Error('Invalid image');
      }
      optimized = result.data;
    } catch {
      throw new PrintShopHttpError(400, 'invalid_coupon_graphic', 'Immagine non valida o dimensioni diverse dal formato selezionato');
    }

    const couponRef = this.deps.db.collection('printShopCoupons').doc(couponId);
    const existing = await couponRef.get();
    if (!existing.exists) {
      throw new PrintShopHttpError(404, 'coupon_not_found', 'Coupon non trovato');
    }
    const previousPath = existing.data()?.graphic?.storagePath;
    const storagePath = `print-shop/promotions/${couponId}/${this.now().toMillis()}_${randomUUID()}.jpg`;
    const token = randomUUID();
    const bucket = this.deps.storage.bucket();
    await bucket.file(storagePath).save(optimized, {
      resumable: false,
      metadata: {
        contentType: 'image/jpeg',
        cacheControl: 'public, max-age=31536000, immutable',
        metadata: { firebaseStorageDownloadTokens: token },
      },
    });
    const graphic: PrintShopCouponGraphic = {
      templateId: input.templateId,
      placementId: input.placementId,
      width: input.width,
      height: input.height,
      contentType: 'image/jpeg',
      imageUrl: `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(bucket.name)}/o/${encodeURIComponent(storagePath)}?alt=media&token=${encodeURIComponent(token)}`,
      storagePath,
      updatedAt: this.now().toDate().toISOString(),
    };
    try {
      await couponRef.update({
        graphic,
        updatedAt: this.now(),
        updatedBy: normalizeRequiredEmail(adminEmail),
      });
    } catch (error) {
      await bucket.file(storagePath).delete({ ignoreNotFound: true }).catch(() => undefined);
      throw error;
    }
    if (typeof previousPath === 'string' && previousPath !== storagePath) {
      await bucket.file(previousPath).delete({ ignoreNotFound: true }).catch(() => undefined);
    }
    return graphic;
  }

  private async couponForQuote(
    rawCode: string | undefined,
    orderId: string,
    items: readonly PrintOrderItemSnapshot[],
    now: Timestamp,
  ): Promise<{ coupon?: PrintShopQuote['coupon']; couponId?: string }> {
    const code = normalizeCouponCode(rawCode);
    if (!code) return {};
    const snapshot = await this.deps.db.collection('printShopCoupons')
      .where('normalizedCode', '==', code).limit(1).get();
    const doc = snapshot.docs[0];
    if (!doc) throw new PrintShopHttpError(400, 'coupon_invalid', 'Il codice coupon non è valido');
    const value = doc.data();
    validateCouponUsable(value, now.toMillis());
    const scope = couponScope(value);
    const eligibleSkus = couponEligibleSkus(value);
    const eligibleSubtotalCents = couponEligibleSubtotal(value, items);
    const minPrintQuantity = couponMinPrintQuantity(value);
    const eligiblePrintQuantity = couponEligiblePrintQuantity(value, items);
    if (scope === 'selected' && eligibleSubtotalCents <= 0) {
      throw new PrintShopHttpError(
        409,
        'coupon_not_applicable',
        'Questo coupon non è applicabile ai formati presenti nel carrello',
      );
    }
    const totalPrintQuantity = couponEligiblePrintQuantity({ scope: 'all' }, items);
    if (value.discountType === 'fixed_total') {
      if (eligiblePrintQuantity !== minPrintQuantity || totalPrintQuantity !== minPrintQuantity) {
        throw new PrintShopHttpError(
          409,
          'coupon_exact_quantity_not_met',
          `Il prezzo pacchetto vale solo per esattamente ${minPrintQuantity} stampe totali, tutte nei formati inclusi. Nel carrello ci sono ${totalPrintQuantity} stampe, di cui ${eligiblePrintQuantity} idonee.`,
        );
      }
      if (eligibleSubtotalCents <= Number(value.value)) {
        throw new PrintShopHttpError(
          409,
          'coupon_no_savings',
          'Questo prezzo pacchetto non produce un risparmio sui formati presenti nel carrello.',
        );
      }
    } else if (eligiblePrintQuantity < minPrintQuantity) {
      const quantityScope = scope === 'selected' ? 'nei formati selezionati' : 'in totale';
      throw new PrintShopHttpError(
        409,
        'coupon_min_quantity_not_met',
        `Per applicare questo coupon servono almeno ${minPrintQuantity} copie ${quantityScope}. Nel carrello ne hai ${eligiblePrintQuantity}.`,
      );
    }
    const redemption = await this.deps.db.collection('printShopCouponRedemptions')
      .doc(orderId).get();
    const ownActiveReservation = redemption.exists &&
      redemption.data()?.couponId === doc.id &&
      redemption.data()?.state === 'reserved' &&
      timestampMillis(redemption.data()?.expiresAt) > now.toMillis();
    const activeReservations = await this.deps.db.collection('printShopCouponRedemptions')
      .where('couponId', '==', doc.id).get();
    const activeCount = activeReservations.docs.filter((entry: any) =>
      entry.data()?.state === 'reserved' &&
      timestampMillis(entry.data()?.expiresAt) > now.toMillis(),
    ).length;
    const maximum = value.maxUses == null ? null : Number(value.maxUses);
    if (
      maximum !== null &&
      Number(value.usedCount || 0) + activeCount >= maximum &&
      !ownActiveReservation
    ) {
      throw new PrintShopHttpError(409, 'coupon_exhausted', 'Il coupon ha raggiunto il limite massimo di utilizzi');
    }
    const discountType = value.discountType as PrintShopCouponDiscountType;
    const discountValue = Number(value.value);
    const discountCents = couponDiscountCents(
      { discountType, value: discountValue },
      eligibleSubtotalCents,
    );
    return {
      couponId: doc.id,
      coupon: {
        code: String(value.code),
        discountType,
        value: discountValue,
        discountCents,
        minPrintQuantity,
        scope,
        eligibleSkus,
      },
    };
  }

  private async reserveCouponForPayment(
    identity: PrintShopIdentity,
    orderId: string,
    fingerprint: string,
    now: Timestamp,
  ): Promise<void> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const redemptionRef = this.deps.db.collection('printShopCouponRedemptions').doc(orderId);
    await this.deps.db.runTransaction(async (transaction: any) => {
      const [orderDoc, redemptionDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(redemptionRef),
      ]);
      if (!orderDoc.exists || orderDoc.data()?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      const order = orderDoc.data();
      if (order.quoteFingerprint !== fingerprint) {
        throw new PrintShopHttpError(409, 'order_changed', 'L’ordine è cambiato durante il pagamento');
      }
      const applied = order.printShop?.coupon;
      const previous = redemptionDoc.exists ? redemptionDoc.data() : undefined;
      const previousCouponRef = previous?.state === 'reserved' && previous.couponId
        ? this.deps.db.collection('printShopCoupons').doc(previous.couponId)
        : undefined;
      const couponRef = applied?.id
        ? this.deps.db.collection('printShopCoupons').doc(applied.id)
        : undefined;
      const refs = [...new Map(
        [previousCouponRef, couponRef].filter(Boolean).map((ref: any) => [ref.id, ref]),
      ).values()] as any[];
      const [couponDocs, reservations] = await Promise.all([
        Promise.all(refs.map(ref => transaction.get(ref))),
        couponRef
          ? transaction.get(this.deps.db.collection('printShopCouponRedemptions')
              .where('couponId', '==', applied.id))
          : Promise.resolve({ docs: [] }),
      ]);
      const couponById = new Map(refs.map((ref, index) => [ref.id, couponDocs[index]]));
      const oldCoupon = previousCouponRef ? couponById.get(previousCouponRef.id) : undefined;
      const couponDoc = couponRef ? couponById.get(couponRef.id) : undefined;
      const sameActiveReservation = Boolean(
        previous?.state === 'reserved' &&
        previous.couponId === applied?.id &&
        previous.quoteFingerprint === fingerprint &&
        timestampMillis(previous.expiresAt) > now.toMillis(),
      );
      let activeCount = reservations.docs.filter((entry: any) =>
        entry.data()?.state === 'reserved' &&
        timestampMillis(entry.data()?.expiresAt) > now.toMillis(),
      ).length;
      if (sameActiveReservation) {
        validateCouponUsable(couponDoc?.data(), now.toMillis());
        assertCouponMatchesSnapshot(
          couponDoc.data(),
          applied,
          order,
        );
        const maximum = couponDoc.data()?.maxUses == null ? null : Number(couponDoc.data().maxUses);
        if (maximum !== null && Number(couponDoc.data()?.usedCount || 0) + activeCount > maximum) {
          throw new PrintShopHttpError(409, 'coupon_exhausted', 'Il coupon ha raggiunto il limite massimo di utilizzi');
        }
        return;
      }
      if (previous?.state === 'reserved' && previousCouponRef && oldCoupon?.exists) {
        transaction.update(previousCouponRef, {
          reservedCount: Math.max(0, Number(oldCoupon.data()?.reservedCount || 0) - 1),
          updatedAt: now,
        });
      }
      if (!applied) {
        if (redemptionDoc.exists) {
          transaction.set(redemptionRef, {
            ...previous,
            state: 'released',
            releasedAt: now,
            updatedAt: now,
          });
        }
        return;
      }
      if (!couponDoc?.exists) {
        throw new PrintShopHttpError(409, 'coupon_invalid', 'Il coupon non è più disponibile');
      }
      const coupon = couponDoc.data();
      validateCouponUsable(coupon, now.toMillis());
      assertCouponMatchesSnapshot(coupon, applied, order);
      if (
        previous?.state === 'reserved' &&
        previous.couponId === applied.id &&
        timestampMillis(previous.expiresAt) > now.toMillis()
      ) {
        activeCount = Math.max(0, activeCount - 1);
      }
      const maximum = coupon.maxUses == null ? null : Number(coupon.maxUses);
      if (maximum !== null && Number(coupon.usedCount || 0) + activeCount >= maximum) {
        throw new PrintShopHttpError(409, 'coupon_exhausted', 'Il coupon ha raggiunto il limite massimo di utilizzi');
      }
      transaction.update(couponRef, {
        reservedCount: activeCount + 1,
        updatedAt: now,
      });
      transaction.set(redemptionRef, {
        orderId,
        couponId: applied.id,
        code: applied.code,
        discountCents: applied.discountCents,
        quoteFingerprint: fingerprint,
        state: 'reserved',
        reservedAt: now,
        expiresAt: Timestamp.fromMillis(now.toMillis() + this.paypalOrderTtlMinutes * 60_000),
        updatedAt: now,
      });
    });
  }

  private async releaseCouponReservation(orderId: string, now = this.now()): Promise<void> {
    const redemptionRef = this.deps.db.collection('printShopCouponRedemptions').doc(orderId);
    await this.deps.db.runTransaction(async (transaction: any) => {
      const redemptionDoc = await transaction.get(redemptionRef);
      if (!redemptionDoc.exists || redemptionDoc.data()?.state !== 'reserved') return;
      const redemption = redemptionDoc.data();
      const couponRef = this.deps.db.collection('printShopCoupons').doc(redemption.couponId);
      const [couponDoc, reservations] = await Promise.all([
        transaction.get(couponRef),
        transaction.get(this.deps.db.collection('printShopCouponRedemptions')
          .where('couponId', '==', redemption.couponId)),
      ]);
      if (couponDoc.exists) {
        const activeCount = (reservations?.docs || []).filter((entry: any) =>
          entry.data()?.state === 'reserved' &&
          timestampMillis(entry.data()?.expiresAt) > now.toMillis(),
        ).length;
        const ownActive = timestampMillis(redemption.expiresAt) > now.toMillis() ? 1 : 0;
        transaction.update(couponRef, {
          reservedCount: Math.max(0, activeCount - ownActive),
          updatedAt: now,
        });
      }
      transaction.set(redemptionRef, {
        ...redemption,
        state: 'released',
        releasedAt: now,
        updatedAt: now,
      });
    });
  }

  async createDraft(
    identity: PrintShopIdentity,
    input: {
      customer?: { name?: string; phone?: string };
      customerNotes?: string;
    },
    idempotencyKey?: string,
  ): Promise<any> {
    const email = normalizeRequiredEmail(identity.email);
    const customerName = cleanText(input.customer?.name, 160) || email.split('@')[0];
    const phone = cleanText(input.customer?.phone, 40);
    const idempotency = this.idempotency(
      identity.uid,
      'create-order',
      idempotencyKey,
      input,
      'order',
    );
    const orderRef = idempotency
      ? this.deps.db.collection('orders').doc(idempotency.resourceId)
      : this.deps.db.collection('orders').doc();
    const orderNumber = createOrderNumber(orderRef.id, new Date());
    const customerQuery = await this.deps.db
      .collection('clienti')
      .where('email', '==', email)
      .limit(1)
      .get();
    const existingCustomer = customerQuery.empty ? undefined : customerQuery.docs[0];
    const customerRef = existingCustomer
      ? existingCustomer.ref
      : this.deps.db.collection('clienti').doc();
    const now = this.now();

    const orderData: any = {
      orderType: 'print_shop',
      source: 'print_shop',
      orderNumber,
      ownerUid: identity.uid,
      clienteId: customerRef.id,
      catalogVersion: 1,
      currency: PRINT_SHOP_CURRENCY,
      customer: { name: customerName, email, ...(phone ? { phone } : {}) },
      nomeCliente: customerName,
      emailCliente: email,
      ...(phone ? { telefonoCliente: phone, whatsappCliente: phone } : {}),
      products: [],
      prodotti: [],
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
        assetRetentionDays: this.retentionDays,
        lowResolutionAccepted: false,
        uploadQuota: {
          assetCount: 0,
          totalDeclaredBytes: 0,
          readyCount: 0,
          finalizingCount: 0,
        },
        ...(cleanText(input.customerNotes, 1000)
          ? { customerNotes: cleanText(input.customerNotes, 1000) }
          : {}),
      },
      printRecovery: newPrintRecovery(now, this.draftRetentionDays),
      printRecoveryDueAt: Timestamp.fromMillis(now.toMillis() + PRINT_REMINDER_DAY),
      retention: this.draftRetention(now, { printRecovery: newPrintRecovery(now, this.draftRetentionDays) }),
      createdAt: now,
      updatedAt: now,
    };

    let replay = false;
    await this.deps.db.runTransaction(async (transaction: any) => {
      if (idempotency) {
        const marker = await transaction.get(idempotency.ref);
        if (marker.exists) {
          assertIdempotencyMatch(marker.data(), idempotency.payloadHash);
          replay = true;
          return;
        }
      }
      const ownerOrders = await transaction.get(
        this.deps.db.collection('orders').where('ownerUid', '==', identity.uid),
      );
      const activeDrafts = ownerOrders.docs.filter((doc: any) => {
        const value = doc.data();
        return (
          value.orderType === 'print_shop' &&
          MODIFIABLE_STATUSES.has(value.fulfillment?.status || 'draft') &&
          value.retention?.status !== 'purged'
        );
      }).length;
      if (activeDrafts >= this.maxActiveDraftsPerUid) {
        throw new PrintShopHttpError(
          409,
          'active_draft_limit',
          'Hai già troppi ordini in preparazione: completa o elimina una bozza prima di crearne un’altra',
          { maxActiveDrafts: this.maxActiveDraftsPerUid },
        );
      }
      if (existingCustomer) {
        transaction.update(customerRef, {
          'sourceRefs.orderIds': FieldValue.arrayUnion(orderRef.id),
          'sourceRefs.userIds': FieldValue.arrayUnion(identity.uid),
          'lifecycle.lastInteractionAt': now,
          updatedAt: now,
        });
      } else {
        const names = splitCustomerName(customerName);
        transaction.set(customerRef, {
          nome: names.first,
          cognome: names.last,
          email,
          ...(phone ? { whatsapp: phone, cellulare1: phone } : {}),
          tags: ['print-shop'],
          source: 'print_shop',
          sourceRefs: {
            bookingIds: [],
            orderIds: [orderRef.id],
            galleryIds: [],
            userIds: [identity.uid],
          },
          lifecycle: {
            firstContactAt: now,
            lastInteractionAt: now,
            status: 'cliente',
          },
          financials: {
            totalRevenue: 0,
            outstandingBalance: 0,
            totalOrders: 0,
          },
          createdAt: now,
          updatedAt: now,
        });
      }
      transaction.set(orderRef, orderData);
      if (idempotency) {
        transaction.set(idempotency.ref, {
          uid: identity.uid,
          scope: idempotency.scope,
          keyHash: idempotency.keyHash,
          payloadHash: idempotency.payloadHash,
          resourceType: 'order',
          resourceId: orderRef.id,
          status: 'completed',
          createdAt: now,
          completedAt: now,
          expiresAt: Timestamp.fromMillis(now.toMillis() + 7 * 24 * 60 * 60 * 1000),
        });
      }
    });
    if (replay) {
      const replayDoc = await orderRef.get();
      if (!replayDoc.exists || replayDoc.data()?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(409, 'idempotency_incomplete', 'Richiesta precedente non completata');
      }
      return {
        ...publicOwnerOrder({ id: replayDoc.id, ...replayDoc.data() }),
        idempotentReplay: true,
      };
    }
    return publicOwnerOrder({ id: orderRef.id, ...orderData });
  }

  async listOwnerOrders(identity: PrintShopIdentity): Promise<any[]> {
    const snapshot = await this.deps.db
      .collection('orders')
      .where('ownerUid', '==', identity.uid)
      .get();
    return snapshot.docs
      .map((doc: any) => ({ id: doc.id, ...doc.data() }))
      .filter((order: any) =>
        order.orderType === 'print_shop' &&
        order.fulfillment?.cancellationReason !== 'customer_deleted_draft')
      .sort((a: any, b: any) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt))
      .map((order: any) => publicOwnerOrder(order));
  }

  async ownerOrder(identity: PrintShopIdentity, orderId: string): Promise<any> {
    const order = await this.requireOwnerOrder(identity, orderId);
    if (order.fulfillment?.cancellationReason === 'customer_deleted_draft') {
      throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
    }
    const assets = await this.listAssets(orderId);
    return publicOwnerOrder(order, assets);
  }

  async resumeOwnerOrder(identity: PrintShopIdentity, orderId: string): Promise<any> {
    const order = await this.requireOwnerOrder(identity, orderId);
    if (['paid', 'paid_action_required', 'deferred'].includes(order.payment?.status)) {
      return publicOwnerOrder(order);
    }
    if (!recoverablePrintOrder(order, this.now().toMillis())) {
      throw new PrintShopHttpError(410, 'draft_expired', 'Questo ordine non è più recuperabile');
    }
    const assets = await this.listAssets(orderId);
    for (const asset of assets.filter((value: any) => value.status === 'ready')) {
      if (!asset.storagePath || !(await this.deps.storage.bucket().file(asset.storagePath).exists())[0]) {
        throw new PrintShopHttpError(410, 'draft_expired', 'Le fotografie salvate non sono più disponibili');
      }
    }
    return publicOwnerOrder(order, assets);
  }

  async stopOwnerReminders(identity: PrintShopIdentity, orderId: string) {
    await this.requireOwnerOrder(identity, orderId);
    return { stopped: await this.orderMail.stop(identity, orderId) };
  }

  async ownerAssetPreview(
    identity: PrintShopIdentity,
    orderId: string,
    assetId: string,
  ): Promise<{ body: Buffer; contentType: string }> {
    await this.requireOwnerOrder(identity, orderId);
    const ref = this.deps.db.collection('orders').doc(orderId).collection('assets').doc(assetId);
    const doc = await ref.get();
    if (!doc.exists || doc.data()?.ownerUid !== identity.uid || doc.data()?.status !== 'ready') {
      throw new PrintShopHttpError(404, 'asset_not_found', 'Fotografia non trovata');
    }
    const path = doc.data()?.storagePath;
    if (!path) throw new PrintShopHttpError(404, 'asset_not_found', 'Fotografia non trovata');
    return this.privateAssetPreview(path);
  }

  async adminAssetPreview(
    orderId: string,
    assetId: string,
  ): Promise<{ body: Buffer; contentType: string }> {
    await this.requirePrintOrder(orderId);
    const ref = this.deps.db.collection('orders').doc(orderId).collection('assets').doc(assetId);
    const doc = await ref.get();
    if (!doc.exists || doc.data()?.status !== 'ready') {
      throw new PrintShopHttpError(404, 'asset_not_found', 'Fotografia non trovata');
    }
    const path = doc.data()?.storagePath;
    if (!path) throw new PrintShopHttpError(404, 'asset_not_found', 'Fotografia non trovata');
    return this.privateAssetPreview(path);
  }

  private async privateAssetPreview(path: string): Promise<{ body: Buffer; contentType: string }> {
    const source = this.deps.storage.bucket().file(path).createReadStream();
    const transformer = sharp().rotate().resize({
      width: 800,
      height: 800,
      fit: 'inside',
      withoutEnlargement: true,
    }).jpeg({ quality: 82 });
    source.on('error', (error: Error) => transformer.destroy(error));
    source.pipe(transformer);
    const chunks: Buffer[] = [];
    for await (const chunk of transformer as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
    return { body: Buffer.concat(chunks), contentType: 'image/jpeg' };
  }

  async cancelOwnerDraft(
    identity: PrintShopIdentity,
    orderId: string,
  ): Promise<{ success: true; cancelled: true; idempotentReplay: boolean }> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const now = this.now();
    let replay = false;
    let notifyCancellation = false;
    await this.deps.db.runTransaction(async (transaction: any) => {
      replay = false;
      notifyCancellation = false;
      const doc = await transaction.get(orderRef);
      if (
        !doc.exists ||
        doc.data()?.orderType !== 'print_shop' ||
        doc.data()?.ownerUid !== identity.uid
      ) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      const order = doc.data();
      if (
        order.fulfillment?.status === 'cancelled' &&
        ['expired', 'failed'].includes(order.payment?.status)
      ) {
        replay = true;
        return;
      }
      if (
        order.payment?.status === 'paid' ||
        order.payment?.status === 'paid_action_required' ||
        order.payment?.status === 'partially_refunded' ||
        order.payment?.status === 'refunded'
      ) {
        throw new PrintShopHttpError(
          409,
          'paid_order_not_deletable',
          'Un ordine pagato non può essere eliminato dal cliente',
        );
      }
      assertModifiable(order, now.toMillis(), { allowPendingPaypal: true });
      const redemptionRef = this.deps.db.collection('printShopCouponRedemptions').doc(orderId);
      const redemptionDoc = await transaction.get(redemptionRef);
      const redemption = redemptionDoc.exists ? redemptionDoc.data() : undefined;
      const couponRef = redemption?.state === 'reserved'
        ? this.deps.db.collection('printShopCoupons').doc(redemption.couponId)
        : undefined;
      const couponDoc = couponRef ? await transaction.get(couponRef) : undefined;
      const activeReservations = couponRef
        ? await transaction.get(this.deps.db.collection('printShopCouponRedemptions')
            .where('couponId', '==', redemption.couponId))
        : undefined;
      notifyCancellation = Boolean(order.legal?.termsAcceptedAt || order.printShop?.adminAcceptance);
      if (redemption?.state === 'reserved') {
        if (couponRef && couponDoc?.exists) {
          const activeCount = (activeReservations?.docs || []).filter((entry: any) =>
            entry.data()?.state === 'reserved' &&
            timestampMillis(entry.data()?.expiresAt) > now.toMillis(),
          ).length;
          const ownActive = timestampMillis(redemption.expiresAt) > now.toMillis() ? 1 : 0;
          transaction.update(couponRef, {
            reservedCount: Math.max(0, activeCount - ownActive),
            updatedAt: now,
          });
        }
        transaction.set(redemptionRef, {
          ...redemption,
          state: 'released',
          releasedAt: now,
          updatedAt: now,
        });
      }
      transaction.update(orderRef, {
        payment: {
          ...order.payment,
          method: 'paypal',
          status: 'expired',
          cancelledAt: now,
        },
        fulfillment: {
          ...order.fulfillment,
          method: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
          status: 'cancelled',
          cancelledAt: now,
          cancellationReason: 'customer_deleted_draft',
        },
        retention: {
          status: 'scheduled',
          reason: 'cancelled',
          assetRetentionDays: 0,
          deleteAfter: now,
        },
        stato: 'annullato',
        updatedAt: now,
      });
    });
    if (notifyCancellation) await this.sendCustomerNotificationBestEffort(orderId, 'cancelled');
    if (!replay) {
      await this.purgeExpiredAssets().catch(() => undefined);
    }
    return { success: true, cancelled: true, idempotentReplay: replay };
  }

  async updateDraft(
    identity: PrintShopIdentity,
    orderId: string,
    input: {
      customer?: { name?: string; phone?: string };
      customerNotes?: string;
      lowResolutionAccepted?: boolean;
      fulfillment?: {
        method: PrintShopDeliveryMethod;
        shippingAddress?: PrintShopPostalAddress;
      };
      billingDetails?: PrintShopBillingDetails;
    },
  ): Promise<any> {
    const order = await this.requireOwnerOrder(identity, orderId);
    assertModifiable(order, this.now().toMillis());
    const updateNow = this.now();
    const update: any = { updatedAt: updateNow, retention: this.draftRetention(updateNow, order) };
    if (input.customer) {
      const name = cleanText(input.customer.name, 160) || order.customer?.name;
      const phone = cleanText(input.customer.phone, 40);
      update.customer = {
        ...order.customer,
        ...(name ? { name } : {}),
        ...(phone ? { phone } : {}),
      };
      if (name) update.nomeCliente = name;
      if (phone) {
        update.telefonoCliente = phone;
        update.whatsappCliente = phone;
      }
    }
    if (input.customerNotes !== undefined) {
      update['printShop.customerNotes'] = cleanText(input.customerNotes, 1000) || '';
    }
    if (input.lowResolutionAccepted !== undefined) {
      update['printShop.lowResolutionAccepted'] = input.lowResolutionAccepted;
      update['printShop.lowResolutionAcceptedFingerprint'] = input.lowResolutionAccepted
        ? order.quoteFingerprint || ''
        : FieldValue.delete();
    }
    if (input.fulfillment) {
      const method = input.fulfillment.method;
      if (method === 'shipping') {
        const shipping = await this.shippingConfiguration();
        if (!shipping.enabled) {
          throw new PrintShopHttpError(409, 'shipping_disabled', 'La spedizione non è disponibile');
        }
        const shippingAddress = normalizePostalAddress(input.fulfillment.shippingAddress);
        const billingDetails = normalizeBillingDetails(input.billingDetails);
        update.fulfillment = {
          ...order.fulfillment,
          method,
          status: order.fulfillment?.status || 'draft',
          shippingAddress,
        };
        update.billingDetails = billingDetails;
      } else {
        update.fulfillment = {
          ...order.fulfillment,
          method: 'studio_pickup',
          status: order.fulfillment?.status || 'draft',
        };
        delete update.fulfillment.shippingAddress;
        update.billingDetails = FieldValue.delete();
      }
    }
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    await this.deps.db.runTransaction(async (transaction: any) => {
      const fresh = await transaction.get(orderRef);
      if (!fresh.exists || fresh.data()?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      assertModifiable(fresh.data(), updateNow.toMillis());
      if ((input.customer || input.fulfillment?.method === 'shipping') && fresh.data()?.clienteId) {
        const customerRef = this.deps.db.collection('clienti').doc(fresh.data().clienteId);
        const customerDoc = await transaction.get(customerRef);
        if (customerDoc.exists) {
          const stored = customerDoc.data();
          const shopManaged = stored.source === 'print_shop';
          const nextName = cleanText(input.customer?.name, 160);
          const nextPhone = cleanText(input.customer?.phone, 40);
          const crmUpdate: Record<string, unknown> = {
            'lifecycle.lastInteractionAt': updateNow,
            updatedAt: updateNow,
          };
          if (nextName && (shopManaged || !cleanText(`${stored.nome || ''} ${stored.cognome || ''}`, 160))) {
            const names = splitCustomerName(nextName);
            crmUpdate.nome = names.first;
            crmUpdate.cognome = names.last;
          }
          if (nextPhone && (shopManaged || (!stored.whatsapp && !stored.cellulare1))) {
            crmUpdate.whatsapp = nextPhone;
            crmUpdate.cellulare1 = nextPhone;
          }
          const billing = input.fulfillment?.method === 'shipping'
            ? update.billingDetails as PrintShopBillingDetails
            : undefined;
          if (billing) {
            const residence = billing.residenceAddress;
            const residenceStreet = `${residence.street} ${residence.houseNumber}`.trim();
            if (shopManaged || !stored.codiceFiscale) crmUpdate.codiceFiscale = billing.fiscalCode;
            if (shopManaged || !stored.indirizzo) crmUpdate.indirizzo = residenceStreet;
            if (shopManaged || !stored.cap) crmUpdate.cap = residence.postalCode;
            if (shopManaged || !stored.citta) crmUpdate.citta = residence.city;
            if (shopManaged || !stored.provincia) crmUpdate.provincia = residence.province;
            if (shopManaged || !stored.viaFiscale) crmUpdate.viaFiscale = residenceStreet;
            if (shopManaged || !stored.capFiscale) crmUpdate.capFiscale = residence.postalCode;
            if (shopManaged || !stored.cittaFiscale) crmUpdate.cittaFiscale = residence.city;
            if (shopManaged || !stored.provinciaFiscale) crmUpdate.provinciaFiscale = residence.province;
          }
          transaction.update(customerRef, crmUpdate);
        }
      }
      transaction.update(orderRef, update);
    });
    return this.ownerOrder(identity, orderId);
  }

  async quote(
    identity: PrintShopIdentity,
    orderId: string,
    input: PrintShopQuoteInput,
    options: { allowPendingPaypal?: boolean } = {},
  ): Promise<PrintShopQuote> {
    const order = await this.requireOwnerOrder(identity, orderId);
    assertModifiable(order, this.now().toMillis(), options);
    const catalog = await this.loadCatalog();
    const method = input.fulfillment?.method || order.fulfillment?.method || 'studio_pickup';
    const shipping = await this.shippingConfiguration();
    if (method === 'shipping' && !shipping.enabled) {
      throw new PrintShopHttpError(409, 'shipping_disabled', 'La spedizione non è disponibile');
    }
    let quote: PrintShopQuote;
    try {
      quote = calculatePrintQuote(input, catalog);
    } catch (error) {
      if (error instanceof PrintShopValidationError) {
        throw new PrintShopHttpError(400, 'invalid_quote', error.message, error.issues);
      }
      throw error;
    }
    const now = this.now();
    const applied = await this.couponForQuote(input.couponCode, orderId, quote.items, now);
    const assets = await this.requireReadyAssets(orderId, quote.items);
    const qualityWarnings = calculateQualityWarnings(quote.items, assets, catalog);
    const shippingCents = method === 'shipping' ? shipping.priceCents : 0;
    const discountCents = applied.coupon?.discountCents ?? 0;
    quote = {
      ...quote,
      ...(applied.coupon ? { coupon: applied.coupon } : {}),
      fulfillment: { method },
      totals: {
        ...quote.totals,
        discountCents,
        shippingCents,
        totalCents: Math.max(0, quote.totals.subtotalCents - discountCents) + shippingCents,
      },
      qualityWarnings,
    };
    await Promise.all(
      [...assets.values()].map(asset => {
        const warning = qualityWarnings
          .filter(candidate => candidate.assetId === asset.id)
          .sort((a, b) => a.effectiveDpi - b.effectiveDpi)[0];
        return asset.ref.update({
          qualityWarning: warning || FieldValue.delete(),
          updatedAt: this.now(),
        });
      }),
    );
    const fingerprint = quoteFingerprint(quote);
    const preserveLowResolutionAcceptance = Boolean(
      order.printShop?.lowResolutionAccepted === true &&
      order.printShop?.lowResolutionAcceptedFingerprint === fingerprint,
    );
    const prodotti = compatibilityProducts(quote.items);
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    await this.deps.db.runTransaction(async (transaction: any) => {
      const [freshOrder, ...freshAssets] = await Promise.all([
        transaction.get(orderRef),
        ...[...assets.values()].map(asset => transaction.get(asset.ref)),
      ]);
      if (!freshOrder.exists || freshOrder.data()?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      assertModifiable(freshOrder.data(), now.toMillis(), options);
      if (freshAssets.some(asset => !asset.exists || asset.data()?.status !== 'ready')) {
        throw new PrintShopHttpError(
          409,
          'asset_not_ready',
          'Una fotografia è cambiata durante il riepilogo: riprova',
        );
      }
      const freshData = freshOrder.data();
      const nextFulfillment: any = {
        ...freshData.fulfillment,
        method,
        status: 'draft',
      };
      if (method === 'studio_pickup') delete nextFulfillment.shippingAddress;
      const preservePendingPaypalOrder = Boolean(
        freshData.payment?.status === 'pending' &&
        freshData.payment?.paypalOrderId &&
        freshData.payment?.quoteFingerprint === fingerprint,
      );
      // Recalculating an unchanged checkout must preserve its payable state,
      // including retries of older orders left in draft by this recalculation.
      // A changed quote still invalidates the provider order and stays a draft.
      if (preservePendingPaypalOrder) nextFulfillment.status = 'awaiting_payment';
      transaction.update(orderRef, {
        catalogVersion: quote.catalogVersion,
        totals: quote.totals,
        totale: centsToEuros(quote.totals.totalCents),
        saldo: centsToEuros(quote.totals.totalCents),
        products: prodotti,
        prodotti,
        'printShop.items': quote.items,
        'printShop.requestedItems': input.items.map(item => ({
          ...item,
          assignments: item.assignments.map(assignment => ({ ...assignment })),
        })),
        'printShop.assetCount': quote.assetCount,
        'printShop.copyCount': quote.copyCount,
        'printShop.qualityWarnings': qualityWarnings,
        'printShop.coupon': applied.coupon
          ? { id: applied.couponId, ...applied.coupon }
          : FieldValue.delete(),
        'printShop.requestedCouponCode': applied.coupon?.code || FieldValue.delete(),
        'printShop.lowResolutionAccepted':
          qualityWarnings.length === 0 || preserveLowResolutionAcceptance,
        'printShop.lowResolutionAcceptedFingerprint':
          qualityWarnings.length > 0 && preserveLowResolutionAcceptance
            ? fingerprint
            : FieldValue.delete(),
        quoteFingerprint: fingerprint,
        'printShop.requestedFulfillmentMethod': method,
        fulfillment: nextFulfillment,
        payment: preservePendingPaypalOrder
          ? freshData.payment
          : { method: 'paypal', status: 'pending' },
        stato: 'bozza',
        retention: this.draftRetention(now, freshData),
        updatedAt: now,
      });
    });
    return { ...quote, quoteFingerprint: fingerprint };
  }

  async prepareUpload(
    identity: PrintShopIdentity,
    orderId: string,
    candidate: { fileName: string; contentType: string; sizeBytes: number },
    idempotencyKey?: string,
    uploadOrigin?: string,
  ): Promise<Record<string, unknown>> {
    const order = await this.requireOwnerOrder(identity, orderId);
    assertModifiable(order, this.now().toMillis());
    await this.ensureUploadQuota(orderId, identity.uid);
    const validation = validateJpegUpload(candidate, this.maxJpegBytes);
    if (!validation.valid) {
      throw new PrintShopHttpError(
        400,
        'invalid_jpeg',
        validation.issues.map(issue => issue.message).join(' '),
        validation.issues,
      );
    }
    const idempotency = this.idempotency(
      identity.uid,
      `prepare-upload:${orderId}`,
      idempotencyKey,
      candidate,
      'asset',
    );
    const assetRef = idempotency
      ? this.deps.db.collection('orders').doc(orderId).collection('assets').doc(idempotency.resourceId)
      : this.deps.db.collection('orders').doc(orderId).collection('assets').doc();
    const storagePath = `print-orders/${identity.uid}/${orderId}/${assetRef.id}/original.jpg`;
    const now = this.now();
    const assetData = {
      ownerUid: identity.uid,
      orderId,
      status: 'prepared',
      originalName: candidate.fileName.trim(),
      declaredContentType: 'image/jpeg',
      declaredSizeBytes: candidate.sizeBytes,
      storagePath,
      expiresAt: Timestamp.fromMillis(
        now.toMillis() + this.preparedRetentionHours * 60 * 60 * 1000,
      ),
      createdAt: now,
      updatedAt: now,
    };
    let replay = false;
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    await this.deps.db.runTransaction(async (transaction: any) => {
      const freshOrder = await transaction.get(orderRef);
      if (!freshOrder.exists || freshOrder.data()?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      assertModifiable(freshOrder.data(), now.toMillis());
      if (idempotency) {
        const marker = await transaction.get(idempotency.ref);
        if (marker.exists) {
          assertIdempotencyMatch(marker.data(), idempotency.payloadHash);
          replay = true;
          return;
        }
      }
      const ownerOrders = await transaction.get(
        this.deps.db.collection('orders').where('ownerUid', '==', identity.uid),
      );
      const ownerUsage = ownerOrders.docs.reduce(
        (usage: { assets: number; bytes: number }, doc: any) => {
          const value = doc.data();
          if (
            value.orderType !== 'print_shop' ||
            value.retention?.status === 'purged' ||
            !MODIFIABLE_STATUSES.has(value.fulfillment?.status || 'draft')
          ) {
            return usage;
          }
          usage.assets += Number(value.printShop?.uploadQuota?.assetCount || 0);
          usage.bytes += Number(value.printShop?.uploadQuota?.totalDeclaredBytes || 0);
          return usage;
        },
        { assets: 0, bytes: 0 },
      );
      if (
        ownerUsage.assets + 1 > this.maxAssetsPerUid ||
        ownerUsage.bytes + candidate.sizeBytes > this.maxDeclaredBytesPerUid
      ) {
        throw new PrintShopHttpError(
          409,
          'user_upload_quota_exceeded',
          'Hai raggiunto il limite complessivo di fotografie o spazio per gli ordini in preparazione',
          { maxAssets: this.maxAssetsPerUid, maxBytes: this.maxDeclaredBytesPerUid },
        );
      }
      const persistedQuota = freshOrder.data()?.printShop?.uploadQuota;
      const assetCount = Number.isSafeInteger(persistedQuota?.assetCount)
        ? persistedQuota.assetCount
        : 0;
      const totalDeclaredBytes = Number.isSafeInteger(persistedQuota?.totalDeclaredBytes)
        ? persistedQuota.totalDeclaredBytes
        : 0;
      if (
        assetCount + 1 > this.maxAssetsPerOrder ||
        totalDeclaredBytes + candidate.sizeBytes > this.maxDeclaredBytesPerOrder
      ) {
        throw new PrintShopHttpError(
          409,
          'upload_quota_exceeded',
          'Hai raggiunto il limite di fotografie o spazio per questo ordine',
          {
            maxAssets: this.maxAssetsPerOrder,
            maxBytes: this.maxDeclaredBytesPerOrder,
          },
        );
      }
      transaction.set(assetRef, assetData);
      transaction.update(orderRef, {
        retention: this.draftRetention(now, order),
        'printShop.uploadQuota': {
          assetCount: assetCount + 1,
          totalDeclaredBytes: totalDeclaredBytes + candidate.sizeBytes,
          readyCount: Number.isSafeInteger(persistedQuota?.readyCount)
            ? persistedQuota.readyCount
            : 0,
          finalizingCount: Number.isSafeInteger(persistedQuota?.finalizingCount)
            ? persistedQuota.finalizingCount
            : 0,
        },
        updatedAt: now,
      });
      if (idempotency) {
        transaction.set(idempotency.ref, {
          uid: identity.uid,
          scope: idempotency.scope,
          keyHash: idempotency.keyHash,
          payloadHash: idempotency.payloadHash,
          resourceType: 'asset',
          resourceId: assetRef.id,
          orderId,
          status: 'completed',
          createdAt: now,
          completedAt: now,
          expiresAt: Timestamp.fromMillis(now.toMillis() + 7 * 24 * 60 * 60 * 1000),
        });
      }
    });
    if (replay) {
      const replayDoc = await assetRef.get();
      if (!replayDoc.exists || replayDoc.data()?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(409, 'idempotency_incomplete', 'Richiesta precedente non completata');
      }
    }
    const [uploadUrl] = await this.deps.storage.bucket().file(storagePath).createResumableUpload({
      origin: uploadOrigin,
      metadata: {
        contentType: 'image/jpeg',
        cacheControl: 'private,max-age=0,no-store',
        metadata: {
          ownerUid: identity.uid,
          orderId,
          assetId: assetRef.id,
          originalFileName: candidate.fileName.trim(),
        },
      },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
    return {
      assetId: assetRef.id,
      storagePath,
      uploadUrl,
      contentType: 'image/jpeg',
      maxFileBytes: this.maxJpegBytes,
      requiredMetadata: {
        ownerUid: identity.uid,
        orderId,
        assetId: assetRef.id,
      },
      idempotentReplay: replay,
    };
  }

  async finalizeUpload(
    identity: PrintShopIdentity,
    orderId: string,
    assetId: string,
  ): Promise<any> {
    const order = await this.requireOwnerOrder(identity, orderId);
    assertModifiable(order, this.now().toMillis());
    await this.ensureUploadQuota(orderId, identity.uid);
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const assetRef = this.deps.db
      .collection('orders')
      .doc(orderId)
      .collection('assets')
      .doc(assetId);
    const claimedAt = this.now();
    const claimToken = hashId(
      `finalize:${identity.uid}:${orderId}:${assetId}:${claimedAt.toMillis()}:${Math.random()}`,
    );
    let asset: any;
    let readyReplay: any;
    await this.deps.db.runTransaction(async (transaction: any) => {
      const [freshOrder, freshAsset] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(assetRef),
      ]);
      if (
        !freshOrder.exists ||
        freshOrder.data()?.ownerUid !== identity.uid ||
        !freshAsset.exists ||
        freshAsset.data()?.ownerUid !== identity.uid
      ) {
        throw new PrintShopHttpError(404, 'asset_not_found', 'Fotografia non trovata');
      }
      assertModifiable(freshOrder.data(), claimedAt.toMillis());
      asset = freshAsset.data();
      if (asset.status === 'ready') {
        readyReplay = publicAsset({ id: assetId, ...asset });
        return;
      }
      const staleFinalize =
        asset.status === 'finalizing' &&
        timestampMillis(asset.finalizeClaimedAt) <= claimedAt.toMillis() - 15 * 60 * 1000;
      if (asset.status === 'finalizing' && !staleFinalize) {
        throw new PrintShopHttpError(409, 'finalize_running', 'Verifica del file già in corso');
      }
      if (asset.status !== 'prepared' && !staleFinalize) {
        throw new PrintShopHttpError(409, 'asset_not_prepared', 'Il file non è più finalizzabile');
      }
      if (timestampMillis(asset.expiresAt) <= claimedAt.toMillis()) {
        throw new PrintShopHttpError(409, 'upload_expired', 'Il tempo per completare il file è scaduto');
      }
      const persisted = freshOrder.data()?.printShop?.uploadQuota || {};
      const finalizingCount = Number.isSafeInteger(persisted.finalizingCount)
        ? persisted.finalizingCount
        : 0;
      const ownerOrders = await transaction.get(
        this.deps.db.collection('orders').where('ownerUid', '==', identity.uid),
      );
      const uidFinalizingCount = ownerOrders.docs.reduce(
        (total: number, doc: any) =>
          total + Number(doc.data()?.printShop?.uploadQuota?.finalizingCount || 0),
        0,
      );
      if (!staleFinalize && finalizingCount >= this.maxConcurrentFinalizations) {
        throw new PrintShopHttpError(
          429,
          'finalize_concurrency_limit',
          'Troppe fotografie in verifica contemporaneamente: attendi qualche secondo',
        );
      }
      if (!staleFinalize && uidFinalizingCount >= this.maxConcurrentFinalizationsPerUid) {
        throw new PrintShopHttpError(
          429,
          'finalize_user_concurrency_limit',
          'Troppe fotografie del tuo account sono in verifica: attendi qualche secondo',
        );
      }
      transaction.update(assetRef, {
        status: 'finalizing',
        finalizeClaimToken: claimToken,
        finalizeClaimedAt: claimedAt,
        updatedAt: claimedAt,
      });
      transaction.update(orderRef, {
        'printShop.uploadQuota': {
          assetCount: Number.isSafeInteger(persisted.assetCount)
            ? persisted.assetCount
            : 0,
          totalDeclaredBytes: Number.isSafeInteger(persisted.totalDeclaredBytes)
            ? persisted.totalDeclaredBytes
            : 0,
          readyCount: Number.isSafeInteger(persisted.readyCount)
            ? persisted.readyCount
            : 0,
          finalizingCount: staleFinalize ? finalizingCount : finalizingCount + 1,
        },
        updatedAt: claimedAt,
      });
    });
    if (readyReplay) return readyReplay;

    let buffer: Buffer;
    let sizeBytes: number;
    let contentType: string;
    let imageMetadata: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
    let perceptual: { hash: string; color: { r: number; g: number; b: number } };
    const releaseProcessSlot = tryAcquireFinalizeSlot(this.maxProcessFinalizations);
    if (!releaseProcessSlot) {
      const error = new PrintShopHttpError(
        429,
        'finalize_busy',
        'Il controllo delle fotografie è momentaneamente occupato: riprova tra pochi secondi',
      );
      await this.releaseFinalizeClaim(orderRef, assetRef, claimToken, error);
      throw error;
    }
    try {
      const file = this.deps.storage.bucket().file(asset.storagePath);
      const [exists] = await file.exists();
      if (!exists) {
        throw new PrintShopHttpError(
          409,
          'upload_incomplete',
          'Il caricamento non risulta completato',
        );
      }
      const [metadata] = await file.getMetadata();
      sizeBytes = Number(metadata.size || 0);
      contentType = String(metadata.contentType || '').toLowerCase();
      if (sizeBytes !== Number(asset.declaredSizeBytes)) {
        throw new PrintShopHttpError(
          400,
          'size_mismatch',
          'La dimensione del file caricato non corrisponde a quella dichiarata',
        );
      }
      if (contentType !== 'image/jpeg' || sizeBytes > this.maxJpegBytes || sizeBytes <= 0) {
        throw new PrintShopHttpError(400, 'invalid_jpeg', 'Il file caricato non è un JPG valido');
      }
      [buffer] = await file.download();
      const validation = validateJpegUpload(
        {
          fileName: asset.originalName,
          contentType,
          sizeBytes,
          firstBytes: buffer.subarray(0, 3),
        },
        this.maxJpegBytes,
      );
      const hasEndMarker =
        buffer.length >= 2 &&
        buffer[buffer.length - 2] === 0xff &&
        buffer[buffer.length - 1] === 0xd9;
      if (!validation.valid || !hasEndMarker) {
        throw new PrintShopHttpError(400, 'invalid_jpeg', 'Il contenuto non è un JPEG integro');
      }
      imageMetadata = await sharp(buffer, {
        failOn: 'error',
        limitInputPixels: this.maxImagePixels,
      }).metadata();
      if (imageMetadata.format !== 'jpeg' || !imageMetadata.width || !imageMetadata.height) {
        throw new PrintShopHttpError(400, 'invalid_jpeg', 'Il file non contiene una fotografia JPEG');
      }
      perceptual = await computePerceptualFingerprint(buffer, this.maxImagePixels);
    } catch (error) {
      await this.releaseFinalizeClaim(orderRef, assetRef, claimToken, error);
      if (error instanceof PrintShopHttpError) throw error;
      throw new PrintShopHttpError(400, 'invalid_jpeg', 'Il file JPEG è danneggiato');
    } finally {
      releaseProcessSlot();
    }
    const now = this.now();
    const update = {
      status: 'ready',
      contentType: 'image/jpeg',
      sizeBytes,
      widthPx: imageMetadata.width,
      heightPx: imageMetadata.height,
      sha256: createHash('sha256').update(buffer).digest('hex'),
      perceptualHash: perceptual.hash,
      perceptualColor: perceptual.color,
      expiresAt: FieldValue.delete(),
      finalizedAt: now,
      updatedAt: now,
    };
    let result: any;
    try {
      await this.deps.db.runTransaction(async (transaction: any) => {
        const [freshOrder, freshAsset] = await Promise.all([
          transaction.get(orderRef),
          transaction.get(assetRef),
        ]);
        if (!freshOrder.exists || !freshAsset.exists) {
          throw new PrintShopHttpError(404, 'asset_not_found', 'Fotografia non trovata');
        }
        assertModifiable(freshOrder.data(), now.toMillis());
        if (freshAsset.data()?.finalizeClaimToken !== claimToken) {
          throw new PrintShopHttpError(409, 'finalize_claim_lost', 'La verifica del file è stata interrotta');
        }
        const quota = freshOrder.data()?.printShop?.uploadQuota || {};
        transaction.update(assetRef, {
          ...update,
          finalizeClaimToken: FieldValue.delete(),
          finalizeClaimedAt: FieldValue.delete(),
        });
        transaction.update(orderRef, {
          retention: this.draftRetention(now, order),
          'printShop.uploadQuota': {
            assetCount: Number(quota.assetCount || 0),
            totalDeclaredBytes: Number(quota.totalDeclaredBytes || 0),
            readyCount: Number(quota.readyCount || 0) + 1,
            finalizingCount: Math.max(0, Number(quota.finalizingCount || 1) - 1),
          },
          updatedAt: now,
        });
        result = publicAsset({ id: assetId, ...asset, ...update });
      });
    } catch (error) {
      await this.releaseFinalizeClaim(orderRef, assetRef, claimToken, error);
      throw error;
    }
    return result;
  }

  async removeAsset(
    identity: PrintShopIdentity,
    orderId: string,
    assetId: string,
  ): Promise<{ quoteInvalidated: boolean }> {
    const order = await this.requireOwnerOrder(identity, orderId);
    assertModifiable(order, this.now().toMillis());
    let quoteInvalidated = Boolean(
      Array.isArray(order.printShop?.items) &&
      order.printShop.items.some((item: any) =>
        item.assignments?.some((assignment: any) => assignment.assetId === assetId),
      )
    );
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const assetRef = this.deps.db
      .collection('orders').doc(orderId)
      .collection('assets')
      .doc(assetId);
    const assetDoc = await assetRef.get();
    if (!assetDoc.exists || assetDoc.data()?.ownerUid !== identity.uid) {
      throw new PrintShopHttpError(404, 'asset_not_found', 'Fotografia non trovata');
    }
    const storagePath = assetDoc.data()?.storagePath;
    const now = this.now();
    const deleteClaimToken = hashId(
      `remove:${identity.uid}:${orderId}:${assetId}:${now.toMillis()}:${Math.random()}`,
    );
    await this.deps.db.runTransaction(async (transaction: any) => {
      const [freshOrder, freshAsset] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(assetRef),
      ]);
      if (
        !freshOrder.exists ||
        freshOrder.data()?.ownerUid !== identity.uid ||
        !freshAsset.exists ||
        freshAsset.data()?.ownerUid !== identity.uid
      ) {
        throw new PrintShopHttpError(404, 'asset_not_found', 'Fotografia non trovata');
      }
      assertModifiable(freshOrder.data(), now.toMillis());
      quoteInvalidated = Boolean(
        Array.isArray(freshOrder.data()?.printShop?.items) &&
        freshOrder.data().printShop.items.some((item: any) =>
          item.assignments?.some((assignment: any) => assignment.assetId === assetId),
        ),
      );
      const assetStatus = freshAsset.data()?.status;
      const recentDelete =
        assetStatus === 'deleting' &&
        timestampMillis(freshAsset.data()?.deleteClaimedAt) > now.toMillis() - 15 * 60 * 1000;
      if (recentDelete) {
        throw new PrintShopHttpError(409, 'asset_busy', 'Rimozione della fotografia già in corso');
      }
      if (!['prepared', 'ready', 'delete_failed', 'deleting'].includes(assetStatus)) {
        throw new PrintShopHttpError(409, 'asset_busy', 'La fotografia è in elaborazione');
      }
      if (quoteInvalidated) {
        transaction.update(orderRef, {
          products: [],
          prodotti: [],
          totals: { subtotalCents: 0, discountCents: 0, totalCents: 0 },
          totale: 0,
          saldo: 0,
          'printShop.items': [],
          'printShop.requestedItems': [],
          'printShop.assetCount': 0,
          'printShop.copyCount': 0,
          quoteFingerprint: FieldValue.delete(),
          payment: { method: 'paypal', status: 'pending' },
          fulfillment: {
            ...freshOrder.data()?.fulfillment,
            method: freshOrder.data()?.fulfillment?.method === 'shipping'
              ? 'shipping'
              : 'studio_pickup',
            status: 'draft',
          },
          stato: 'bozza',
          updatedAt: now,
        });
      }
      const quota = freshOrder.data()?.printShop?.uploadQuota;
      if (Number.isSafeInteger(quota?.assetCount) && !freshAsset.data()?.quotaReleasedAt) {
        transaction.update(orderRef, {
          'printShop.uploadQuota.assetCount': Math.max(0, quota.assetCount - 1),
          'printShop.uploadQuota.totalDeclaredBytes': Math.max(
            0,
            Number(quota.totalDeclaredBytes || 0) -
              Number(freshAsset.data()?.declaredSizeBytes || freshAsset.data()?.sizeBytes || 0),
          ),
          'printShop.uploadQuota.readyCount': Math.max(
            0,
            Number(quota.readyCount || 0) - (freshAsset.data()?.status === 'ready' ? 1 : 0),
          ),
          updatedAt: now,
        });
      }
      transaction.update(assetRef, {
        status: 'deleting',
        deleteClaimToken,
        deleteClaimedAt: now,
        quotaReleasedAt: freshAsset.data()?.quotaReleasedAt || now,
        updatedAt: now,
      });
    });
    try {
      if (storagePath) {
        await this.deps.storage
          .bucket()
          .file(storagePath)
          .delete({ ignoreNotFound: true });
      }
      await this.deps.db.runTransaction(async (transaction: any) => {
        const fresh = await transaction.get(assetRef);
        if (!fresh.exists || fresh.data()?.deleteClaimToken !== deleteClaimToken) return;
        transaction.delete(assetRef);
      });
    } catch (error: any) {
      await this.deps.db.runTransaction(async (transaction: any) => {
        const fresh = await transaction.get(assetRef);
        if (!fresh.exists || fresh.data()?.deleteClaimToken !== deleteClaimToken) return;
        transaction.update(assetRef, {
          status: 'delete_failed',
          deleteClaimToken: FieldValue.delete(),
          deleteClaimedAt: FieldValue.delete(),
          deleteLastError: String(error?.message || error).slice(0, 500),
          updatedAt: this.now(),
        });
      }).catch(() => undefined);
      throw new PrintShopHttpError(
        503,
        'asset_delete_failed',
        'La fotografia non è stata rimossa; puoi riprovare senza creare file orfani',
      );
    }
    return { quoteInvalidated };
  }

  async createPaypalOrder(
    identity: PrintShopIdentity,
    orderId: string,
    input: {
      termsAccepted: boolean;
      privacyAccepted: boolean;
      personalizedProductionAccepted: boolean;
      expectedQuoteFingerprint: string;
      expectedTotalCents: number;
    },
  ): Promise<Record<string, unknown>> {
    if (
      input.termsAccepted !== true ||
      input.privacyAccepted !== true ||
      input.personalizedProductionAccepted !== true
    ) {
      throw new PrintShopHttpError(
        400,
        'legal_acceptance_required',
        'Accetta condizioni di vendita, privacy e produzione personalizzata prima del pagamento',
      );
    }
    await this.assertLiveRetentionConfigured();
    let order = await this.requireOwnerOrder(identity, orderId);
    if (
      input.expectedQuoteFingerprint !== order.quoteFingerprint ||
      input.expectedTotalCents !== Number(order.totals?.totalCents)
    ) {
      throw new PrintShopHttpError(
        409,
        'quote_changed',
        'Il riepilogo o il prezzo sono cambiati: controlla e accetta nuovamente',
      );
    }
    assertModifiable(order, this.now().toMillis(), { allowPendingPaypal: true });
    const requestedItems = order.printShop?.requestedItems as PrintOrderItemInput[] | undefined;
    if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
      throw new PrintShopHttpError(
        409,
        'quote_required',
        'Calcola il riepilogo prima di procedere al pagamento',
      );
    }

    // Ricalcolo autorevole immediatamente prima di creare l'ordine PayPal.
    const quote = await this.quote(
      identity,
      orderId,
      {
        items: requestedItems,
        fulfillment: {
          method: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
        },
        ...(order.printShop?.coupon?.code ? { couponCode: order.printShop.coupon.code } : {}),
      },
      { allowPendingPaypal: true },
    );
    order = await this.requireOwnerOrder(identity, orderId);
    if (quote.totals.totalCents <= 0) {
      throw new PrintShopHttpError(409, 'empty_total', 'Il totale dell’ordine non è valido');
    }
    if (
      Array.isArray(order.printShop?.qualityWarnings) &&
      order.printShop.qualityWarnings.length > 0 &&
      (order.printShop?.lowResolutionAccepted !== true ||
        order.printShop?.lowResolutionAcceptedFingerprint !== order.quoteFingerprint)
    ) {
      throw new PrintShopHttpError(
        409,
        'low_resolution_confirmation_required',
        'Conferma di voler stampare le fotografie segnalate a bassa risoluzione',
        order.printShop.qualityWarnings,
      );
    }
    if (order.fulfillment?.method === 'shipping') {
      // Non basta nascondere PayPal nel browser: anche richieste costruite a mano
      // devono essere rifiutate finché dati di consegna e fiscali non sono completi.
      normalizePostalAddress(order.fulfillment?.shippingAddress);
      normalizeBillingDetails(order.billingDetails);
    }
    const fingerprint = quoteFingerprint(quote);
    if (
      input.expectedQuoteFingerprint !== fingerprint ||
      input.expectedTotalCents !== quote.totals.totalCents
    ) {
      throw new PrintShopHttpError(
        409,
        'quote_changed',
        'Il riepilogo o il prezzo sono cambiati: controlla e accetta nuovamente',
      );
    }
    const sellerSnapshot = await this.loadSellerSnapshot();
    const legalManifest = PRINT_SHOP_LEGAL_MANIFEST;
    const legalManifestHash = printShopLegalManifestHash(legalManifest);
    const sellerSnapshotHash = hashId(stableStringify(sellerSnapshot));
    const currentPaymentAttempt = Math.max(
      Number(order.printShop?.paypalAttempt || 0),
      Number(order.payment?.attempt || 0),
    );
    const existingLegalAcceptance = currentPaymentAttempt > 0
      ? await this.deps.db
          .collection('orders')
          .doc(orderId)
          .collection('legalAcceptances')
          .doc(hashId(
            `${fingerprint}:${legalManifestHash}:${sellerSnapshotHash}:${currentPaymentAttempt}`,
          ))
          .get()
      : undefined;
    const acceptance = existingLegalAcceptance?.exists
      ? existingLegalAcceptance.data()
      : undefined;
    const hasCompleteLegalProof = Boolean(
      order.legal?.termsAcceptedAt &&
      order.legal?.privacyAcceptedAt &&
      order.legal?.personalizedProductionAcceptedAt &&
      order.legal?.termsVersion === legalManifest.termsVersion &&
      order.legal?.privacyVersion === legalManifest.privacyVersion &&
      order.legal?.personalizedProductionVersion ===
        legalManifest.personalizedProductionVersion &&
      order.legal?.manifestVersion === legalManifest.schemaVersion &&
      order.legal?.manifestHash === legalManifestHash &&
      order.legal?.sellerSnapshotHash === sellerSnapshotHash &&
      order.legal?.quoteFingerprint === fingerprint &&
      Number(order.legal?.totalCents) === quote.totals.totalCents &&
      acceptance?.termsAccepted === true &&
      acceptance?.privacyAccepted === true &&
      acceptance?.personalizedProductionAccepted === true &&
      acceptance?.paymentAttempt === currentPaymentAttempt &&
      acceptance?.quoteFingerprint === fingerprint &&
      Number(acceptance?.totalCents) === quote.totals.totalCents &&
      acceptance?.manifestHash === legalManifestHash &&
      acceptance?.sellerSnapshotHash === sellerSnapshotHash,
    );
    await this.reserveCouponForPayment(identity, orderId, fingerprint, this.now());
    const pendingCreatedAt = timestampMillis(order.payment?.createdAt);
    const pendingStillReusable =
      pendingCreatedAt > 0 &&
      pendingCreatedAt >
        this.now().toMillis() - this.paypalOrderTtlMinutes * 60 * 1000;
    if (
      order.payment?.paypalOrderId &&
      order.payment?.quoteFingerprint === fingerprint &&
      order.payment?.status === 'pending' &&
      pendingStillReusable &&
      hasCompleteLegalProof
    ) {
      return {
        paypalOrderId: order.payment.paypalOrderId,
        status: order.payment.paypalStatus || 'CREATED',
        amount: quote.totals,
        currency: PRINT_SHOP_CURRENCY,
        reused: true,
      };
    }

    const previousAttempt = Math.max(
      Number(order.printShop?.paypalAttempt || 0),
      Number(order.payment?.attempt || 0),
    );
    const paymentAttempt = previousAttempt + 1;
    const invoiceId = `${order.orderNumber}-A${paymentAttempt}`;

    let paypalOrder: PayPalOrderResponse;
    try {
      paypalOrder = await this.deps.paypal.createOrder(
        {
          internalOrderId: orderId,
          orderNumber: order.orderNumber,
          invoiceId,
          amountCents: quote.totals.totalCents,
          currency: PRINT_SHOP_CURRENCY,
        },
        paypalRequestId(
          'print-shop',
          'create',
          orderId,
          fingerprint,
          String(paymentAttempt),
        ),
      );
    } catch (error) {
      await this.releaseCouponReservation(orderId).catch(() => undefined);
      throw mapPayPalError(error);
    }
    if (!paypalOrder.id) {
      await this.releaseCouponReservation(orderId);
      throw new PrintShopHttpError(502, 'paypal_invalid_response', 'PayPal non ha restituito un ordine valido');
    }
    const now = this.now();
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const legalAcceptanceRef = orderRef.collection('legalAcceptances').doc(
      hashId(`${fingerprint}:${legalManifestHash}:${sellerSnapshotHash}:${paymentAttempt}`),
    );
    let concurrentReplay = false;
    try {
      await this.deps.db.runTransaction(async (transaction: any) => {
      const fresh = await transaction.get(orderRef);
      const data = fresh.data();
      if (!fresh.exists || data?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      assertModifiable(data, now.toMillis(), { allowPendingPaypal: true });
      const attemptChanged = Number(data.printShop?.paypalAttempt || 0) !== previousAttempt;
      if (
        attemptChanged &&
        data.payment?.status === 'pending' &&
        data.payment?.paypalOrderId === paypalOrder.id &&
        data.payment?.quoteFingerprint === fingerprint
      ) {
        concurrentReplay = true;
        return;
      }
      if (data.quoteFingerprint !== fingerprint || data.payment?.status === 'paid' || attemptChanged) {
        throw new PrintShopHttpError(
          409,
          'order_changed',
          'L’ordine è cambiato durante il pagamento: aggiorna il riepilogo',
        );
      }
      transaction.update(orderRef, {
        payment: {
          method: 'paypal',
          status: 'pending',
          paypalOrderId: paypalOrder.id,
          paypalStatus: paypalOrder.status || 'CREATED',
          quoteFingerprint: fingerprint,
          amountCents: quote.totals.totalCents,
          currency: PRINT_SHOP_CURRENCY,
          attempt: paymentAttempt,
          invoiceId,
          createdAt: now,
        },
        'printShop.paypalAttempt': paymentAttempt,
        fulfillment: {
          ...data.fulfillment,
          method: data.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
          status: 'awaiting_payment',
        },
        stato: 'bozza',
        legal: {
          ...(data.legal || {}),
          termsAcceptedAt: now,
          termsVersion: legalManifest.termsVersion,
          privacyAcceptedAt: now,
          privacyVersion: legalManifest.privacyVersion,
          personalizedProductionAcceptedAt: now,
          personalizedProductionVersion: legalManifest.personalizedProductionVersion,
          manifestVersion: legalManifest.schemaVersion,
          manifestHash: legalManifestHash,
          sellerSnapshot,
          sellerSnapshotHash,
          quoteFingerprint: fingerprint,
          frozenQuoteHash: frozenPrintQuoteHash(data),
          totalCents: quote.totals.totalCents,
          fulfillmentMethod: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
          shippingCents: Number(quote.totals.shippingCents || 0),
        },
        updatedAt: now,
      });
      transaction.set(legalAcceptanceRef, {
        orderId,
        ownerUid: identity.uid,
        paymentAttempt,
        quoteFingerprint: fingerprint,
        frozenQuoteHash: frozenPrintQuoteHash(data),
        totalCents: quote.totals.totalCents,
        currency: PRINT_SHOP_CURRENCY,
        fulfillmentMethod: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
        shippingCents: Number(quote.totals.shippingCents || 0),
        termsAccepted: true,
        privacyAccepted: true,
        personalizedProductionAccepted: true,
        manifest: legalManifest,
        manifestHash: legalManifestHash,
        sellerSnapshot,
        sellerSnapshotHash,
        acceptedAt: now,
      });
      });
    } catch (error) {
      await this.releaseCouponReservation(orderId).catch(() => undefined);
      throw error;
    }
    const approveUrl = paypalOrder.links?.find(link => link.rel === 'approve')?.href;
    await this.sendCustomerNotificationBestEffort(orderId, 'order_approved');
    return {
      paypalOrderId: paypalOrder.id,
      status: paypalOrder.status || 'CREATED',
      ...(approveUrl ? { approveUrl } : {}),
      amount: quote.totals,
      currency: PRINT_SHOP_CURRENCY,
      reused: concurrentReplay,
    };
  }

  async completeZeroTotalOrder(
    identity: PrintShopIdentity,
    orderId: string,
    input: {
      termsAccepted: boolean;
      privacyAccepted: boolean;
      personalizedProductionAccepted: boolean;
      expectedQuoteFingerprint: string;
      expectedTotalCents: 0;
    },
  ): Promise<{ success: true; orderId: string; status: 'paid' }> {
    if (
      input.termsAccepted !== true ||
      input.privacyAccepted !== true ||
      input.personalizedProductionAccepted !== true
    ) {
      throw new PrintShopHttpError(
        400,
        'legal_acceptance_required',
        'Accetta condizioni di vendita, privacy e produzione personalizzata prima di confermare',
      );
    }
    await this.assertLiveRetentionConfigured();
    let order = await this.requireOwnerOrder(identity, orderId);
    assertModifiable(order, this.now().toMillis());
    const requestedItems = order.printShop?.requestedItems as PrintOrderItemInput[] | undefined;
    if (!Array.isArray(requestedItems) || requestedItems.length === 0) {
      throw new PrintShopHttpError(409, 'quote_required', 'Calcola il riepilogo prima di confermare');
    }
    const quote = await this.quote(identity, orderId, {
      items: requestedItems,
      fulfillment: {
        method: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
      },
      ...(order.printShop?.coupon?.code ? { couponCode: order.printShop.coupon.code } : {}),
    });
    order = await this.requireOwnerOrder(identity, orderId);
    if (
      quote.totals.totalCents !== 0 ||
      input.expectedTotalCents !== 0 ||
      input.expectedQuoteFingerprint !== quote.quoteFingerprint
    ) {
      throw new PrintShopHttpError(
        409,
        'quote_changed',
        'Il riepilogo è cambiato: controlla il nuovo totale prima di confermare',
      );
    }
    if (!quote.coupon || quote.coupon.discountCents < quote.totals.subtotalCents) {
      throw new PrintShopHttpError(409, 'zero_total_coupon_required', 'Per confermare senza pagamento serve un coupon che copra l’intero importo');
    }
    if (
      Array.isArray(order.printShop?.qualityWarnings) &&
      order.printShop.qualityWarnings.length > 0 &&
      (order.printShop?.lowResolutionAccepted !== true ||
        order.printShop?.lowResolutionAcceptedFingerprint !== order.quoteFingerprint)
    ) {
      throw new PrintShopHttpError(
        409,
        'low_resolution_confirmation_required',
        'Conferma di voler stampare le fotografie segnalate a bassa risoluzione',
        order.printShop.qualityWarnings,
      );
    }
    if (order.fulfillment?.method === 'shipping') {
      normalizePostalAddress(order.fulfillment?.shippingAddress);
      normalizeBillingDetails(order.billingDetails);
    }

    const now = this.now();
    const fingerprint = quote.quoteFingerprint!;
    const sellerSnapshot = await this.loadSellerSnapshot();
    const legalManifest = PRINT_SHOP_LEGAL_MANIFEST;
    const legalManifestHash = printShopLegalManifestHash(legalManifest);
    const sellerSnapshotHash = hashId(stableStringify(sellerSnapshot));
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const coupon = order.printShop?.coupon;
    const couponRef = coupon?.id
      ? this.deps.db.collection('printShopCoupons').doc(coupon.id)
      : undefined;
    const redemptionRef = this.deps.db.collection('printShopCouponRedemptions').doc(orderId);
    const legalAcceptanceRef = orderRef.collection('legalAcceptances')
      .doc(hashId(`zero:${fingerprint}:${legalManifestHash}:${sellerSnapshotHash}`));

    await this.deps.db.runTransaction(async (transaction: any) => {
      const fresh = await transaction.get(orderRef);
      if (!fresh.exists || fresh.data()?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      const data = fresh.data();
      assertModifiable(data, now.toMillis());
      if (
        data.quoteFingerprint !== fingerprint ||
        Number(data.totals?.totalCents) !== 0
      ) {
        throw new PrintShopHttpError(409, 'order_changed', 'L’ordine è cambiato durante la conferma');
      }
      const [redemptionDoc, couponDoc, reservations] = await Promise.all([
        transaction.get(redemptionRef),
        couponRef ? transaction.get(couponRef) : Promise.resolve(undefined),
        couponRef
          ? transaction.get(this.deps.db.collection('printShopCouponRedemptions')
              .where('couponId', '==', coupon.id))
          : Promise.resolve({ docs: [] }),
      ]);
      await this.capturePrintUnitCostSnapshot(transaction, orderId, data, now, {
        method: 'other',
        status: 'paid',
        paypalFeeStatus: 'not_applicable',
        paypalFeeCents: 0,
      });
      if (coupon) {
        if (!couponDoc?.exists) {
          throw new PrintShopHttpError(409, 'coupon_invalid', 'Il coupon non è più disponibile');
        }
        const currentCoupon = couponDoc.data();
        validateCouponUsable(currentCoupon, now.toMillis());
        assertCouponMatchesSnapshot(currentCoupon, coupon, data);
        const activeReservations = (reservations?.docs || []).filter((entry: any) =>
          entry.data()?.state === 'reserved' &&
          timestampMillis(entry.data()?.expiresAt) > now.toMillis(),
        ).length;
        const maximum = currentCoupon.maxUses == null ? null : Number(currentCoupon.maxUses);
        if (maximum !== null && Number(currentCoupon.usedCount || 0) + activeReservations >= maximum) {
          throw new PrintShopHttpError(409, 'coupon_exhausted', 'Il coupon ha raggiunto il limite massimo di utilizzi');
        }
        if (redemptionDoc.exists && redemptionDoc.data()?.state === 'reserved') {
          throw new PrintShopHttpError(409, 'coupon_reservation_conflict', 'Esiste già un pagamento PayPal in corso per questo coupon');
        }
        transaction.update(couponRef, {
          usedCount: Number(currentCoupon.usedCount || 0) + 1,
          reservedCount: activeReservations,
          updatedAt: now,
        });
        transaction.set(redemptionRef, {
          orderId,
          couponId: coupon.id,
          code: coupon.code,
          discountCents: coupon.discountCents,
          quoteFingerprint: fingerprint,
          state: 'redeemed',
          reservedAt: now,
          paidAt: now,
          zeroTotal: true,
          updatedAt: now,
        });
      }
      transaction.update(orderRef, {
        payment: {
          method: 'other',
          status: 'paid',
          amountCents: 0,
          collectedCents: 0,
          dueCents: 0,
          currency: PRINT_SHOP_CURRENCY,
          zeroTotal: true,
          paidAt: now,
        },
        fulfillment: {
          ...data.fulfillment,
          method: data.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
          status: 'submitted',
        },
        legal: {
          ...(data.legal || {}),
          termsAcceptedAt: now,
          termsVersion: legalManifest.termsVersion,
          privacyAcceptedAt: now,
          privacyVersion: legalManifest.privacyVersion,
          personalizedProductionAcceptedAt: now,
          personalizedProductionVersion: legalManifest.personalizedProductionVersion,
          manifestVersion: legalManifest.schemaVersion,
          manifestHash: legalManifestHash,
          sellerSnapshot,
          sellerSnapshotHash,
          quoteFingerprint: fingerprint,
          frozenQuoteHash: frozenPrintQuoteHash(data),
          totalCents: 0,
          fulfillmentMethod: data.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
          shippingCents: Number(data.totals?.shippingCents || 0),
        },
        legalAcceptanceRef: legalAcceptanceRef.id,
        'printShop.zeroTotalCouponCompleted': true,
        printAdminMail: { status: 'pending', attempts: 0, eligibleAt: now },
        printAdminMailDueAt: now,
        printRecoveryDueAt: FieldValue.delete(),
        transactions: Array.isArray(data.transactions) ? data.transactions : [],
        acconto: 0,
        saldo: 0,
        stato: 'in_lavorazione',
        submittedAt: data.submittedAt || now,
        retention: { status: 'production', assetRetentionDays: this.retentionDays },
        updatedAt: now,
      });
      transaction.set(legalAcceptanceRef, {
        orderId,
        ownerUid: identity.uid,
        paymentAttempt: 0,
        quoteFingerprint: fingerprint,
        frozenQuoteHash: frozenPrintQuoteHash(data),
        totalCents: 0,
        currency: PRINT_SHOP_CURRENCY,
        fulfillmentMethod: data.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
        shippingCents: Number(data.totals?.shippingCents || 0),
        termsAccepted: true,
        privacyAccepted: true,
        personalizedProductionAccepted: true,
        manifest: legalManifest,
        manifestHash: legalManifestHash,
        sellerSnapshot,
        sellerSnapshotHash,
        acceptedAt: now,
      });
    });

    await Promise.allSettled([
      this.orderMail.send(orderId, 'admin'),
      this.recordPrintShopAdminNotification(orderId),
      this.sendCustomerNotificationBestEffort(orderId, 'payment_confirmed'),
    ]);
    return { success: true, orderId, status: 'paid' };
  }

  async capturePaypalOrder(
    identity: PrintShopIdentity,
    orderId: string,
    input: { paypalOrderId?: string },
  ): Promise<Record<string, unknown>> {
    const initialOrder = await this.requireOwnerOrder(identity, orderId);
    const storedPaypalOrderId = initialOrder.payment?.paypalOrderId;
    if (!storedPaypalOrderId) {
      throw new PrintShopHttpError(409, 'paypal_order_required', 'Pagamento PayPal non inizializzato');
    }
    if (input.paypalOrderId && input.paypalOrderId !== storedPaypalOrderId) {
      throw new PrintShopHttpError(409, 'paypal_order_mismatch', 'Ordine PayPal non corrispondente');
    }
    if (initialOrder.payment?.status === 'paid' && initialOrder.payment?.paypalCaptureId) {
      return {
        success: true,
        duplicate: true,
        orderId,
        paypalOrderId: storedPaypalOrderId,
        captureId: initialOrder.payment.paypalCaptureId,
        status: 'paid',
      };
    }
    // PayPal can complete the capture before our browser callback (or webhook)
    // records it.  In that case the local order may no longer look payable even
    // though the provider is authoritative. Reconcile before offering another
    // payment attempt: this also prevents a possible duplicate charge.
    if (
      initialOrder.payment?.status !== 'pending' ||
      initialOrder.fulfillment?.status !== 'awaiting_payment'
    ) {
      try {
        const providerOrder = await this.deps.paypal.getOrder(storedPaypalOrderId);
        const completed = extractCompletedCapture(providerOrder);
        if (completed) {
          await this.recordCompletedPayment(orderId, completed);
          return {
            success: true,
            duplicate: true,
            orderId,
            paypalOrderId: storedPaypalOrderId,
            captureId: completed.captureId,
            status: 'paid',
          };
        }
      } catch (error) {
        if (error instanceof PrintShopHttpError) throw error;
        // Preserve the meaningful local-state error when PayPal is unavailable
        // or confirms that no completed capture exists.
      }
      throw new PrintShopHttpError(409, 'order_not_payable', 'L’ordine non è in attesa di pagamento');
    }
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const claimNow = this.now();
    const captureClaimToken = hashId(
      `capture:${identity.uid}:${orderId}:${storedPaypalOrderId}:${claimNow.toMillis()}:${Math.random()}`,
    );
    let capturedReplay: any;
    await this.deps.db.runTransaction(async (transaction: any) => {
      const fresh = await transaction.get(orderRef);
      if (!fresh.exists || fresh.data()?.ownerUid !== identity.uid) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      const order = fresh.data();
      const appliedCoupon = order.printShop?.coupon;
      if (appliedCoupon?.id) {
        const redemptionRef = this.deps.db.collection('printShopCouponRedemptions').doc(orderId);
        const couponRef = this.deps.db.collection('printShopCoupons').doc(appliedCoupon.id);
        const [redemptionDoc, couponDoc, reservations] = await Promise.all([
          transaction.get(redemptionRef),
          transaction.get(couponRef),
          transaction.get(this.deps.db.collection('printShopCouponRedemptions')
            .where('couponId', '==', appliedCoupon.id)),
        ]);
        validateCouponRedemptionForCapture(
          appliedCoupon,
          redemptionDoc,
          couponDoc,
          reservations,
          order,
          claimNow.toMillis(),
        );
      }
      if (order.payment?.status === 'paid' && order.payment?.paypalCaptureId) {
        capturedReplay = order.payment;
        return;
      }
      if (
        order.payment?.status !== 'pending' ||
        order.payment?.paypalOrderId !== storedPaypalOrderId ||
        order.fulfillment?.status !== 'awaiting_payment'
      ) {
        throw new PrintShopHttpError(409, 'order_not_payable', 'L’ordine non è in attesa di pagamento');
      }
      assertModifiable(order, claimNow.toMillis(), { allowPendingPaypal: true });
      const recentCapture =
        order.payment?.captureStatus === 'capturing' &&
        timestampMillis(order.payment?.captureClaimedAt) >
          claimNow.toMillis() - 15 * 60 * 1000;
      if (recentCapture) {
        throw new PrintShopHttpError(409, 'capture_running', 'Pagamento già in acquisizione');
      }
      transaction.update(orderRef, {
        payment: {
          ...order.payment,
          captureStatus: 'capturing',
          captureClaimToken,
          captureClaimedAt: claimNow,
        },
        retention: {
          ...order.retention,
          status: 'capture_in_progress',
        },
        updatedAt: claimNow,
      });
    });
    if (capturedReplay) {
      return {
        success: true,
        duplicate: true,
        orderId,
        paypalOrderId: capturedReplay.paypalOrderId,
        captureId: capturedReplay.paypalCaptureId,
        status: 'paid',
      };
    }

    let response: PayPalOrderResponse;
    try {
      response = await this.deps.paypal.captureOrder(
        storedPaypalOrderId,
        paypalRequestId('print-shop', 'capture', orderId, storedPaypalOrderId),
      );
    } catch (error) {
      // A lost response or an already-captured PayPal order is recoverable. Ask
      // PayPal for the authoritative state before releasing the local claim.
      try {
        const providerOrder = await this.deps.paypal.getOrder(storedPaypalOrderId);
        const completed = extractCompletedCapture(providerOrder);
        if (completed) {
          await this.recordCompletedPayment(orderId, completed);
          return {
            success: true,
            duplicate: true,
            orderId,
            paypalOrderId: storedPaypalOrderId,
            captureId: completed.captureId,
            status: 'paid',
          };
        }
      } catch (reconciliationError) {
        if (reconciliationError instanceof PrintShopHttpError) throw reconciliationError;
      }
      await this.releaseCaptureClaim(orderRef, captureClaimToken, error);
      throw mapPayPalError(error);
    }
    const capture = extractCompletedCapture(response);
    if (!capture) {
      await this.releaseCaptureClaim(
        orderRef,
        captureClaimToken,
        new Error(`PayPal status ${response.status || 'UNKNOWN'}`),
      );
      throw new PrintShopHttpError(
        409,
        'paypal_not_completed',
        'PayPal non ha confermato il pagamento',
        { status: response.status },
      );
    }
    await this.recordCompletedPayment(orderId, capture);
    return {
      success: true,
      duplicate: false,
      orderId,
      paypalOrderId: storedPaypalOrderId,
      captureId: capture.captureId,
      status: 'paid',
    };
  }

  async paypalWebhook(
    headers: PayPalWebhookHeaders,
    event: any,
  ): Promise<Record<string, unknown>> {
    let verified = false;
    try {
      verified = await this.deps.paypal.verifyWebhook(headers, event);
    } catch (error) {
      throw mapPayPalError(error);
    }
    if (!verified) {
      throw new PrintShopHttpError(401, 'invalid_webhook_signature', 'Firma webhook PayPal non valida');
    }
    const bookingPayment = await handleVerifiedBookingPayPalEvent(this.deps.db, this.deps.paypal, event);
    if (bookingPayment) return bookingPayment;
    const eventId = cleanText(event?.id, 160);
    const eventType = cleanText(event?.event_type, 160);
    if (!eventId || !eventType) {
      throw new PrintShopHttpError(400, 'invalid_webhook', 'Evento PayPal non valido');
    }
    const eventRef = this.deps.db
      .collection('printShopPaymentEvents')
      .doc(hashId(`paypal-event:${eventId}`));
    if ((await eventRef.get()).exists) return { ok: true, duplicate: true };

    const eventRecord = {
      provider: 'paypal',
      providerEventId: eventId,
      type: eventType,
      payloadHash: createHash('sha256').update(JSON.stringify(event)).digest('hex'),
      receivedAt: this.now(),
      expiresAt: Timestamp.fromMillis(Date.now() + 180 * 24 * 60 * 60 * 1000),
    };

    if (eventType === 'PAYMENT.CAPTURE.COMPLETED') {
      const capture = captureFromWebhook(event);
      if (!capture) {
        await eventRef.set({ ...eventRecord, status: 'ignored_invalid', processedAt: this.now() });
        return { ok: true, ignored: true };
      }
      const orderId = await this.resolveWebhookOrderId(capture);
      if (!orderId) {
        await eventRef.set({ ...eventRecord, status: 'ignored_unknown_order', processedAt: this.now() });
        return { ok: true, ignored: true };
      }
      await this.recordCompletedPayment(orderId, capture, eventRef, eventRecord);
      return { ok: true, orderId };
    }

    if (
      eventType === 'PAYMENT.CAPTURE.DECLINED' ||
      eventType === 'PAYMENT.CAPTURE.DENIED'
    ) {
      const capture = captureFromWebhook(event);
      const orderId = capture ? await this.resolveWebhookOrderId(capture) : null;
      await this.recordFailedPayment(orderId, eventRef, eventRecord, event);
      return { ok: true, ...(orderId ? { orderId } : { ignored: true }) };
    }

    if (
      eventType === 'PAYMENT.CAPTURE.REFUNDED' ||
      eventType === 'PAYMENT.CAPTURE.REVERSED'
    ) {
      const orderId = await this.resolveRefundOrderId(event);
      if (!orderId) {
        await eventRef.set({ ...eventRecord, status: 'ignored_unknown_order', processedAt: this.now() });
        return { ok: true, ignored: true };
      }
      await this.recordRefund(orderId, eventRef, eventRecord, event);
      return { ok: true, orderId };
    }

    await eventRef.set({ ...eventRecord, status: 'ignored_event_type', processedAt: this.now() });
    return { ok: true, ignored: true };
  }

  private async recordCompletedPayment(
    orderId: string,
    capture: CompletedCapture,
    eventRef?: any,
    eventRecord?: Record<string, unknown>,
  ): Promise<void> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const captureRef = this.deps.db
      .collection('printShopPaymentCaptures')
      .doc(hashId(`paypal-capture:${capture.captureId}`));
    const cashRef = this.deps.db
      .collection('cashMovements')
      .doc(`print_paypal_${hashId(capture.captureId).slice(0, 32)}`);
    const feeCashRef = this.deps.db
      .collection('cashMovements')
      .doc(`print_paypal_fee_${hashId(capture.captureId).slice(0, 32)}`);
    const now = this.now();
    let customerConfirmationAllowed = true;
    await this.deps.db.runTransaction(async (transaction: any) => {
      const readRefs = [orderRef, captureRef, ...(eventRef ? [eventRef] : [])];
      const reads = await Promise.all(readRefs.map(ref => transaction.get(ref)));
      const orderDoc = reads[0];
      const captureDoc = reads[1];
      const eventDoc = eventRef ? reads[2] : undefined;
      if (eventDoc?.exists) return;
      if (!orderDoc.exists) {
        if (eventRef) {
          transaction.set(eventRef, {
            ...eventRecord,
            status: 'ignored_unknown_order',
            processedAt: now,
          });
        }
        return;
      }
      const order = orderDoc.data();
      const appliedCoupon = order.printShop?.coupon;
      let couponRedemptionDoc: any;
      let couponDoc: any;
      let couponReservations: any;
      let couponRedemptionRef: any;
      let couponRef: any;
      if (appliedCoupon?.id) {
        couponRedemptionRef = this.deps.db.collection('printShopCouponRedemptions').doc(orderId);
        couponRef = this.deps.db.collection('printShopCoupons').doc(appliedCoupon.id);
        [couponRedemptionDoc, couponDoc, couponReservations] = await Promise.all([
          transaction.get(couponRedemptionRef),
          transaction.get(couponRef),
          transaction.get(this.deps.db.collection('printShopCouponRedemptions')
            .where('couponId', '==', appliedCoupon.id)),
        ]);
        validateCouponRedemptionForPayment(appliedCoupon, couponRedemptionDoc, order);
      }
      validateCaptureAgainstOrder(orderId, order, capture, this.deps.paypal.config.merchantId);
      const filesUnavailable =
        order.retention?.status === 'purging' || order.retention?.status === 'purged';
      const existingCollection = collectedPrintCents(order);
      const needsReconciliation = filesUnavailable || Boolean(order.payment?.manualReceipt) ||
        (Boolean(order.payment?.deferredAuthorization) && order.fulfillment?.status === 'cancelled');
      const keepProductionState = Boolean(order.payment?.deferredAuthorization);
      if (needsReconciliation) customerConfirmationAllowed = false;
      const clienteRef = order.clienteId
        ? this.deps.db.collection('clienti').doc(order.clienteId)
        : undefined;
      const clienteDoc = clienteRef ? await transaction.get(clienteRef) : undefined;
      if (captureDoc.exists) {
        if (eventRef) {
          transaction.set(eventRef, { ...eventRecord, status: 'processed_duplicate', processedAt: now });
        }
        return;
      }
      const paypalFeeKnown = Number.isSafeInteger(capture.paypalFeeCents) &&
        Number(capture.paypalFeeCents) >= 0;
      await this.capturePrintUnitCostSnapshot(transaction, orderId, order, now, {
        method: 'paypal',
        status: 'paid',
        paypalFeeStatus: paypalFeeKnown ? 'known' : 'unknown',
        ...(paypalFeeKnown ? { paypalFeeCents: capture.paypalFeeCents } : {}),
      });
      if (appliedCoupon?.id && couponRedemptionDoc?.data()?.state === 'reserved') {
        if (couponDoc?.exists) {
          const coupon = couponDoc.data();
          const activeReservations = (couponReservations?.docs || []).filter((entry: any) =>
            entry.data()?.state === 'reserved' &&
            timestampMillis(entry.data()?.expiresAt) > now.toMillis(),
          ).length;
          const ownActiveReservation =
            timestampMillis(couponRedemptionDoc.data()?.expiresAt) > now.toMillis() ? 1 : 0;
          transaction.update(couponRef, {
            usedCount: Number(coupon.usedCount || 0) + 1,
            reservedCount: Math.max(0, activeReservations - ownActiveReservation),
            updatedAt: now,
          });
        }
        transaction.set(couponRedemptionRef, {
          ...couponRedemptionDoc.data(),
          state: 'redeemed',
          paidAt: now,
          captureId: capture.captureId,
          updatedAt: now,
        });
      }
      const amountEuros = centsToEuros(capture.amountCents);
      const existingTransactions = Array.isArray(order.transactions) ? order.transactions : [];
      const {
        captureClaimToken: _captureClaimToken,
        captureClaimedAt: _captureClaimedAt,
        paypalFeeCents: _previousPaypalFeeCents,
        netAmountCents: _previousNetAmountCents,
        ...paymentBeforeCapture
      } = order.payment || {};
      const newTransaction = {
        tipo: 'saldo',
        importo: amountEuros,
        metodo: 'paypal',
        data: now,
        emailInviata: false,
        cashMovementId: cashRef.id,
        provider: 'paypal',
        providerOrderId: capture.paypalOrderId,
        providerCaptureId: capture.captureId,
        note: `Pagamento anticipato shop stampe ${order.orderNumber}`,
      };
      transaction.update(orderRef, {
        payment: {
          ...paymentBeforeCapture,
          method: order.payment?.manualReceipt ? order.payment.method : 'paypal',
          status: needsReconciliation ? 'paid_action_required' : 'paid',
          collectedCents: existingCollection + capture.amountCents,
          dueCents: 0,
          ...(needsReconciliation ? { reconciliationRequired: true,
            reconciliationReason: order.payment?.manualReceipt ? 'paypal_after_manual_collection' : 'payment_requires_review' } : {}),
          captureStatus: 'completed',
          paypalOrderId: capture.paypalOrderId,
          paypalCaptureId: capture.captureId,
          paypalStatus: 'COMPLETED',
          amountCents: capture.amountCents,
          paypalFeeStatus: paypalFeeKnown ? 'known' : 'unknown',
          ...(paypalFeeKnown
            ? {
                paypalFeeCents: capture.paypalFeeCents,
                netAmountCents: capture.amountCents - Number(capture.paypalFeeCents),
              }
            : {}),
          currency: capture.currency,
          ...(capture.payerEmail ? { payerEmail: capture.payerEmail } : {}),
          refundedCents: order.payment?.refundedCents || 0,
          paidAt: order.payment?.manualReceipt ? order.payment.paidAt : now,
        },
        ...(!order.printAdminMail ? {
          printAdminMail: { status: 'pending', attempts: 0, eligibleAt: now },
          printAdminMailDueAt: now,
        } : {}),
        printRecoveryDueAt: FieldValue.delete(),
        fulfillment: keepProductionState
          ? order.fulfillment
          : filesUnavailable
          ? {
              ...order.fulfillment,
              method: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
              status: 'cancelled',
              cancellationReason: 'payment_after_asset_purge',
              cancelledAt: now,
            }
          : {
              ...order.fulfillment,
              method: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
              status: 'submitted',
            },
        transactions: [...existingTransactions, newTransaction],
        acconto: centsToEuros(existingCollection + capture.amountCents),
        saldo: 0,
        metodoPagamentoSaldo: order.payment?.manualReceipt ? order.metodoPagamentoSaldo : 'paypal',
        dataSaldo: order.payment?.manualReceipt ? order.dataSaldo : now,
        stato: needsReconciliation ? 'attenzione_pagamento' : keepProductionState ? order.stato : 'in_lavorazione',
        submittedAt: order.submittedAt || now,
        retention: keepProductionState
          ? order.retention
          : filesUnavailable
          ? {
              ...order.retention,
              reconciliationRequired: true,
              reconciliationReason: 'paypal_completed_after_asset_purge',
            }
          : {
              status: 'production',
              assetRetentionDays: this.retentionDays,
            },
        updatedAt: now,
      });
      transaction.set(cashRef, {
        tipo: 'entrata',
        categoria: 'Vendita stampe online',
        importo: amountEuros,
        descrizione: `Shop stampe ${order.orderNumber} - ${order.nomeCliente || order.emailCliente}`,
        data: now,
        metodoPagamento: 'paypal',
        note: filesUnavailable
          ? `PayPal capture ${capture.captureId} - RIMBORSO/AZIONE MANUALE RICHIESTA: file scaduti`
          : `PayPal capture ${capture.captureId}`,
        origine: 'print_shop',
        origineTema: 'print_shop',
        origineRef: orderId,
        orderId,
        provider: 'paypal',
        providerTransactionId: capture.captureId,
        createdAt: now,
        updatedAt: now,
      });
      if (Number(capture.paypalFeeCents || 0) > 0) {
        transaction.set(feeCashRef, {
          tipo: 'uscita',
          categoria: 'Commissioni di pagamento',
          importo: centsToEuros(capture.paypalFeeCents || 0),
          descrizione: `Commissione PayPal shop stampe ${order.orderNumber}`,
          data: now,
          metodoPagamento: 'paypal',
          note: `Commissione associata alla cattura PayPal ${capture.captureId}`,
          origine: 'print_shop',
          origineTema: 'print_shop',
          origineRef: orderId,
          orderId,
          provider: 'paypal',
          providerTransactionId: capture.captureId,
          movementRole: 'payment_fee',
          createdAt: now,
          updatedAt: now,
        });
      }
      transaction.set(captureRef, {
        provider: 'paypal',
        orderId,
        paypalOrderId: capture.paypalOrderId,
        captureId: capture.captureId,
        amountCents: capture.amountCents,
        ...(paypalFeeKnown ? { paypalFeeCents: capture.paypalFeeCents } : {}),
        currency: capture.currency,
        recordedAt: now,
      });
      if (clienteRef && clienteDoc?.exists) {
        transaction.update(clienteRef, {
          'financials.totalRevenue': FieldValue.increment(amountEuros),
          'financials.totalOrders': FieldValue.increment(existingCollection > 0 ? 0 : 1),
          'sourceRefs.orderIds': FieldValue.arrayUnion(orderId),
          'lifecycle.lastInteractionAt': now,
          updatedAt: now,
        });
      }
      if (eventRef) {
        transaction.set(eventRef, {
          ...eventRecord,
          status: needsReconciliation ? 'processed_manual_action_required' : 'processed',
          processedAt: now,
        });
      }
    });
    await Promise.allSettled([
      this.orderMail.send(orderId, 'admin'),
      this.recordPrintShopAdminNotification(orderId),
      ...(customerConfirmationAllowed
        ? [this.sendCustomerNotificationBestEffort(orderId, 'payment_confirmed')] : []),
    ]);
  }

  private async recordPrintShopAdminNotification(orderId: string): Promise<void> {
    const notificationRef = this.deps.db.collection('adminNotifications')
      .doc(`print-shop-order-${orderId}`);
    const orderRef = this.deps.db.collection('orders').doc(orderId);

    try {
      await this.deps.db.runTransaction(async (transaction: any) => {
        const existingNotification = await transaction.get(notificationRef);
        if (existingNotification.exists) return;

        const orderSnapshot = await transaction.get(orderRef);
        if (!orderSnapshot.exists) return;
        const order = orderSnapshot.data() || {};
        const orderNumber = order.orderNumber || orderId;

        transaction.set(notificationRef, {
          type: 'print_shop_order',
          title: 'Nuovo ordine e-commerce',
          description: order.payment?.zeroTotal === true
            ? `Ordine ${orderNumber} confermato con coupon e importo zero`
            : `Ordine ${orderNumber} ricevuto e pagato online`,
          orderId,
          relatedDocId: orderId,
          relatedDocType: 'print_shop_order',
          isRead: false,
          createdAt: this.now(),
          deepLink: `/admin/dashboard?printOrderId=${encodeURIComponent(orderId)}`,
        });
      });
    } catch (error) {
      // La notifica è best-effort: non deve modificare l'esito del pagamento.
      console.error('[print-shop] Notifica admin non salvata (non bloccante):', error);
    }
  }

  private async recordFailedPayment(
    orderId: string | null,
    eventRef: any,
    eventRecord: Record<string, unknown>,
    event: any,
  ): Promise<void> {
    const now = this.now();
    await this.deps.db.runTransaction(async (transaction: any) => {
      const eventDoc = await transaction.get(eventRef);
      if (eventDoc.exists) return;
      const orderRef = orderId ? this.deps.db.collection('orders').doc(orderId) : undefined;
      const orderDoc = orderRef ? await transaction.get(orderRef) : undefined;
      if (orderRef && orderDoc?.exists && orderDoc.data()?.payment?.status === 'pending') {
        const order = orderDoc.data();
        transaction.update(orderRef, {
          payment: {
            ...order.payment,
            status: 'failed',
            paypalStatus: event?.resource?.status || 'DECLINED',
            failedAt: now,
          },
          fulfillment: { ...order.fulfillment, status: 'awaiting_payment' },
          updatedAt: now,
        });
      }
      transaction.set(eventRef, {
        ...eventRecord,
        status: orderDoc?.exists ? 'processed' : 'ignored_unknown_order',
        processedAt: now,
      });
    });
  }

  private async recordRefund(
    orderId: string,
    eventRef: any,
    eventRecord: Record<string, unknown>,
    event: any,
  ): Promise<void> {
    const resource = event?.resource || {};
    const refundId = cleanText(resource.id, 160) || cleanText(event?.id, 160)!;
    const eventType = String(event?.event_type || '');
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const cashRef = this.deps.db
      .collection('cashMovements')
      .doc(`print_refund_${hashId(refundId).slice(0, 32)}`);
    const refundRef = this.deps.db
      .collection('printShopPaymentRefunds')
      .doc(hashId(`paypal-refund:${refundId}`));
    const now = this.now();
    let terminalRefund = false;
    await this.deps.db.runTransaction(async (transaction: any) => {
      terminalRefund = false;
      const [eventDoc, orderDoc, refundDoc] = await Promise.all([
        transaction.get(eventRef),
        transaction.get(orderRef),
        transaction.get(refundRef),
      ]);
      if (eventDoc.exists) return;
      if (refundDoc.exists) {
        transaction.set(eventRef, {
          ...eventRecord,
          status: 'processed_duplicate_refund',
          processedAt: now,
        });
        return;
      }
      if (!orderDoc.exists) {
        transaction.set(eventRef, { ...eventRecord, status: 'ignored_unknown_order', processedAt: now });
        return;
      }
      const order = orderDoc.data();
      const relatedCaptureId = cleanText(
        resource.supplementary_data?.related_ids?.capture_id || resource.parent_payment,
        200,
      );
      if (
        order.payment?.paypalCaptureId &&
        (!relatedCaptureId || relatedCaptureId !== order.payment.paypalCaptureId)
      ) {
        transaction.set(eventRef, {
          ...eventRecord,
          status: 'ignored_capture_mismatch',
          processedAt: now,
        });
        return;
      }
      const alreadyRefunded = Number(order.payment?.refundedCents || 0);
      const amountFromEvent = paypalValueToCents(resource.amount?.value);
      const paidCents = Number(order.payment?.amountCents || order.totals?.totalCents || 0);
      const refundCents =
        amountFromEvent !== null
          ? amountFromEvent
          : eventType === 'PAYMENT.CAPTURE.REVERSED'
            ? Math.max(0, paidCents - alreadyRefunded)
            : 0;
      if (
        refundCents <= 0 ||
        String(resource.amount?.currency_code || 'EUR') !== 'EUR' ||
        alreadyRefunded + refundCents > paidCents
      ) {
        transaction.set(eventRef, { ...eventRecord, status: 'ignored_invalid_amount', processedAt: now });
        return;
      }
      const totalRefunded = alreadyRefunded + refundCents;
      const fullRefund = totalRefunded === paidCents;
      const manualCollectionRemains = Boolean(order.payment?.manualReceipt);
      if (fullRefund && !manualCollectionRemains) terminalRefund = true;
      const refunds = Array.isArray(order.payment?.refunds) ? order.payment.refunds : [];
      const amountEuros = centsToEuros(refundCents);
      const clienteRef = order.clienteId
        ? this.deps.db.collection('clienti').doc(order.clienteId)
        : undefined;
      const clienteDoc = clienteRef ? await transaction.get(clienteRef) : undefined;
      transaction.update(orderRef, {
        payment: {
          ...order.payment,
          status: manualCollectionRemains ? (fullRefund ? 'paid' : 'paid_action_required')
            : fullRefund ? 'refunded' : 'partially_refunded',
          collectedCents: Math.max(0, collectedPrintCents(order) - refundCents),
          dueCents: manualCollectionRemains ? 0 : Math.max(0, Number(order.totals?.totalCents || 0) - (collectedPrintCents(order) - refundCents)),
          ...(manualCollectionRemains && fullRefund
            ? { reconciliationRequired: false, reconciliationReason: null } : {}),
          refundedCents: totalRefunded,
          refundedAt: now,
          refunds: [
            ...refunds,
            {
              id: refundId,
              amountCents: refundCents,
              currency: 'EUR',
              eventType,
              createdAt: now,
              cashMovementId: cashRef.id,
            },
          ],
        },
        acconto: centsToEuros(Math.max(0, collectedPrintCents(order) - refundCents)),
        saldo: centsToEuros(Math.max(0, Number(order.totals?.totalCents || 0) -
          (collectedPrintCents(order) - refundCents))),
        ...(fullRefund && !manualCollectionRemains
          ? {
              fulfillment: { ...order.fulfillment, status: 'cancelled', cancelledAt: now },
              stato: 'annullato',
              retention: this.cancelledRetention(now, 'refunded'),
            }
          : {}),
        updatedAt: now,
      });
      transaction.set(cashRef, {
        tipo: 'uscita',
        categoria: 'Rimborso',
        importo: amountEuros,
        descrizione: `Rimborso shop stampe ${order.orderNumber}`,
        data: now,
        metodoPagamento: 'paypal',
        note: `PayPal refund ${refundId}`,
        origine: 'print_shop',
        origineTema: 'print_shop',
        origineRef: orderId,
        orderId,
        provider: 'paypal',
        providerTransactionId: refundId,
        createdAt: now,
        updatedAt: now,
      });
      transaction.set(refundRef, {
        provider: 'paypal',
        refundId,
        orderId,
        captureId: relatedCaptureId || order.payment?.paypalCaptureId || null,
        amountCents: refundCents,
        currency: 'EUR',
        eventType,
        recordedAt: now,
      });
      if (clienteRef && clienteDoc?.exists) {
        transaction.update(clienteRef, {
          'financials.totalRevenue': FieldValue.increment(-amountEuros),
          'lifecycle.lastInteractionAt': now,
          updatedAt: now,
        });
      }
      transaction.set(eventRef, { ...eventRecord, status: 'processed', processedAt: now });
    });
    if (terminalRefund) {
      await this.sendCustomerNotificationBestEffort(orderId, 'cancelled');
      await this.cleanupTerminalLabShipments(orderId).catch(error => {
        console.error('⚠️ [PrintShop] cleanup laboratorio dopo rimborso fallito:', error);
      });
    }
  }

  private async resolveWebhookOrderId(capture: CompletedCapture): Promise<string | null> {
    if (capture.customId) {
      const direct = await this.deps.db.collection('orders').doc(capture.customId).get();
      if (
        direct.exists &&
        direct.data()?.orderType === 'print_shop' &&
        direct.data()?.payment?.paypalOrderId === capture.paypalOrderId
      ) {
        return direct.id;
      }
    }
    const snapshot = await this.deps.db
      .collection('orders')
      .where('payment.paypalOrderId', '==', capture.paypalOrderId)
      .limit(2)
      .get();
    const matches = snapshot.docs.filter((doc: any) => doc.data()?.orderType === 'print_shop');
    return matches.length === 1 ? matches[0].id : null;
  }

  private async resolveRefundOrderId(event: any): Promise<string | null> {
    const resource = event?.resource || {};
    const orderId = cleanText(
      resource.supplementary_data?.related_ids?.order_id || resource.custom_id,
      200,
    );
    if (orderId) {
      const direct = await this.deps.db.collection('orders').doc(orderId).get();
      if (direct.exists && direct.data()?.orderType === 'print_shop') return direct.id;
    }
    const captureId = cleanText(
      resource.supplementary_data?.related_ids?.capture_id || resource.parent_payment,
      200,
    );
    if (!captureId) return null;
    const snapshot = await this.deps.db
      .collection('orders')
      .where('payment.paypalCaptureId', '==', captureId)
      .limit(2)
      .get();
    const matches = snapshot.docs.filter((doc: any) => doc.data()?.orderType === 'print_shop');
    return matches.length === 1 ? matches[0].id : null;
  }

  async adminCatalogProduct(sku: string): Promise<PrintShopCatalogProduct> {
    const normalizedSku = normalizeCatalogSku(sku);
    const snapshot = await this.deps.db
      .collection('products')
      .where('sku', '==', normalizedSku)
      .limit(2)
      .get();
    if (snapshot.empty) {
      throw new PrintShopHttpError(404, 'catalog_product_not_found', 'Prodotto shop non trovato');
    }
    if (snapshot.size !== 1) {
      throw new PrintShopHttpError(409, 'catalog_duplicate_sku', 'Lo SKU non è univoco');
    }
    const product = { id: snapshot.docs[0].id, ...snapshot.docs[0].data() };
    if (
      !Array.isArray((product as any).salesChannels) ||
      !(product as any).salesChannels.includes('print_shop') ||
      !isCatalogProduct(product)
    ) {
      throw new PrintShopHttpError(503, 'catalog_invalid', 'Configurazione prodotto shop non valida');
    }
    return product;
  }

  async adminCatalogUnitCost(sku: string): Promise<{
    sku: string;
    unitCostCents: number | null;
    updatedAt?: string;
  }> {
    const normalizedSku = normalizeCatalogSku(sku);
    await this.adminCatalogProduct(normalizedSku);
    const doc = await this.deps.db.collection('printShopUnitCosts').doc(normalizedSku).get();
    const value = doc.exists ? doc.data() : undefined;
    return {
      sku: normalizedSku,
      unitCostCents: Number.isSafeInteger(value?.unitCostCents) && value.unitCostCents >= 0
        ? value.unitCostCents
        : null,
      ...(timestampToIso(value?.updatedAt) ? { updatedAt: timestampToIso(value?.updatedAt) } : {}),
    };
  }

  async updateAdminCatalogUnitCost(
    sku: string,
    unitCostCents: number | null,
    adminEmail: string,
  ): Promise<{ sku: string; unitCostCents: number | null; updatedAt: string }> {
    const normalizedSku = normalizeCatalogSku(sku);
    if (unitCostCents !== null &&
      (!Number.isSafeInteger(unitCostCents) || unitCostCents < 0 || unitCostCents > 100_000_000)) {
      throw new PrintShopHttpError(400, 'invalid_unit_cost', 'Costo unitario non valido');
    }
    await this.adminCatalogProduct(normalizedSku);
    const costRef = this.deps.db.collection('printShopUnitCosts').doc(normalizedSku);
    const now = this.now();
    await this.deps.db.runTransaction(async (transaction: any) => {
      // Rilegge il prodotto nella stessa transazione per non salvare costi di SKU
      // rimossi o modificati durante la richiesta.
      const productSnapshot = await transaction.get(this.deps.db.collection('products')
        .where('sku', '==', normalizedSku).limit(2));
      if (productSnapshot.size !== 1) {
        throw new PrintShopHttpError(409, 'catalog_product_changed', 'Il prodotto è cambiato');
      }
      const productDoc = await transaction.get(productSnapshot.docs[0].ref);
      if (!productDoc.exists || normalizeCatalogSku(productDoc.data()?.sku) !== normalizedSku ||
        !productDoc.data()?.salesChannels?.includes('print_shop')) {
        throw new PrintShopHttpError(409, 'catalog_product_changed', 'Il prodotto è cambiato');
      }
      // Lettura del documento privato prima della scrittura: la transazione
      // mantiene l'aggiornamento coerente e non tocca il catalogo pubblico.
      await transaction.get(costRef);
      if (unitCostCents === null) {
        transaction.delete(costRef);
      } else {
        transaction.set(costRef, {
          sku: normalizedSku,
          unitCostCents,
          updatedAt: now,
          updatedBy: normalizeRequiredEmail(adminEmail),
        });
      }
    });
    return {
      sku: normalizedSku,
      unitCostCents,
      updatedAt: now.toDate().toISOString(),
    };
  }

  async updateAdminCatalogProduct(
    sku: string,
    input: PrintShopCatalogAdminUpdate,
    adminEmail: string,
  ): Promise<PrintShopCatalogProduct> {
    const normalizedSku = normalizeCatalogSku(sku);
    const snapshot = await this.deps.db
      .collection('products')
      .where('sku', '==', normalizedSku)
      .limit(2)
      .get();
    if (snapshot.empty) {
      throw new PrintShopHttpError(404, 'catalog_product_not_found', 'Prodotto shop non trovato');
    }
    if (snapshot.size !== 1) {
      throw new PrintShopHttpError(409, 'catalog_duplicate_sku', 'Lo SKU non è univoco');
    }
    const productRef = snapshot.docs[0].ref;
    let result: PrintShopCatalogProduct | undefined;
    await this.deps.db.runTransaction(async (transaction: any) => {
      const doc = await transaction.get(productRef);
      if (!doc.exists || normalizeCatalogSku(doc.data()?.sku) !== normalizedSku) {
        throw new PrintShopHttpError(409, 'catalog_product_changed', 'Il prodotto è cambiato');
      }
      const current = { id: doc.id, ...doc.data() } as any;
      if (!Array.isArray(current.salesChannels) || !current.salesChannels.includes('print_shop')) {
        throw new PrintShopHttpError(404, 'catalog_product_not_found', 'Prodotto shop non trovato');
      }
      const pricing = input.printSpec.pricing;
      const currentPricing = current.printSpec?.pricing;
      const isPolaroidSku = normalizedSku === POLAROID_SKU;
      // The 100x150 format is a production format, not a configurable
      // catalogue product: changing its geometry or price would make already
      // paid quote snapshots impossible to reproduce.
      if (normalizedSku === 'PRINT-POLAROID-100X150') {
        const currentSpec = current.printSpec || {};
        const currentPricing = currentSpec.pricing;
        if (
          input.printSpec.widthMm !== POLAROID_FRAME.widthMm ||
          input.printSpec.heightMm !== POLAROID_FRAME.heightMm ||
          input.printSpec.fitModes.length !== 1 ||
          input.printSpec.fitModes[0] !== 'cover' ||
          input.printSpec.pricing.model !== 'tiered' ||
          input.printSpec.pricing.tiers.length !== 1 ||
          input.printSpec.pricing.tiers[0].minQuantity !== 1 ||
          input.printSpec.pricing.tiers[0].unitPriceCents !== 100 ||
          JSON.stringify(input.printSpec.pricing) !== JSON.stringify(currentPricing)
        ) {
          throw new PrintShopHttpError(
            400,
            'catalog_validation_failed',
            'Geometria e prezzo del formato Polaroid 100x150 non sono modificabili',
          );
        }
      }
      if (input.categoria !== undefined && !PRINT_SHOP_CATEGORY_IDS.has(input.categoria)) {
        throw new PrintShopHttpError(
          400,
          'catalog_validation_failed',
          'Categoria shop non valida',
        );
      }
      if (currentPricing?.model && currentPricing.model !== pricing.model) {
        throw new PrintShopHttpError(
          400,
          'catalog_validation_failed',
          'Il modello di prezzo del formato non può essere cambiato',
        );
      }
      if (isPolaroidSku && input.categoria !== undefined && input.categoria !== 'stampe-classiche') {
        throw new PrintShopHttpError(
          400,
          'catalog_validation_failed',
          'La categoria del formato Polaroid non può essere cambiata',
        );
      }
      const firstPriceCents = pricing.model === 'tiered'
        ? pricing.tiers[0]?.unitPriceCents
        : pricing.packagePriceCents;
      if (!Number.isSafeInteger(firstPriceCents) || Number(firstPriceCents) < 1) {
        throw new PrintShopHttpError(400, 'catalog_validation_failed', 'Prezzo non valido');
      }
      const next: any = {
        ...current,
        ...(input.nome !== undefined ? { nome: input.nome } : {}),
        ...(input.descrizione !== undefined ? { descrizione: input.descrizione } : {}),
        ...(input.categoria !== undefined ? { categoria: input.categoria } : {}),
        ...(input.displayOrder !== undefined ? { displayOrder: input.displayOrder } : {}),
        ...(input.attivo !== undefined ? { attivo: input.attivo } : {}),
        sku: normalizedSku,
        currency: PRINT_SHOP_CURRENCY,
        salesChannels: [...new Set([...current.salesChannels, 'print_shop'])],
        printSpec: input.printSpec,
        catalogVersion: Number(current.catalogVersion || 0) + 1,
        prezzo: Number(firstPriceCents) / 100,
        prezzoFinale: Number(firstPriceCents) / 100,
        sconto: 0,
        numeroFoto: pricing.model === 'package' ? pricing.packageSize : 1,
        updatedAt: this.now(),
        updatedBy: adminEmail,
      };
      if (!isCatalogProduct(next)) {
        throw new PrintShopHttpError(
          400,
          'catalog_validation_failed',
          'Dimensioni, opzioni o scaglioni prezzo non sono validi',
        );
      }
      const { id: _id, ...persisted } = next;
      transaction.update(productRef, persisted);
      result = next;
    });
    if (!result) throw new PrintShopHttpError(409, 'catalog_product_changed', 'Prodotto cambiato');
    return result;
  }

  private async capturePrintUnitCostSnapshot(
    transaction: any,
    orderId: string,
    order: any,
    at: Timestamp,
    payment: {
      method: string;
      status: string;
      paypalFeeStatus: 'known' | 'unknown' | 'not_applicable';
      paypalFeeCents?: number;
    },
  ): Promise<void> {
    const financialRef = this.deps.db.collection('printShopOrderFinancials').doc(orderId);
    const existingDoc = await transaction.get(financialRef);
    const existing = existingDoc.exists ? existingDoc.data() : {};
    let unitCostSnapshot = existing?.unitCostSnapshot;

    // Lo snapshot si crea una sola volta, alla conferma dell'ordine. Un costo
    // inserito successivamente non può alterare i dati storici.
    if (!unitCostSnapshot) {
      const orderItems = Array.isArray(order.printShop?.items) ? order.printShop.items : [];
      const skus = [...new Set(orderItems.map((item: any) => normalizeCatalogSku(item.sku)).filter(Boolean))];
      const costDocs = await Promise.all(skus.map((sku: string) =>
        transaction.get(this.deps.db.collection('printShopUnitCosts').doc(sku))));
      const costBySku = new Map(skus.map((sku, index) => {
        const data = costDocs[index]?.exists ? costDocs[index].data() : undefined;
        return [sku, Number.isSafeInteger(data?.unitCostCents) && data.unitCostCents >= 0
          ? data.unitCostCents
          : null] as const;
      }));
      const items: PrintShopOrderFinancialItem[] = orderItems.map((item: any) => {
        const sku = normalizeCatalogSku(item.sku);
        const packageQuantity = item.pricingModel === 'package'
          ? Number(item.packageCount || 1) * Number(item.packageSize || 1)
          : Number(item.copyCount || (item.assignments || [])
            .reduce((sum: number, assignment: any) => sum + Number(assignment.copies || 0), 0));
        const copyCount = Number.isSafeInteger(packageQuantity) && packageQuantity > 0
          ? packageQuantity
          : 0;
        const unitCostCents = costBySku.get(sku) ?? null;
        const calculatedLineCost = unitCostCents === null || !copyCount
          ? null
          : unitCostCents * copyCount;
        return {
          sku,
          productName: String(item.productName || item.nome || sku),
          copyCount,
          unitCostCents,
          lineCostCents: calculatedLineCost !== null &&
            Number.isSafeInteger(calculatedLineCost) && calculatedLineCost >= 0
            ? calculatedLineCost
            : null,
        };
      });
      const calculatedTotal = items.reduce((sum, item) => sum + Number(item.lineCostCents || 0), 0);
      const complete = items.length > 0 && Number.isSafeInteger(calculatedTotal) && items.every(item =>
        item.unitCostCents !== null && item.lineCostCents !== null);
      unitCostSnapshot = {
        version: 1,
        capturedAt: at,
        complete,
        items,
        totalCostCents: complete ? calculatedTotal : null,
      };
    }

    transaction.set(financialRef, {
      orderId,
      unitCostSnapshot,
      paymentMethod: payment.method,
      paymentStatus: payment.status,
      paypalFeeStatus: payment.paypalFeeStatus,
      paypalFeeCents: payment.paypalFeeStatus === 'known'
        ? payment.paypalFeeCents
        : null,
      paidAt: payment.status === 'paid' ? at : existing?.paidAt || null,
      updatedAt: at,
    }, { merge: true });
  }

  private buildPrintOrderFinancialRecord(
    orderId: string,
    order: any,
    financial: any,
    shipments: readonly any[],
    currentCosts: ReadonlyMap<string, number> = new Map(),
  ): PrintShopOrderFinancialRecord {
    const snapshot = financial?.unitCostSnapshot;
    let snapshotItems: PrintShopOrderFinancialItem[] = Array.isArray(snapshot?.items)
      ? snapshot.items.map((item: any) => ({
          sku: String(item.sku || ''),
          productName: String(item.productName || item.sku || ''),
          copyCount: Number(item.copyCount || 0),
          unitCostCents: Number.isSafeInteger(item.unitCostCents) && item.unitCostCents >= 0
            ? item.unitCostCents
            : null,
          lineCostCents: Number.isSafeInteger(item.lineCostCents) && item.lineCostCents >= 0
            ? item.lineCostCents
            : null,
        }))
      : [];
    let unitCostBasis: 'order_snapshot' | 'current_settings' = 'order_snapshot';
    let estimatedPrintCostCents = snapshot?.complete === true &&
      Number.isSafeInteger(snapshot.totalCostCents) && snapshot.totalCostCents >= 0
      ? snapshot.totalCostCents
      : null;
    if (estimatedPrintCostCents === null) {
      const orderItems = Array.isArray(order.printShop?.items) ? order.printShop.items : [];
      snapshotItems = orderItems.map((item: any, index: number) => {
        const sku = normalizeCatalogSku(item.sku);
        const historical = snapshotItems[index];
        const quantity = item.pricingModel === 'package'
          ? Number(item.packageCount || 1) * Number(item.packageSize || 1)
          : Number(item.copyCount || (item.assignments || [])
            .reduce((sum: number, assignment: any) => sum + Number(assignment.copies || 0), 0));
        const copyCount = Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 0;
        if (historical?.sku === sku && historical.copyCount === copyCount &&
          historical.unitCostCents !== null && historical.lineCostCents !== null) return historical;
        const unitCostCents = currentCosts.get(sku) ?? null;
        if (unitCostCents !== null) unitCostBasis = 'current_settings';
        const cost = unitCostCents === null || !copyCount ? null : unitCostCents * copyCount;
        return {
          sku,
          productName: String(item.productName || item.nome || sku),
          copyCount,
          unitCostCents,
          lineCostCents: cost !== null && Number.isSafeInteger(cost) && cost >= 0 ? cost : null,
        };
      });
      const total = snapshotItems.reduce((sum, item) => sum + (item.lineCostCents ?? 0), 0);
      if (snapshotItems.length > 0 && snapshotItems.every(item => item.lineCostCents !== null) &&
        Number.isSafeInteger(total)) estimatedPrintCostCents = total;
    }

    const shipmentRows = shipments.filter(shipment => shipment?.orderId === orderId);
    const legacySupplierCosts = Array.isArray(order.printShop?.supplierCosts)
      ? order.printShop.supplierCosts
      : [];
    const legacyCostByShipment = new Map(legacySupplierCosts.map((cost: any) => [
      String(cost.labShipmentId || ''),
      Number.isSafeInteger(cost.amountCents) && cost.amountCents >= 0
        ? cost.amountCents
        : null,
    ]));
    const supplierCostEntries = shipmentRows.map(shipment => {
      const stored = Number.isSafeInteger(shipment.costoImportoCents) && shipment.costoImportoCents >= 0
        ? shipment.costoImportoCents
        : legacyCostByShipment.get(String(shipment.id || '')) ?? null;
      return { id: String(shipment.id || ''), amountCents: stored };
    });
    const supplierCostCents = supplierCostEntries.some(entry => entry.amountCents !== null)
      ? supplierCostEntries.reduce((sum, entry) => sum + Number(entry.amountCents || 0), 0)
      : legacySupplierCosts.length
        ? legacySupplierCosts.reduce((sum: number, cost: any) =>
            sum + (Number.isSafeInteger(cost.amountCents) && cost.amountCents >= 0
              ? cost.amountCents
              : 0), 0)
        : null;
    const supplierCostComplete = shipmentRows.length > 0 &&
      supplierCostEntries.every(entry => entry.amountCents !== null);

    const paymentMethod = String(order.payment?.method || financial?.paymentMethod || 'paypal');
    const isPaypal = paymentMethod.toLowerCase() === 'paypal' ||
      Boolean(order.payment?.paypalCaptureId);
    const storedFeeStatus = financial?.paypalFeeStatus || order.payment?.paypalFeeStatus;
    const paypalFeeStatus = !isPaypal
      ? 'not_applicable'
      : storedFeeStatus === 'known' ||
          Number(order.payment?.paypalFeeCents ?? order.printShop?.paypalFeeCents) > 0
        ? 'known'
        : 'unknown';
    const paypalFeeCents = paypalFeeStatus === 'not_applicable'
      ? 0
      : paypalFeeStatus === 'known'
        ? Number.isSafeInteger(financial?.paypalFeeCents) && financial.paypalFeeCents >= 0
          ? financial.paypalFeeCents
          : Number(order.payment?.paypalFeeCents ?? order.printShop?.paypalFeeCents)
        : null;

    const fulfillmentMethod: PrintShopOrderFinancialRecord['fulfillmentMethod'] =
      order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup';
    const collectedCents = collectedPrintCents(order);
    const paid = ['paid', 'paid_action_required', 'partially_refunded', 'refunded']
      .includes(String(order.payment?.status || ''));
    const missingReasons: string[] = [];
    if (!snapshot && estimatedPrintCostCents === null) {
      missingReasons.push('Manca lo snapshot dei costi unitari alla data dell’ordine.');
    } else if (estimatedPrintCostCents === null) {
      missingReasons.push('Uno o più costi unitari non erano configurati al momento dell’ordine.');
    }
    if (!paid) missingReasons.push('L’ordine non risulta interamente incassato.');

    let productionCostCents: number | null = null;
    let productionCostBasis: 'actual' | 'estimated' | null = null;
    if (supplierCostComplete && supplierCostCents !== null) {
      productionCostCents = supplierCostCents;
      productionCostBasis = 'actual';
    } else if (shipmentRows.length > 0) {
      if (supplierCostEntries.some(entry => entry.amountCents !== null)) {
        missingReasons.push('Il costo consuntivo del laboratorio è incompleto.');
      } else {
        missingReasons.push('Manca il costo consuntivo del laboratorio.');
      }
    } else if (legacySupplierCosts.length > 0) {
      missingReasons.push('Il consuntivo storico del laboratorio non è completo o verificabile.');
    } else if (fulfillmentMethod === 'studio_pickup' && estimatedPrintCostCents !== null) {
      productionCostCents = estimatedPrintCostCents;
      productionCostBasis = 'estimated';
    } else if (fulfillmentMethod === 'shipping') {
      missingReasons.push('Mancano i costi consuntivi della spedizione/laboratorio.');
    }

    if (isPaypal && paypalFeeStatus === 'unknown') {
      missingReasons.push('La commissione PayPal effettiva non è disponibile.');
    }
    const marginComplete = paid &&
      estimatedPrintCostCents !== null && productionCostCents !== null &&
      paypalFeeCents !== null;
    const marginCents = marginComplete
      ? collectedCents - productionCostCents! - paypalFeeCents!
      : null;
    const dateValue = order.payment?.paidAt ||
      order.payment?.manualReceipt?.receivedAt ||
      order.submittedAt || order.createdAt;
    const dateMillis = timestampMillis(dateValue);
    const customerName = String(order.nomeCliente || order.customer?.name ||
      [order.customer?.firstName, order.customer?.lastName].filter(Boolean).join(' ') ||
      order.emailCliente || '');
    const orderNumber = String(order.orderNumber || orderId);
    const copyCount = snapshotItems.reduce((sum, item) => sum + item.copyCount, 0) ||
      Number(order.printShop?.copyCount || 0);

    return {
      orderId,
      orderNumber,
      customerName,
      date: dateMillis > 0 ? new Date(dateMillis).toISOString() : null,
      paymentMethod,
      paymentStatus: String(order.payment?.status || 'pending'),
      fulfillmentMethod,
      revenueCents: collectedCents,
      copyCount,
      items: snapshotItems,
      estimatedPrintCostCents,
      unitCostBasis,
      supplierCostCents,
      supplierCostComplete,
      productionCostCents,
      productionCostBasis,
      paypalFeeCents,
      marginCents,
      marginStatus: marginCents === null
        ? 'incomplete'
        : productionCostBasis === 'actual' ? 'actual' : 'estimated',
      missingReasons: [...new Set(missingReasons)],
    };
  }

  private async currentPrintUnitCosts(): Promise<Map<string, number>> {
    const snapshot = await this.deps.db.collection('printShopUnitCosts').get();
    const costs = new Map<string, number>();
    for (const doc of snapshot.docs) {
      const data = doc.data();
      if (Number.isSafeInteger(data?.unitCostCents) && data.unitCostCents >= 0) {
        costs.set(normalizeCatalogSku(doc.id), data.unitCostCents);
      }
    }
    return costs;
  }

  async adminPrintShopFinancialReport(): Promise<PrintShopOrderFinancialRecord[]> {
    const [ordersSnapshot, financialSnapshot, shipmentSnapshot, currentCosts] = await Promise.all([
      this.deps.db.collection('orders').where('orderType', '==', 'print_shop').get(),
      this.deps.db.collection('printShopOrderFinancials').get(),
      this.deps.db.collection('labShipments').where('sourceType', '==', 'print_shop').get(),
      this.currentPrintUnitCosts(),
    ]);
    const financialByOrder = new Map(financialSnapshot.docs.map((doc: any) =>
      [doc.id, doc.data()]));
    const shipments = shipmentSnapshot.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
    return ordersSnapshot.docs
      .filter((doc: any) => {
        const order = doc.data();
        if (hasPrintFinancialActivity(order)) return true;
        const fulfillmentStatus = String(order.fulfillment?.status || '');
        const legacyStatus = String(order.stato || '');
        return !['draft', 'awaiting_payment', 'cancelled'].includes(fulfillmentStatus) &&
          !['bozza', 'annullato'].includes(legacyStatus) &&
          order.payment?.status !== 'pending';
      })
      .map((doc: any) => this.buildPrintOrderFinancialRecord(
        doc.id,
        doc.data(),
        financialByOrder.get(doc.id),
        shipments,
        currentCosts,
      ))
      .sort((a: PrintShopOrderFinancialRecord, b: PrintShopOrderFinancialRecord) =>
        (Date.parse(b.date || '') || 0) - (Date.parse(a.date || '') || 0));
  }

  async adminOrders(filters: {
    status?: string;
    paymentStatus?: string;
    limit?: number;
  } = {}): Promise<any[]> {
    const snapshot = await this.deps.db
      .collection('orders')
      .where('orderType', '==', 'print_shop')
      .get();
    return snapshot.docs
      .map((doc: any) => {
        const order = sanitizeAdminPrintOrder(doc.data());
        const collectedCents = collectedPrintCents(order);
        return { id: doc.id, ...order, payment: { ...order.payment, collectedCents,
          dueCents: Math.max(0, Number(order.totals?.totalCents || 0) - collectedCents) } };
      })
      .filter((order: any) => order.adminVisibility?.hidden !== true)
      .filter((order: any) =>
        !filters.status || order.fulfillment?.status === filters.status,
      )
      .filter((order: any) =>
        !filters.paymentStatus || order.payment?.status === filters.paymentStatus,
      )
      .sort((a: any, b: any) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt))
      .slice(0, Math.min(Math.max(filters.limit || 100, 1), 250));
  }

  async adminOrder(orderId: string): Promise<any> {
    const order = await this.requirePrintOrder(orderId);
    const [assets, financialDoc, shipmentSnapshot, currentCosts] = await Promise.all([
      this.listAssets(orderId),
      this.deps.db.collection('printShopOrderFinancials').doc(orderId).get(),
      this.deps.db.collection('labShipments')
        .where('sourceType', '==', 'print_shop')
        .where('orderId', '==', orderId)
        .get(),
      this.currentPrintUnitCosts(),
    ]);
    const shipments = shipmentSnapshot.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
    const financials = this.buildPrintOrderFinancialRecord(
      orderId,
      order,
      financialDoc.exists ? financialDoc.data() : undefined,
      shipments,
      currentCosts,
    );
    let reason = '';
    try {
      await this.deps.db.runTransaction(async (tx: any) => {
        const fresh = await tx.get(this.deps.db.collection('orders').doc(orderId));
        await this.assertDeferredCandidate(tx, orderId, fresh.data(), this.now());
      });
    } catch (error: any) {
      if (!(error instanceof PrintShopHttpError)) throw error;
      reason = error.message;
    }
    let acceptanceReason = '';
    const needsManualAcceptance = !!reason && !order.printShop?.adminAcceptance &&
      ['draft', 'awaiting_payment'].includes(order.fulfillment?.status);
    if (needsManualAcceptance) {
      try {
        await this.deps.db.runTransaction(async (tx: any) => {
          const fresh = await tx.get(this.deps.db.collection('orders').doc(orderId));
          await this.assertDeferredCandidate(tx, orderId, fresh.data(), this.now(),
            { acceptingDraft: true, lowResolutionConfirmed: true });
        });
      } catch (error: any) {
        if (!(error instanceof PrintShopHttpError)) throw error;
        acceptanceReason = error.message;
      }
    }
    // Do not advertise an action that the write endpoint will refuse because
    // PayPal already has an approval/capture (or cannot be verified).
    if (!reason || (needsManualAcceptance && !acceptanceReason)) {
      try {
        await this.deferredPaypalGuard(order);
      } catch (error: any) {
        if (!(error instanceof PrintShopHttpError)) throw error;
        reason = error.message;
        acceptanceReason = error.message;
      }
    }
    const safeOrder = sanitizeAdminPrintOrder(order);
    return {
      ...safeOrder,
      payment: { ...safeOrder.payment, collectedCents: collectedPrintCents(order),
        dueCents: Math.max(0, Number(order.totals?.totalCents || 0) - collectedPrintCents(order)) },
      printShopFinancials: financials,
      assets: assets.map(publicAsset),
      manualAcceptanceEligibility: {
        canAccept: needsManualAcceptance && !acceptanceReason,
        reason: acceptanceReason,
        requiresLowResolutionConfirmation: !!order.printShop?.qualityWarnings?.length,
        snapshotHash: manualAcceptanceSnapshotHash(order),
      },
      deferredPaymentEligibility: {
        canAuthorize: !reason && order.fulfillment?.status !== 'cancelled',
        canRestore: !reason && order.fulfillment?.status === 'cancelled',
        reason: reason || (order.fulfillment?.status === 'cancelled'
          ? 'Conferma separatamente il ripristino, poi autorizza il pagamento alla consegna.'
          : ''),
      },
    };
  }

  /** Reads every financial/asset guard before any transactional write. */
  private async assertDeferredCandidate(tx: any, orderId: string, order: any, now: Timestamp,
    options: { acceptingDraft?: boolean; lowResolutionConfirmed?: boolean } = {}) {
    assertDeferredCandidateData(order, now.toMillis(), options);
    const financialRecords = await Promise.all([
      tx.get(this.deps.db.collection('printShopPaymentCaptures').where('orderId', '==', orderId)),
      tx.get(this.deps.db.collection('printShopPaymentRefunds').where('orderId', '==', orderId)),
      tx.get(this.deps.db.collection('cashMovements').where('orderId', '==', orderId)),
    ]);
    if (financialRecords.some(record => !record.empty)) {
      throw new PrintShopHttpError(409, 'financial_operation_exists',
        'Esiste un incasso PayPal: riconcilia il pagamento. Per file non recuperabili serve un nuovo ordine.');
    }
    if (!options.acceptingDraft && order.printShop?.adminAcceptance) {
      const adminAcceptance = order.printShop.adminAcceptance;
      assertDocumentId(adminAcceptance.recordId, 'recordId');
      const proof = await tx.get(this.deps.db.collection('orders').doc(orderId)
        .collection('adminAcceptances').doc(adminAcceptance.recordId));
      if (!hasBoundAdminAcceptance(order) || !proof.exists ||
        stableStringify(proof.data()) !== stableStringify(adminAcceptance)) {
        throw new PrintShopHttpError(409, 'order_incomplete',
          'La presa in carico amministrativa non corrisponde più all’ordine: verifica il riepilogo.');
      }
    } else if (!options.acceptingDraft) {
      const legal = order.legal;
      const attempt = Number(order.payment?.attempt || order.printShop?.paypalAttempt || 0);
      const proof = await tx.get(this.deps.db.collection('orders').doc(orderId)
        .collection('legalAcceptances').doc(hashId(
          `${order.quoteFingerprint}:${legal.manifestHash}:${legal.sellerSnapshotHash}:${attempt}`,
        )));
      const acceptance = proof.data();
      if (!proof.exists || acceptance?.termsAccepted !== true || acceptance?.privacyAccepted !== true ||
        acceptance?.personalizedProductionAccepted !== true ||
        acceptance?.quoteFingerprint !== order.quoteFingerprint ||
        acceptance?.totalCents !== order.totals.totalCents || acceptance?.paymentAttempt !== attempt ||
        (acceptance?.frozenQuoteHash && acceptance.frozenQuoteHash !== frozenPrintQuoteHash(order))) {
        throw new PrintShopHttpError(409, 'order_incomplete',
          'Manca la finalizzazione dei consensi dell’ordine: completa il checkout prima dell’autorizzazione.');
      }
    }
    const ids = referencedAssetIds(order);
    const docs = await Promise.all(ids.map(id => {
      assertDocumentId(id, 'assetId');
      return tx.get(this.deps.db.collection('orders').doc(orderId).collection('assets').doc(id));
    }));
    await mapWithConcurrency(docs, 8, async (doc: any) => {
      const asset = doc.data();
      if (!doc.exists || asset?.status !== 'ready' || asset?.assetsPurgedAt ||
        asset?.deleteClaimToken || asset?.retentionCustomTime ||
        !asset?.storagePath?.startsWith(`print-orders/${order.ownerUid}/${orderId}/`)) {
        throw new PrintShopHttpError(409, 'originals_unavailable',
          'Gli originali non sono utilizzabili o sono destinati alla cancellazione: crea un nuovo ordine.');
      }
      try {
        const [metadata] = await this.deps.storage.bucket().file(asset.storagePath).getMetadata();
        if (metadata.customTime || Number(metadata.size) <= 0) throw new Error('unsafe original');
      } catch {
        throw new PrintShopHttpError(409, 'originals_unavailable',
          'Originali mancanti o già destinati alla cancellazione: crea un nuovo ordine.');
      }
    });
  }

  private async deferredPaypalGuard(order: any, collecting = false): Promise<string | undefined> {
    const paypalId = order.payment?.paypalOrderId;
    if (!paypalId) return undefined;
    let provider: PayPalOrderResponse;
    try {
      provider = await this.deps.paypal.getOrder(paypalId);
    } catch (error) {
      throw mapPayPalError(error);
    }
    const status = String(provider.status || '').toUpperCase();
    if (provider.id !== paypalId || extractCompletedCapture(provider) ||
      !['CREATED', 'VOIDED', 'EXPIRED'].includes(status)) {
      throw new PrintShopHttpError(409, 'paypal_payment_unresolved',
        collecting
          ? 'PayPal ha un pagamento approvato, acquisito o non verificabile: riconcilialo prima di registrare un incasso manuale.'
          : 'PayPal ha un pagamento approvato o acquisito. Riconcilia il pagamento prima di autorizzare o ripristinare l’ordine.');
    }
    // CREATED has no payer approval. Deferred orders cannot initiate a new
    // capture through our endpoint. Retain provider IDs so a genuine late
    // capture is accounted for and flagged, never substituted for the receipt.
    return paypalId;
  }

  /** Offline instructions are admin evidence, never fabricated customer legal consent. */
  async acceptDraftManually(orderId: string, adminEmail: string, input: {
    note: string; confirmed: boolean; expectedQuoteFingerprint: string;
    expectedSnapshotHash: string; expectedTotalCents: number; lowResolutionConfirmed?: boolean;
  }): Promise<any> {
    const note = requiredPaymentNote(input);
    const by = normalizeRequiredEmail(adminEmail);
    const initial = await this.requirePrintOrder(orderId);
    const assertExpected = (order: any) => {
      if (!order || !Number.isSafeInteger(input.expectedTotalCents) || input.expectedTotalCents <= 0 ||
        order.quoteFingerprint !== input.expectedQuoteFingerprint ||
        order.totals?.totalCents !== input.expectedTotalCents ||
        manualAcceptanceSnapshotHash(order) !== input.expectedSnapshotHash) {
        throw new PrintShopHttpError(409, 'order_changed',
          'Configurazione, prezzo o consegna sono cambiati: aggiorna il dettaglio e verifica nuovamente.');
      }
    };
    assertExpected(initial);
    const paypalId = initial.printShop?.adminAcceptance ? undefined : await this.deferredPaypalGuard(initial);
    const ref = this.deps.db.collection('orders').doc(orderId);
    const now = this.now();
    await this.deps.db.runTransaction(async (tx: any) => {
      const doc = await tx.get(ref);
      const order = doc.data();
      assertExpected(order);
      if (order.printShop?.adminAcceptance) {
        const acceptance = order.printShop.adminAcceptance;
        assertDocumentId(acceptance.recordId, 'recordId');
        const proof = await tx.get(ref.collection('adminAcceptances').doc(acceptance.recordId));
        if (!hasBoundAdminAcceptance(order) || !proof.exists ||
          stableStringify(proof.data()) !== stableStringify(acceptance)) {
          throw new PrintShopHttpError(409, 'order_incomplete', 'Presa in carico non verificabile.');
        }
        return;
      }
      if (!['draft', 'awaiting_payment'].includes(order.fulfillment?.status)) {
        throw new PrintShopHttpError(409, 'order_locked',
          'Puoi accettare manualmente solo una bozza non annullata e senza incassi.');
      }
      await this.assertDeferredCandidate(tx, orderId, order, now, {
        acceptingDraft: true, lowResolutionConfirmed: input.lowResolutionConfirmed === true,
      });
      if (order.payment?.paypalOrderId !== paypalId) {
        throw new PrintShopHttpError(409, 'order_changed', 'Il pagamento è cambiato: aggiorna il dettaglio.');
      }
      const acceptance = {
        version: 1, source: 'offline_request', acceptedAt: now, by, note,
        quoteFingerprint: order.quoteFingerprint, snapshotHash: manualAcceptanceSnapshotHash(order),
        amountCents: order.totals.totalCents,
        lowResolutionConfirmed: !!order.printShop?.qualityWarnings?.length,
        recordId: hashId(`offline:${order.quoteFingerprint}:${manualAcceptanceSnapshotHash(order)}`),
      };
      tx.set(ref.collection('adminAcceptances').doc(acceptance.recordId), acceptance);
      tx.update(ref, {
        'printShop.adminAcceptance': acceptance,
        'printShop.lowResolutionAccepted': true,
        'printShop.lowResolutionAcceptedFingerprint': order.quoteFingerprint,
        fulfillment: { ...order.fulfillment, status: 'awaiting_payment', history: [
          ...(order.fulfillment?.history || []),
          { from: order.fulfillment?.status, to: 'awaiting_payment', at: now, by, note,
            action: 'draft_accepted_manually' },
        ] },
        retention: { status: 'production', assetRetentionDays: this.retentionDays },
        'printRecovery.stoppedAt': now,
        printRecoveryDueAt: FieldValue.delete(),
        updatedAt: now,
      });
    });
    await this.sendCustomerNotificationBestEffort(orderId, 'manual_acceptance');
    return this.adminOrder(orderId);
  }

  async authorizeDeferredPayment(
    orderId: string, adminEmail: string, input: { note: string; confirmed: boolean },
  ): Promise<any> {
    const note = requiredPaymentNote(input);
    const initial = await this.requirePrintOrder(orderId);
    if (initial.fulfillment?.status === 'cancelled') {
      throw new PrintShopHttpError(409, 'restore_required', 'Ripristina separatamente l’ordine prima di autorizzarlo.');
    }
    if (hasPrintProductionPayment(initial) && initial.payment.status === 'deferred') {
      return this.adminOrder(orderId);
    }
    const paypalId = await this.deferredPaypalGuard(initial);
    const ref = this.deps.db.collection('orders').doc(orderId);
    const now = this.now();
    await this.deps.db.runTransaction(async (tx: any) => {
      const doc = await tx.get(ref);
      const order = doc.data();
      if (order?.fulfillment?.status === 'cancelled') {
        throw new PrintShopHttpError(409, 'restore_required',
          'Ordine annullato: conferma prima il ripristino sicuro. Se i file non sono utilizzabili serve un nuovo ordine.');
      }
      if (hasPrintProductionPayment(order || {}) && order.payment.status === 'deferred') return;
      await this.assertDeferredCandidate(tx, orderId, order, now);
      if (order.payment?.paypalOrderId !== paypalId) {
        throw new PrintShopHttpError(409, 'order_changed', 'Il pagamento è cambiato: aggiorna il dettaglio.');
      }
      await this.capturePrintUnitCostSnapshot(tx, orderId, order, now, {
        method: 'pay_on_delivery',
        status: 'deferred',
        paypalFeeStatus: 'not_applicable',
        paypalFeeCents: 0,
      });
      const by = normalizeRequiredEmail(adminEmail);
      const authorization = { authorizedAt: now, by, note,
        amountCents: order.totals.totalCents, quoteFingerprint: order.quoteFingerprint };
      tx.update(ref, {
        payment: { ...order.payment, method: 'pay_on_delivery', status: 'deferred',
          deferredAuthorization: authorization, collectedCents: 0, dueCents: order.totals.totalCents },
        fulfillment: { ...order.fulfillment, status: 'submitted', history: [
          ...(order.fulfillment?.history || []),
          { from: order.fulfillment?.status, to: 'submitted', at: now, by, note,
            action: 'deferred_payment_authorized' },
        ] },
        retention: { status: 'production', assetRetentionDays: this.retentionDays },
        stato: 'in_lavorazione', saldo: centsToEuros(order.totals.totalCents), acconto: 0,
        submittedAt: order.submittedAt || now, updatedAt: now,
      });
    });
    await this.sendCustomerNotificationBestEffort(orderId, 'order_confirmed');
    return this.adminOrder(orderId);
  }

  async restoreDeferredCandidate(
    orderId: string, adminEmail: string, input: { note: string; confirmed: boolean },
  ): Promise<any> {
    const note = requiredPaymentNote(input);
    const initial = await this.requirePrintOrder(orderId);
    const paypalId = await this.deferredPaypalGuard(initial);
    const ref = this.deps.db.collection('orders').doc(orderId);
    const now = this.now();
    await this.deps.db.runTransaction(async (tx: any) => {
      const doc = await tx.get(ref);
      const order = doc.data();
      if (order?.fulfillment?.status !== 'cancelled') {
        throw new PrintShopHttpError(409, 'restore_not_required', 'L’ordine non è annullato: aggiorna il dettaglio.');
      }
      await this.assertDeferredCandidate(tx, orderId, order, now);
      if (order.payment?.paypalOrderId !== paypalId) {
        throw new PrintShopHttpError(409, 'order_changed', 'Il pagamento è cambiato: aggiorna il dettaglio.');
      }
      const { cancelledAt: _cancelledAt, cancellationReason: _reason, ...fulfillment } = order.fulfillment;
      tx.update(ref, {
        fulfillment: { ...fulfillment, status: 'awaiting_payment',
          history: [...(order.fulfillment?.history || []), {
            from: 'cancelled', to: 'awaiting_payment', action: 'order_restored',
            at: now, by: normalizeRequiredEmail(adminEmail), note,
          }] },
        'payment.status': 'pending', 'payment.method': 'paypal',
        'payment.deferredAuthorization': FieldValue.delete(),
        retention: this.draftRetention(now, order), stato: 'bozza', updatedAt: now,
      });
    });
    await this.sendCustomerNotificationBestEffort(orderId, 'order_restored');
    return this.adminOrder(orderId);
  }

  async collectDeferredPayment(orderId: string, adminEmail: string, input: {
    method: PrintShopManualPaymentMethod; receivedAt: string; note: string; confirmed: boolean;
  }): Promise<any> {
    const note = requiredPaymentNote(input);
    const now = this.now();
    const receivedMillis = Date.parse(input.receivedAt);
    if (!['cash', 'card', 'bank_transfer', 'other'].includes(input.method) ||
      !Number.isFinite(receivedMillis) || receivedMillis > now.toMillis() ||
      receivedMillis < Date.UTC(2000, 0, 1)) {
      throw new PrintShopHttpError(400, 'invalid_receipt', 'Indica un metodo e una data di incasso valida, non futura.');
    }
    const initial = await this.requirePrintOrder(orderId);
    const replay = (order: any) => {
      const receipt = order?.payment?.manualReceipt;
      if (!receipt) return false;
      if (receipt.method !== input.method || receipt.note !== note ||
        timestampMillis(receipt.receivedAt) !== receivedMillis) {
        throw new PrintShopHttpError(409, 'receipt_already_recorded', 'L’incasso è già registrato: non verrà duplicato.');
      }
      return true;
    };
    if (replay(initial)) return this.adminOrder(orderId);
    const paypalId = await this.deferredPaypalGuard(initial, true);
    const ref = this.deps.db.collection('orders').doc(orderId);
    const cashRef = this.deps.db.collection('cashMovements').doc(`print_manual_${hashId(orderId).slice(0, 32)}`);
    await this.deps.db.runTransaction(async (tx: any) => {
      const doc = await tx.get(ref);
      const order = doc.data();
      if (replay(order)) return;
      if (!hasPrintProductionPayment(order || {}) || order.payment?.status !== 'deferred' ||
        order.fulfillment?.status === 'cancelled' || hasPrintFinancialActivity(order) ||
        order.payment?.paypalOrderId !== paypalId) {
        throw new PrintShopHttpError(409, 'manual_receipt_not_allowed',
          'L’ordine non è autorizzato o esiste un pagamento/capture da riconciliare. Nessun incasso registrato.');
      }
      const cashDoc = await tx.get(cashRef);
      const captures = await tx.get(this.deps.db.collection('printShopPaymentCaptures').where('orderId', '==', orderId));
      const financialRef = this.deps.db.collection('printShopOrderFinancials').doc(orderId);
      const financialDoc = await tx.get(financialRef);
      const clientRef = order.clienteId ? this.deps.db.collection('clienti').doc(order.clienteId) : undefined;
      const client = clientRef ? await tx.get(clientRef) : undefined;
      if (cashDoc.exists || !captures.empty) {
        throw new PrintShopHttpError(409, 'receipt_already_recorded', 'Esiste già un incasso: riconcilia il pagamento.');
      }
      const amountCents = order.totals.totalCents;
      const amount = centsToEuros(amountCents);
      const receivedAt = Timestamp.fromMillis(receivedMillis);
      const by = normalizeRequiredEmail(adminEmail);
      const receipt = { method: input.method, receivedAt, recordedAt: now, by, note, amountCents };
      tx.update(ref, {
        payment: { ...order.payment, method: input.method, status: 'paid', paidAt: receivedAt,
          amountCents, collectedCents: amountCents, dueCents: 0,
          paypalFeeStatus: 'not_applicable', manualReceipt: receipt },
        transactions: [...(order.transactions || []), {
          tipo: 'saldo', importo: amount, metodo: input.method, data: receivedAt, note,
          cashMovementId: cashRef.id, provider: 'manual', recordedBy: by,
        }],
        acconto: amount, saldo: 0, metodoPagamentoSaldo: input.method, dataSaldo: receivedAt,
        'fulfillment.history': [...(order.fulfillment?.history || []), {
          action: 'manual_payment_collected', at: now, by, note, amountCents,
        }],
        updatedAt: now,
      });
      tx.set(financialRef, {
        orderId,
        paymentMethod: input.method,
        paymentStatus: 'paid',
        paypalFeeStatus: 'not_applicable',
        paypalFeeCents: 0,
        paidAt: receivedAt,
        updatedAt: now,
      }, { merge: true });
      tx.set(cashRef, { tipo: 'entrata', categoria: 'Vendita stampe online', importo: amount,
        descrizione: `Shop stampe ${order.orderNumber}`, data: receivedAt,
        metodoPagamento: input.method, note, orderId, clienteId: order.clienteId || null,
        origine: 'print_shop', origineTema: 'print_shop', origineRef: orderId,
        sourceType: 'print_shop', provider: 'manual', createdBy: by, createdAt: now, updatedAt: now });
      if (clientRef && client?.exists) tx.update(clientRef, {
        'financials.totalRevenue': FieldValue.increment(amount),
        'financials.totalOrders': FieldValue.increment(1), updatedAt: now,
      });
    });
    await this.sendCustomerNotificationBestEffort(orderId, 'payment_confirmed');
    return this.adminOrder(orderId);
  }

  async acceptDraftAndCollectPayment(orderId: string, adminEmail: string, input: {
    method: PrintShopManualPaymentMethod;
    receivedAt: string;
    note: string;
    confirmed: boolean;
    expectedQuoteFingerprint: string;
    expectedSnapshotHash: string;
    expectedTotalCents: number;
    lowResolutionConfirmed?: boolean;
  }): Promise<any> {
    const note = requiredPaymentNote(input);
    const now = this.now();
    const receivedMillis = Date.parse(input.receivedAt);
    if (!['cash', 'card', 'bank_transfer', 'other'].includes(input.method) ||
      !Number.isFinite(receivedMillis) || receivedMillis > now.toMillis() ||
      receivedMillis < Date.UTC(2000, 0, 1)) {
      throw new PrintShopHttpError(400, 'invalid_receipt', 'Indica un metodo e una data di incasso valida, non futura.');
    }

    const initial = await this.requirePrintOrder(orderId);
    const replay = (order: any) => {
      const receipt = order?.payment?.manualReceipt;
      if (!receipt) return false;
      if (receipt.method !== input.method || receipt.note !== note ||
        timestampMillis(receipt.receivedAt) !== receivedMillis) {
        throw new PrintShopHttpError(409, 'receipt_already_recorded', 'L’incasso è già registrato: non verrà duplicato.');
      }
      return true;
    };
    if (replay(initial)) return this.adminOrder(orderId);
    const assertExpected = (order: any) => {
      if (!order || !Number.isSafeInteger(input.expectedTotalCents) || input.expectedTotalCents <= 0 ||
        order.quoteFingerprint !== input.expectedQuoteFingerprint ||
        order.totals?.totalCents !== input.expectedTotalCents ||
        manualAcceptanceSnapshotHash(order) !== input.expectedSnapshotHash) {
        throw new PrintShopHttpError(409, 'order_changed',
          'Configurazione, prezzo o consegna sono cambiati: aggiorna il dettaglio e verifica nuovamente.');
      }
      if (order.printShop?.adminAcceptance) {
        throw new PrintShopHttpError(409, 'order_already_accepted',
          'L’ordine è già stato preso in carico: aggiorna il dettaglio prima di registrare l’incasso.');
      }
      if (!['draft', 'awaiting_payment'].includes(order.fulfillment?.status) ||
        !['pending', 'failed', 'expired'].includes(order.payment?.status)) {
        throw new PrintShopHttpError(409, 'manual_receipt_not_allowed',
          'Questo ordine non è una bozza in attesa di incasso manuale. Aggiorna il dettaglio e riconcilia il pagamento.');
      }
    };
    assertExpected(initial);
    const paypalId = await this.deferredPaypalGuard(initial, true);
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const cashRef = this.deps.db.collection('cashMovements').doc(`print_manual_${hashId(orderId).slice(0, 32)}`);
    const receivedAt = Timestamp.fromMillis(receivedMillis);

    await this.deps.db.runTransaction(async (tx: any) => {
      const doc = await tx.get(orderRef);
      const order = doc.data();
      if (replay(order)) return;
      assertExpected(order);
      await this.assertDeferredCandidate(tx, orderId, order, now, {
        acceptingDraft: true,
        lowResolutionConfirmed: input.lowResolutionConfirmed === true,
      });
      if (order.payment?.paypalOrderId !== paypalId) {
        throw new PrintShopHttpError(409, 'order_changed', 'Il pagamento è cambiato: aggiorna il dettaglio.');
      }

      const [cashDoc, captures, client] = await Promise.all([
        tx.get(cashRef),
        tx.get(this.deps.db.collection('printShopPaymentCaptures').where('orderId', '==', orderId)),
        order.clienteId ? tx.get(this.deps.db.collection('clienti').doc(order.clienteId)) : Promise.resolve(undefined),
      ]);
      if (cashDoc.exists || !captures.empty) {
        throw new PrintShopHttpError(409, 'receipt_already_recorded', 'Esiste già un incasso: riconcilia il pagamento.');
      }

      // Snapshot, presa in carico, ordine e cassa vengono registrati nella stessa transazione.
      await this.capturePrintUnitCostSnapshot(tx, orderId, order, now, {
        method: input.method,
        status: 'paid',
        paypalFeeStatus: 'not_applicable',
        paypalFeeCents: 0,
      });

      const amountCents = order.totals.totalCents;
      const amount = centsToEuros(amountCents);
      const by = normalizeRequiredEmail(adminEmail);
      const snapshotHash = manualAcceptanceSnapshotHash(order);
      const acceptance = {
        version: 1,
        source: 'offline_request',
        acceptedAt: now,
        by,
        note,
        quoteFingerprint: order.quoteFingerprint,
        snapshotHash,
        amountCents,
        lowResolutionConfirmed: !!order.printShop?.qualityWarnings?.length,
        recordId: hashId(`offline:${order.quoteFingerprint}:${snapshotHash}`),
      };
      const receipt = { method: input.method, receivedAt, recordedAt: now, by, note, amountCents };
      const fromStatus = order.fulfillment.status;

      tx.set(orderRef.collection('adminAcceptances').doc(acceptance.recordId), acceptance);
      tx.update(orderRef, {
        'printShop.adminAcceptance': acceptance,
        'printShop.lowResolutionAccepted': true,
        'printShop.lowResolutionAcceptedFingerprint': order.quoteFingerprint,
        payment: {
          ...order.payment,
          method: input.method,
          status: 'paid',
          paidAt: receivedAt,
          amountCents,
          collectedCents: amountCents,
          dueCents: 0,
          paypalFeeStatus: 'not_applicable',
          manualReceipt: receipt,
        },
        transactions: [...(order.transactions || []), {
          tipo: 'saldo', importo: amount, metodo: input.method, data: receivedAt, note,
          cashMovementId: cashRef.id, provider: 'manual', recordedBy: by,
        }],
        fulfillment: {
          ...order.fulfillment,
          status: 'submitted',
          history: [
            ...(order.fulfillment?.history || []),
            { from: fromStatus, to: 'awaiting_payment', at: now, by, note, action: 'draft_accepted_manually' },
            { from: 'awaiting_payment', to: 'submitted', at: now, by, note, amountCents,
              action: 'manual_payment_collected' },
          ],
        },
        retention: { status: 'production', assetRetentionDays: this.retentionDays },
        'printRecovery.stoppedAt': now,
        printRecoveryDueAt: FieldValue.delete(),
        stato: 'in_lavorazione',
        acconto: amount,
        saldo: 0,
        metodoPagamentoSaldo: input.method,
        dataSaldo: receivedAt,
        updatedAt: now,
      });
      tx.set(cashRef, {
        tipo: 'entrata',
        categoria: 'Vendita stampe online',
        importo: amount,
        descrizione: `Shop stampe ${order.orderNumber}`,
        data: receivedAt,
        metodoPagamento: input.method,
        note,
        orderId,
        clienteId: order.clienteId || null,
        origine: 'print_shop',
        origineTema: 'print_shop',
        origineRef: orderId,
        sourceType: 'print_shop',
        provider: 'manual',
        createdBy: by,
        createdAt: now,
        updatedAt: now,
      });
      if (order.clienteId && client?.exists) {
        tx.update(this.deps.db.collection('clienti').doc(order.clienteId), {
          'financials.totalRevenue': FieldValue.increment(amount),
          'financials.totalOrders': FieldValue.increment(1),
          updatedAt: now,
        });
      }
    });

    await this.sendCustomerNotificationBestEffort(orderId, 'payment_confirmed');
    return this.adminOrder(orderId);
  }

  async removeAdminOrder(orderId: string, adminEmail: string): Promise<{
    success: true;
    financialRecordRetained: boolean;
  }> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const now = this.now();
    let financialRecordRetained = false;
    let notifyCancellation = false;
    await this.deps.db.runTransaction(async (transaction: any) => {
      notifyCancellation = false;
      const doc = await transaction.get(orderRef);
      if (!doc.exists || doc.data()?.orderType !== 'print_shop') {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      const order = doc.data();
      financialRecordRetained = ['paid', 'paid_action_required', 'partially_refunded', 'refunded']
        .includes(order.payment?.status);
      const update: any = {
        adminVisibility: {
          hidden: true,
          hiddenAt: now,
          hiddenBy: adminEmail,
          financialRecordRetained,
        },
        updatedAt: now,
      };
      if (!financialRecordRetained) {
        notifyCancellation = order.fulfillment?.status !== 'cancelled' &&
          Boolean(order.legal?.termsAcceptedAt || order.printShop?.adminAcceptance);
        update.payment = {
          ...order.payment,
          method: 'paypal',
          status: 'expired',
          cancelledAt: now,
        };
        update.fulfillment = {
          ...order.fulfillment,
          method: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
          status: 'cancelled',
          cancelledAt: now,
          cancellationReason: 'admin_deleted_unpaid_order',
        };
        update.retention = {
          status: 'scheduled',
          reason: 'cancelled',
          assetRetentionDays: 0,
          deleteAfter: now,
        };
        update.stato = 'annullato';
      }
      transaction.update(orderRef, update);
    });
    if (notifyCancellation) await this.sendCustomerNotificationBestEffort(orderId, 'cancelled');
    if (!financialRecordRetained) {
      await this.purgeExpiredAssets().catch(() => undefined);
      await this.cleanupTerminalLabShipments(orderId).catch(() => undefined);
    }
    return { success: true, financialRecordRetained };
  }

  async updateAdminStatus(
    orderId: string,
    status: PrintShopFulfillmentStatus,
    adminEmail: string,
    note?: string,
  ): Promise<any> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const now = this.now();
    let changed = false;
    await this.deps.db.runTransaction(async (transaction: any) => {
      changed = false;
      const doc = await transaction.get(orderRef);
      if (!doc.exists || doc.data()?.orderType !== 'print_shop') {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      const order = doc.data();
      const current = order.fulfillment?.status as PrintShopFulfillmentStatus;
      if (current === status) return;
      if (!ADMIN_TRANSITIONS[current]?.includes(status)) {
        throw new PrintShopHttpError(
          409,
          'invalid_status_transition',
          `Passaggio di stato non consentito: ${current} → ${status}`,
        );
      }
      if (status !== 'cancelled' && !hasPrintProductionPayment(order)) {
        throw new PrintShopHttpError(409, 'payment_required', 'Il pagamento anticipato non risulta acquisito');
      }
      if (status === 'cancelled' && order.payment?.status === 'paid') {
        throw new PrintShopHttpError(
          409,
          'refund_required',
          'Rimborsa il pagamento PayPal prima di annullare l’ordine',
        );
      }
      const history = Array.isArray(order.fulfillment?.history)
        ? order.fulfillment.history
        : [];
      const fulfillment: any = {
        ...order.fulfillment,
        status,
        history: [
          ...history,
          {
            from: current,
            to: status,
            at: now,
            by: adminEmail,
            ...(cleanText(note, 500) ? { note: cleanText(note, 500) } : {}),
          },
        ],
      };
      const update: any = {
        fulfillment,
        stato: compatibilityStatus(status),
        updatedAt: now,
      };
      if (status === 'ready_for_pickup') fulfillment.readyAt = now;
      if (status === 'delivered') {
        fulfillment.deliveredAt = now;
        update.retention = {
          assetRetentionDays: this.retentionDays,
          deleteAfter: Timestamp.fromMillis(
            now.toMillis() + this.retentionDays * 24 * 60 * 60 * 1000,
          ),
          status: 'scheduled',
          reason: 'delivered',
          gcsLifecycle: {
            status: 'pending',
            queuedAt: now,
            prefix: 'print-orders/',
          },
        };
      } else if (status === 'cancelled') {
        fulfillment.cancelledAt = now;
        update.retention = this.cancelledRetention(now, 'cancelled');
      }
      transaction.update(orderRef, update);
      changed = true;
    });
    if (changed && CUSTOMER_STATUS_NOTIFICATIONS.has(status as CustomerNotificationKind)) {
      await this.sendCustomerNotificationBestEffort(orderId, status as CustomerNotificationKind);
    } else if (changed && status === 'submitted') {
      await this.sendCustomerNotificationBestEffort(orderId, 'order_confirmed');
    }
    if (status === 'delivered') {
      void this.armGcsLifecycleForDeliveredOrder(orderId, now).catch(error => {
        console.error('⚠️ [PrintShop] customTime lifecycle GCS non impostato:', error);
      });
    }
    if (status === 'cancelled') {
      await this.cleanupTerminalLabShipments(orderId).catch(error => {
        console.error('⚠️ [PrintShop] cleanup laboratorio dopo annullamento fallito:', error);
      });
    }
    return this.adminOrder(orderId);
  }

  async recordOutsidePlatformDelivery(
    orderId: string,
    adminEmail: string,
    input: { confirmed: true; note: string; notifyCustomer: boolean },
  ): Promise<{
    order: any;
    idempotentReplay: boolean;
    notification: { sent: boolean; skipped: boolean } | null;
  }> {
    const note = cleanText(input.note, 500);
    if (!note) {
      throw new PrintShopHttpError(400, 'delivery_note_required', 'Inserisci una nota sulla consegna fuori piattaforma');
    }

    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const now = this.now();
    const admin = normalizeRequiredEmail(adminEmail);
    const auditNote = `Consegna già avvenuta fuori piattaforma: ${note}`;
    let changed = false;
    let idempotentReplay = false;

    await this.deps.db.runTransaction(async (transaction: any) => {
      changed = false;
      idempotentReplay = false;
      const doc = await transaction.get(orderRef);
      if (!doc.exists || doc.data()?.orderType !== 'print_shop') {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }

      const order = doc.data();
      const current = order.fulfillment?.status as PrintShopFulfillmentStatus;
      const existingDelivery = order.fulfillment?.deliveryRecord;
      if (current === 'delivered' && existingDelivery?.source === 'outside_platform') {
        if (
          existingDelivery.note !== auditNote ||
          existingDelivery.notifyCustomer !== input.notifyCustomer
        ) {
          throw new PrintShopHttpError(
            409,
            'delivery_already_recorded',
            'La consegna fuori piattaforma è già stata registrata con dati diversi',
          );
        }
        idempotentReplay = true;
        return;
      }
      if (current === 'delivered' || current === 'cancelled') {
        throw new PrintShopHttpError(
          409,
          'terminal_order',
          'L’ordine è già in uno stato terminale e non può essere modificato',
        );
      }
      if (order.payment?.status !== 'paid') {
        throw new PrintShopHttpError(409, 'payment_required', 'Il pagamento anticipato non risulta acquisito');
      }

      const fulfillment: any = {
        ...order.fulfillment,
        status: 'delivered',
        deliveredAt: now,
        deliveryRecord: {
          source: 'outside_platform',
          previousStatus: current,
          recordedAt: now,
          recordedBy: admin,
          note: auditNote,
          notifyCustomer: input.notifyCustomer,
        },
        history: [
          ...(Array.isArray(order.fulfillment?.history) ? order.fulfillment.history : []),
          {
            from: current,
            to: 'delivered',
            at: now,
            by: admin,
            note: auditNote,
            source: 'outside_platform',
          },
        ],
      };
      transaction.update(orderRef, {
        fulfillment,
        stato: compatibilityStatus('delivered'),
        updatedAt: now,
        retention: {
          assetRetentionDays: this.retentionDays,
          deleteAfter: Timestamp.fromMillis(
            now.toMillis() + this.retentionDays * 24 * 60 * 60 * 1000,
          ),
          status: 'scheduled',
          reason: 'delivered',
          gcsLifecycle: {
            status: 'pending',
            queuedAt: now,
            prefix: 'print-orders/',
          },
        },
      });
      changed = true;
    });

    let notification: { sent: boolean; skipped: boolean } | null = null;
    if (changed && input.notifyCustomer) {
      notification = await this.sendCustomerNotificationBestEffort(orderId, 'delivered');
    }
    if (changed) {
      await this.armGcsLifecycleForDeliveredOrder(orderId, now).catch(error => {
        console.error('⚠️ [PrintShop] customTime lifecycle GCS non impostato:', error);
      });
    }

    return {
      order: await this.adminOrder(orderId),
      idempotentReplay,
      notification,
    };
  }

  async correctOutsidePlatformDelivery(
    orderId: string,
    adminEmail: string,
    input: {
      confirmed: true;
      correctionId: string;
      reason: string;
      correctedNote: string;
    },
  ): Promise<{ order: any; idempotentReplay: boolean }> {
    const reason = cleanText(input.reason, 500);
    const correctedNoteText = cleanText(input.correctedNote, 500);
    const correctionId = cleanText(input.correctionId, 100);
    if (!reason || !correctedNoteText || !correctionId) {
      throw new PrintShopHttpError(
        400,
        'delivery_correction_details_required',
        'Inserisci il motivo e i dati corretti della consegna',
      );
    }

    const correctedNote = correctedNoteText.startsWith('Consegna già avvenuta fuori piattaforma:')
      ? correctedNoteText
      : `Consegna già avvenuta fuori piattaforma: ${correctedNoteText}`;
    const admin = normalizeRequiredEmail(adminEmail);
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const now = this.now();
    let idempotentReplay = false;

    await this.deps.db.runTransaction(async (transaction: any) => {
      idempotentReplay = false;
      const doc = await transaction.get(orderRef);
      if (!doc.exists || doc.data()?.orderType !== 'print_shop') {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }

      const order = doc.data();
      const fulfillment = order.fulfillment || {};
      const deliveryRecord = fulfillment.deliveryRecord;
      const corrections = Array.isArray(fulfillment.deliveryCorrections)
        ? fulfillment.deliveryCorrections
        : [];
      const previousCorrection = corrections.find(
        (correction: any) => correction?.correctionId === correctionId,
      );
      if (previousCorrection) {
        if (
          previousCorrection.reason !== reason ||
          previousCorrection.correctedNote !== correctedNote ||
          previousCorrection.correctedBy !== admin
        ) {
          throw new PrintShopHttpError(
            409,
            'delivery_correction_id_reused',
            'Questo tentativo di rettifica è già stato usato con dati diversi',
          );
        }
        idempotentReplay = true;
        return;
      }

      if (
        fulfillment.status !== 'delivered' ||
        deliveryRecord?.source !== 'outside_platform'
      ) {
        throw new PrintShopHttpError(
          409,
          'outside_delivery_not_correctable',
          'È possibile rettificare solo una consegna già registrata fuori piattaforma',
        );
      }

      const correction = {
        correctionId,
        correctedAt: now,
        correctedBy: admin,
        reason,
        previousDeliveryRecord: { ...deliveryRecord },
        correctedNote,
      };
      transaction.update(orderRef, {
        fulfillment: {
          ...fulfillment,
          deliveryRecord: {
            ...deliveryRecord,
            note: correctedNote,
            lastCorrectedAt: now,
            lastCorrectedBy: admin,
          },
          deliveryCorrections: [...corrections, correction],
        },
        updatedAt: now,
      });
    });

    return {
      order: await this.adminOrder(orderId),
      idempotentReplay,
    };
  }

  private async armGcsLifecycleForDeliveredOrder(
    orderId: string,
    deliveredAt: Timestamp,
  ): Promise<void> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    await this.requirePrintOrder(orderId);
    const assets = await this.listAssets(orderId);
    // Include anche gli originali JPG caricati e poi non assegnati: dopo il
    // pagamento non sono più utili, ma devono comunque avere una scadenza
    // indipendente dal processo Replit.
    const retainedAssets = assets.filter(asset => asset.status === 'ready' && asset.storagePath);
    const customTime = deliveredAt.toDate().toISOString();
    const failures: string[] = [];
    const results = await mapWithConcurrency(retainedAssets, 10, async asset => {
      const assetId = asset.id;
      try {
        await this.deps.storage.bucket().file(asset.storagePath).setMetadata({ customTime });
        await this.deps.db
          .collection('orders')
          .doc(orderId)
          .collection('assets')
          .doc(assetId)
          .update({
            retentionCustomTime: deliveredAt,
            retentionCustomTimeSetAt: this.now(),
            updatedAt: this.now(),
          });
        return null;
      } catch {
        return assetId;
      }
    });
    failures.push(...results.filter((assetId): assetId is string => Boolean(assetId)));
    await orderRef.update({
      'retention.gcsLifecycle.status': failures.length === 0 ? 'armed' : 'partial',
      'retention.gcsLifecycle.customTime': deliveredAt,
      'retention.gcsLifecycle.prefix': 'print-orders/',
      'retention.gcsLifecycle.originalAssetCount': retainedAssets.length,
      'retention.gcsLifecycle.failedAssetCount': failures.length,
      'retention.gcsLifecycle.lastAttemptAt': this.now(),
      ...(failures.length > 0
        ? { 'retention.gcsLifecycle.failedAssetIds': failures.join(',').slice(0, 1500) }
        : { 'retention.gcsLifecycle.failedAssetIds': FieldValue.delete() }),
      updatedAt: this.now(),
    });
  }

  async sendCustomerNotificationBestEffort(
    orderId: string,
    kind: CustomerNotificationKind,
  ): Promise<{ sent: boolean; skipped: boolean }> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const markerKey = customerNotificationKey(kind);
    const now = this.now();
    let claimed = false;
    let order: any;
    let eventId: string;
    await this.deps.db.runTransaction(async (transaction: any) => {
      claimed = false;
      const doc = await transaction.get(orderRef);
      if (!doc.exists || doc.data()?.orderType !== 'print_shop') return;
      order = { id: doc.id, ...doc.data() };
      if (kind === 'payment_confirmed' && order.payment?.status !== 'paid') return;
      if (kind === 'manual_acceptance' && !order.printShop?.adminAcceptance) return;
      if (kind === 'order_approved' && !order.legal?.termsAcceptedAt) return;
      eventId = hashId(stableStringify({ kind, event: customerNotificationEvent(kind, order) ?? null }));
      const marker = order.notifications?.[markerKey];
      // Never turn an interrupted acknowledgement into a blind duplicate send.
      // Repeated saves and concurrent requests must not resend an event.
      if (marker?.status && (!marker.eventId || marker.eventId === eventId)) return;
      const copy = customerNotificationCopy(kind, order);
      transaction.update(orderRef, {
        notifications: {
          ...(order.notifications || {}),
          [markerKey]: {
            status: 'sending',
            eventId,
            kind,
            label: copy.label,
            attemptedAt: now,
            attempts: Number(marker?.attempts || 0) + 1,
            manualResends: Number(marker?.manualResends || 0),
            manualResendHistory: Array.isArray(marker?.manualResendHistory)
              ? marker.manualResendHistory
              : [],
          },
        },
        updatedAt: now,
      });
      claimed = true;
    });
    if (!claimed || !order) return { sent: false, skipped: true };
    return this.deliverCustomerNotification(orderId, kind, order, eventId!);
  }

  async resendCustomerNotification(
    orderId: string,
    kind: CustomerNotificationKind,
    adminEmail: string,
  ): Promise<{ sent: boolean; skipped: boolean }> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const markerKey = customerNotificationKey(kind);
    const now = this.now();
    let claimed = false;
    let order: any;
    let eventId: string | undefined;
    let rejection: 'order_not_found' | 'not_resendable' | 'event_changed' | undefined;

    await this.deps.db.runTransaction(async (transaction: any) => {
      claimed = false;
      order = undefined;
      rejection = undefined;
      const doc = await transaction.get(orderRef);
      if (!doc.exists || doc.data()?.orderType !== 'print_shop') {
        rejection = 'order_not_found';
        return;
      }

      order = { id: doc.id, ...doc.data() };
      const marker = order.notifications?.[markerKey];
      if (!marker || !['sent', 'failed'].includes(marker.status)) {
        rejection = 'not_resendable';
        return;
      }

      eventId = hashId(stableStringify({
        kind,
        event: customerNotificationEvent(kind, order) ?? null,
      }));
      if (marker.eventId && marker.eventId !== eventId) {
        rejection = 'event_changed';
        return;
      }

      const copy = customerNotificationCopy(kind, order);
      const manualResends = Number(marker.manualResends || 0) + 1;
      const manualResendHistory = Array.isArray(marker.manualResendHistory)
        ? marker.manualResendHistory.slice(-49)
        : [];
      transaction.update(orderRef, {
        [`notifications.${markerKey}.status`]: 'sending',
        [`notifications.${markerKey}.eventId`]: eventId,
        [`notifications.${markerKey}.kind`]: kind,
        [`notifications.${markerKey}.label`]: copy.label,
        [`notifications.${markerKey}.attemptedAt`]: now,
        [`notifications.${markerKey}.attempts`]: Number(marker.attempts || 0) + 1,
        [`notifications.${markerKey}.manualResends`]: manualResends,
        [`notifications.${markerKey}.manualResendHistory`]: [
          ...manualResendHistory,
          {
            attempt: manualResends,
            by: cleanText(adminEmail, 254),
            at: now.toDate().toISOString(),
            eventId,
          },
        ],
        [`notifications.${markerKey}.lastAttemptBy`]: cleanText(adminEmail, 254),
        [`notifications.${markerKey}.lastAttemptSource`]: 'admin_resend',
        [`notifications.${markerKey}.lastError`]: FieldValue.delete(),
        updatedAt: now,
      });
      claimed = true;
    });

    if (!claimed || !order || !eventId) {
      if (rejection === 'order_not_found') {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine stampe non trovato');
      }
      if (rejection === 'event_changed') {
        throw new PrintShopHttpError(
          409,
          'notification_event_changed',
          'Questo passaggio è cambiato e non può essere reinviato da questa email.',
        );
      }
      throw new PrintShopHttpError(
        409,
        'notification_not_resendable',
        'L’esito dell’invio è già in verifica, oppure non risulta un’email reinviabile. Controlla il registro email prima di riprovare.',
      );
    }

    return this.deliverCustomerNotification(orderId, kind, order, eventId);
  }

  private async deliverCustomerNotification(
    orderId: string,
    kind: CustomerNotificationKind,
    order: any,
    eventId: string,
  ): Promise<{ sent: boolean; skipped: boolean }> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const markerKey = customerNotificationKey(kind);
    if (!this.deps.mail) {
      await this.finishNotification(orderRef, order, markerKey, 'failed', 'Invio email non configurato', eventId);
      return { sent: false, skipped: true };
    }
    const email = cleanText(order.customer?.email || order.emailCliente, 254);
    if (!email) {
      await this.finishNotification(orderRef, order, markerKey, 'failed', 'Email cliente mancante', eventId);
      return { sent: false, skipped: true };
    }
    let providerAccepted = false;
    try {
      const studio = await this.deps.mail.studio();
      const copy = customerNotificationCopy(kind, order);
      const siteUrl = this.deps.siteUrl?.().replace(/\/$/, '');
      const html = createCustomerOrderEmail(kind, order, studio,
        siteUrl ? `${siteUrl}/stampa-foto-aversa/i-miei-ordini` : undefined);
      await this.deps.mail.send(email, copy.subject, html, {
        type: kind === 'payment_confirmed' ? 'print_shop_paid'
          : kind === 'ready_for_pickup' ? 'print_shop_ready' : 'print_shop_status',
        orderStatusEvent: kind,
        relatedDocId: orderId,
        relatedDocType: 'order',
        clientName: order.customer?.name || order.nomeCliente || email,
      });
      providerAccepted = true;
      await this.finishNotification(orderRef, order, markerKey, 'sent', undefined, eventId);
      return { sent: true, skipped: false };
    } catch (error: any) {
      // Provider acceptance followed by a failed database acknowledgement is
      // ambiguous, not a failed send. Leave the claim visible for reconciliation.
      if (providerAccepted) return { sent: true, skipped: false };
      await this.finishNotification(
        orderRef,
        order,
        markerKey,
        'failed',
        String(error?.message || error).slice(0, 500),
        eventId,
      ).catch(() => undefined);
      return { sent: false, skipped: false };
    }
  }

  private async finishNotification(
    orderRef: any,
    _previousOrder: any,
    markerKey: string,
    status: 'sent' | 'failed',
    error?: string,
    eventId?: string,
  ): Promise<void> {
    await this.deps.db.runTransaction(async (transaction: any) => {
      const fresh = await transaction.get(orderRef);
      if (!fresh.exists) return;
      const current = fresh.data().notifications?.[markerKey] || {};
      if (eventId && current.eventId !== eventId) return;
      const now = this.now();
      transaction.update(orderRef, {
        [`notifications.${markerKey}`]: {
          ...current,
          status,
          ...(status === 'sent' ? { sentAt: now } : { failedAt: now, lastError: error }),
        },
        updatedAt: now,
      });
    });
  }

  async manifest(orderId: string): Promise<{
    order: Record<string, unknown>;
    rows: PrintShopManifestRow[];
  }> {
    const order = await this.requirePrintOrder(orderId);
    const assets = await this.listAssets(orderId);
    const assetMap = new Map(assets.map(asset => [asset.id, asset]));
    const rows: PrintShopManifestRow[] = [];
    for (const item of (order.printShop?.items || []) as PrintOrderItemSnapshot[]) {
      for (const assignment of item.assignments || []) {
        const asset = assetMap.get(assignment.assetId);
        if (!asset) {
          throw new PrintShopHttpError(
            409,
            'manifest_asset_missing',
            `File ${assignment.assetId} non trovato`,
          );
        }
        rows.push({
          orderNumber: order.orderNumber,
          sku: item.sku,
          productName: item.productName,
          widthMm: item.widthMm,
          heightMm: item.heightMm,
          finish: item.finish,
          fitMode: item.fitMode,
          assetId: assignment.assetId,
          fileName: isComposedSku(item.sku)
            ? `${assignment.assetId}-polaroid.jpg`
            : (asset.originalName || `${assignment.assetId}.jpg`),
          copies: assignment.copies,
          ...(asset.widthPx ? { widthPx: asset.widthPx } : {}),
          ...(asset.heightPx ? { heightPx: asset.heightPx } : {}),
          ...(isComposedSku(item.sku) ? { fileKind: 'composed' as const } : {}),
        });
      }
    }
    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        customer: order.customer,
        totals: order.totals,
        fulfillment: order.fulfillment,
        payment: order.payment,
        assetCount: order.printShop?.assetCount || 0,
        copyCount: order.printShop?.copyCount || 0,
      },
      rows,
    };
  }

  async manifestCsv(orderId: string): Promise<string> {
    const { rows } = await this.manifest(orderId);
    const header = [
      'ordine',
      'sku',
      'prodotto',
      'formato_mm',
      'carta',
      'adattamento',
      'file',
      'tipo_file',
      'asset_id',
      'copie',
      'pixel',
    ];
    const lines = rows.map(row => [
      row.orderNumber,
      row.sku,
      row.productName,
      `${row.widthMm}x${row.heightMm}`,
      row.finish === 'glossy' ? 'lucida' : 'opaca',
      row.fitMode === 'border' ? 'bordo bianco' : 'a tutta pagina',
      row.fileName,
      row.fileKind === 'composed' ? 'composito Polaroid' : 'originale',
      row.assetId,
      String(row.copies),
      row.widthPx && row.heightPx ? `${row.widthPx}x${row.heightPx}` : '',
    ]);
    return [header, ...lines]
      .map(columns => columns.map(value => csvCell(String(value))).join(','))
      .join('\r\n');
  }

  async manifestHtml(orderId: string): Promise<string> {
    const { order, rows } = await this.manifest(orderId);
    const details = order as any;
    const customer = details.customer || {};
    const bodyRows = rows.map((row, index) => `<tr>
      <td>${index + 1}</td>
       <td><strong>${escapeHtml(row.fileName)}</strong><br><small>${escapeHtml(row.assetId)} · ${row.fileKind === 'composed' ? 'Composito Polaroid' : 'Originale'}</small></td>
      <td>${escapeHtml(row.productName)}<br><small>${row.widthMm} × ${row.heightMm} mm</small></td>
      <td>${row.finish === 'glossy' ? 'Lucida' : 'Opaca'}</td>
      <td>${row.fitMode === 'border' ? 'Foto intera con bordo bianco' : 'Riempi tutto il foglio'}</td>
      <td class="copies">${Number(row.copies)}</td>
      <td>${row.widthPx && row.heightPx ? `${row.widthPx} × ${row.heightPx} px` : '—'}</td>
    </tr>`).join('');
    return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Distinta ${escapeHtml(details.orderNumber)}</title>
    <style>
      :root{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#f4f2ed;color:#425563;font-family:Arial,sans-serif}.page{max-width:1100px;margin:24px auto;background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 10px 40px rgba(66,85,99,.12)}header{padding:30px 36px;background:#708594;color:#fff}header p{margin:5px 0 0;color:#edf0ea}.brand{font-family:Georgia,serif;letter-spacing:.18em;font-size:13px}.content{padding:30px 36px}.summary{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:24px}.card{padding:14px;border:1px solid #dce2da;border-radius:12px;background:#f9faf7}.label{display:block;color:#788a94;font-size:11px;text-transform:uppercase;letter-spacing:.08em;margin-bottom:5px}.value{font-weight:700}table{width:100%;border-collapse:collapse;font-size:13px}th{padding:12px 10px;background:#e7ece5;text-align:left;color:#425563}td{padding:12px 10px;border-bottom:1px solid #e7ebe5;vertical-align:top}small{color:#788a94}.copies{font-size:18px;font-weight:700;color:#b77f68;text-align:center}footer{padding:20px 36px;background:#f6f3ee;color:#788a94;font-size:12px}@media(max-width:760px){.page{margin:0;border-radius:0}.content,header,footer{padding:22px 16px}.summary{grid-template-columns:1fr 1fr}.table-wrap{overflow:auto}table{min-width:850px}}@media print{body{background:#fff}.page{margin:0;box-shadow:none;max-width:none}}
    </style></head><body><main class="page"><header><div class="brand">IMAGE STUDIO</div><h1>Distinta di stampa</h1><p>Ordine ${escapeHtml(details.orderNumber)}</p></header><div class="content"><section class="summary">
      <div class="card"><span class="label">Cliente</span><span class="value">${escapeHtml(customer.name || customer.displayName || '—')}</span></div>
      <div class="card"><span class="label">Fotografie</span><span class="value">${Number(details.assetCount || 0)}</span></div>
      <div class="card"><span class="label">Stampe totali</span><span class="value">${Number(details.copyCount || 0)}</span></div>
    </section><div class="table-wrap"><table><thead><tr><th>#</th><th>File</th><th>Formato</th><th>Carta</th><th>Adattamento</th><th>Copie</th><th>Risoluzione</th></tr></thead><tbody>${bodyRows}</tbody></table></div></div><footer>Documento generato dal gestionale Image Studio · Puoi aprirlo e stamparlo con qualsiasi browser.</footer></main></body></html>`;
  }

  async archiveData(orderId: string): Promise<{
    order: any;
    assets: any[];
    manifestHtml: string;
    manifestJson: Record<string, unknown>;
    files: Array<{ asset: any; assignment: any; body?: Buffer; fileName: string; kind: 'original' | 'composed' }>;
  }> {
    const order = await this.requirePrintOrder(orderId);
    const assets = await this.listAssets(orderId);
    const referencedIds = referencedAssetIds(order);
    const assetsById = new Map(assets.map(asset => [asset.id, asset]));
    const referencedAssets = referencedIds.map(assetId => assetsById.get(assetId));
    const unavailableId = referencedIds.find(assetId => {
      const asset = assetsById.get(assetId);
      return !asset || asset.status !== 'ready' || !asset.storagePath;
    });
    if (unavailableId) {
      throw new PrintShopHttpError(
        409,
        'archive_asset_missing',
        `Il file ordinato ${unavailableId} non è disponibile per l’archivio`,
      );
    }
    const productionManifest = await this.manifest(orderId);
    const manifestJson = {
      order: {
        orderNumber: productionManifest.order.orderNumber,
        assetCount: productionManifest.order.assetCount,
        copyCount: productionManifest.order.copyCount,
      },
      rows: productionManifest.rows,
    };
    const manifestHtml = await this.manifestHtml(orderId);
    const files: Array<{ asset: any; assignment: any; body?: Buffer; fileName: string; kind: 'original' | 'composed' }> = [];
    for (const item of order.printShop?.items || []) {
      for (const assignment of item.assignments || []) {
        const asset = assetsById.get(assignment.assetId);
        if (!asset) continue;
        const composed = isComposedSku(item.sku)
          ? await this.composePolaroid(asset, assignment.composition)
          : undefined;
        files.push({
          asset,
          assignment,
          body: composed,
          kind: composed ? 'composed' : 'original',
          fileName: composed
            ? `${assignment.assetId}-polaroid.jpg`
            : (asset.originalName || `${assignment.assetId}.jpg`),
        });
      }
    }
    return {
      order,
      assets: referencedAssets,
      manifestHtml,
      manifestJson,
      files,
    };
  }

  async listLabShipments(orderId: string): Promise<any[]> {
    await this.requirePrintOrder(orderId);
    const snapshot = await this.deps.db
      .collection('labShipments')
      .where('orderId', '==', orderId)
      .get();
    return snapshot.docs
      .map((doc: any) => ({ id: doc.id, ...doc.data() }))
      .map((shipment: any) => {
        const heartbeat = timestampMillis(shipment.transfer?.heartbeatAt || shipment.createdAt);
        const stalled = ['pending', 'running'].includes(shipment.transfer?.status) &&
          heartbeat > 0 && heartbeat < Date.now() - 15 * 60 * 1000;
        return stalled ? {
          ...shipment,
          transfer: {
            ...shipment.transfer, status: 'partial',
            lastError: 'Trasferimento interrotto: puoi riprendere i file mancanti senza creare un nuovo invio.',
          },
        } : shipment;
      })
      .sort((a: any, b: any) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt));
  }

  async createLabShipment(
    orderId: string,
    input: { labId: string; expiryDays?: number },
    adminEmail: string,
  ): Promise<any> {
    const order = await this.requirePrintOrder(orderId);
    assertLabOrderAction(order, LAB_CREATE_STATUSES);
    const labDoc = await this.deps.db.collection('labs').doc(input.labId).get();
    if (!labDoc.exists || labDoc.data()?.attivo === false) {
      throw new PrintShopHttpError(404, 'lab_not_found', 'Laboratorio non trovato o non attivo');
    }
    const lab = labDoc.data();
    assertLabDataProcessingAgreement(lab);
    if (!lab.email) {
      throw new PrintShopHttpError(409, 'lab_email_required', 'Email del laboratorio mancante');
    }
    const existing = await this.deps.db
      .collection('labShipments')
      .where('orderId', '==', orderId)
      .get();
    const reusable = existing.docs.find((doc: any) => {
      const data = doc.data();
      return data.labId === input.labId && data.status !== 'scaduto';
    });
    const now = this.now();
    const expiryDays =
      Number.isSafeInteger(input.expiryDays) && (input.expiryDays || 0) > 0
        ? Math.min(input.expiryDays!, 90)
        : 20;
    const expiresAt = Timestamp.fromMillis(now.toMillis() + expiryDays * 24 * 60 * 60 * 1000);
    const shipmentRef = reusable?.ref || this.deps.db
      .collection('labShipments')
      .doc(`pslab_${hashId(`${orderId}:${input.labId}`).slice(0, 32)}`);
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    let result: any;
    await this.deps.db.runTransaction(async (transaction: any) => {
      const [freshOrderDoc, freshShipmentDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(shipmentRef),
      ]);
      if (!freshOrderDoc.exists || freshOrderDoc.data()?.orderType !== 'print_shop') {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      const freshOrder = { id: freshOrderDoc.id, ...freshOrderDoc.data() };
      assertLabOrderAction(freshOrder, LAB_CREATE_STATUSES);
      if (freshShipmentDoc.exists && freshShipmentDoc.data()?.status !== 'scaduto') {
        result = { id: freshShipmentDoc.id, ...freshShipmentDoc.data(), reused: true };
        return;
      }
      const referencedIds = referencedAssetIds(freshOrder);
      if (referencedIds.length === 0) {
        throw new PrintShopHttpError(409, 'empty_print_order', 'L’ordine non contiene fotografie');
      }
      const shipment = {
        sourceType: 'print_shop',
        orderId,
        orderNumber: freshOrder.orderNumber,
        labId: input.labId,
        labNome: lab.nome || 'Laboratorio',
        labEmail: lab.email,
        descrizione: `Ordine stampe ${freshOrder.orderNumber}`,
        files: [],
        status: 'da_inviare',
        expiryDays,
        expiresAt,
        transfer: {
          status: 'pending',
          total: printShopTransferEntryKeys(freshOrder.printShop?.items || []).length,
          transferred: 0,
          failed: [],
        },
        createdAt: now,
        updatedAt: now,
        createdBy: adminEmail,
      };
      transaction.set(shipmentRef, shipment);
      transaction.update(orderRef, {
        fulfillment: {
          ...freshOrder.fulfillment,
          laboratory: {
            laboratoryId: input.labId,
            laboratoryName: lab.nome || 'Laboratorio',
            labShipmentId: shipmentRef.id,
            transferMethod: 'email',
            assignedAt: now,
          },
        },
        updatedAt: now,
      });
      result = { id: shipmentRef.id, ...shipment, reused: false };
    });
    return result;
  }

  async transferLabShipment(shipmentId: string): Promise<void> {
    if (!this.deps.drive) {
      throw new PrintShopHttpError(503, 'drive_unavailable', 'Google Drive non configurato');
    }
    const shipmentRef = this.deps.db.collection('labShipments').doc(shipmentId);
    const runId = randomUUID();
    const now = this.now();
    let shipment: any;
    let order: any;
    await this.deps.db.runTransaction(async (transaction: any) => {
      const shipmentDoc = await transaction.get(shipmentRef);
      if (!shipmentDoc.exists || shipmentDoc.data()?.sourceType !== 'print_shop') {
        throw new PrintShopHttpError(404, 'shipment_not_found', 'Spedizione non trovata');
      }
      shipment = shipmentDoc.data();
      const orderRef = this.deps.db.collection('orders').doc(shipment.orderId);
      const orderDoc = await transaction.get(orderRef);
      if (!orderDoc.exists || orderDoc.data()?.orderType !== 'print_shop') {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      order = { id: orderDoc.id, ...orderDoc.data() };
      assertLabOrderAction(order, LAB_TRANSFER_STATUSES);
      const labDoc = shipment.labId
        ? await transaction.get(this.deps.db.collection('labs').doc(shipment.labId))
        : undefined;
      if (!labDoc?.exists || labDoc.data()?.attivo === false) {
        throw new PrintShopHttpError(404, 'lab_not_found', 'Laboratorio non trovato o non attivo');
      }
      assertLabDataProcessingAgreement(labDoc.data());
      if (shipment.transfer?.status === 'completed') return;
      if (shipment.transfer?.status === 'running') {
        const heartbeat = timestampMillis(shipment.transfer?.heartbeatAt);
        if (heartbeat && heartbeat > Date.now() - 15 * 60 * 1000) {
          throw new PrintShopHttpError(409, 'transfer_running', 'Trasferimento già in corso');
        }
      }
      const transferExpiresAt = shipment.expiresAt || Timestamp.fromMillis(
        now.toMillis() + Math.min(Math.max(Number(shipment.expiryDays || 20), 1), 90) * 86_400_000,
      );
      shipment = { ...shipment, expiresAt: transferExpiresAt };
      transaction.update(shipmentRef, {
        'transfer.status': 'running',
        'transfer.runId': runId,
        'transfer.startedAt': shipment.transfer?.startedAt || now,
        'transfer.heartbeatAt': now,
        'transfer.lastError': FieldValue.delete(),
        expiresAt: transferExpiresAt,
        updatedAt: now,
      });
    });
    if (shipment.transfer?.status === 'completed') return;
    const updateOwned = async (values: Record<string, any>) => {
      await this.deps.db.runTransaction(async (transaction: any) => {
        const current = await transaction.get(shipmentRef);
        if (current.data()?.transfer?.runId !== runId) {
          throw new PrintShopHttpError(409, 'transfer_superseded', 'Un altro processo ha ripreso il trasferimento.');
        }
        transaction.update(shipmentRef, values);
      });
    };
    try {
      const assets = await this.listAssets(shipment.orderId);
      const referencedIds = referencedAssetIds(order);
      const assetsById = new Map(assets.map(asset => [asset.id, asset]));
      const readyAssets = referencedIds.map(assetId => assetsById.get(assetId));
      const unavailableId = referencedIds.find(assetId => {
        const asset = assetsById.get(assetId);
        return !asset || asset.status !== 'ready' || !asset.storagePath;
      });
      if (referencedIds.length === 0 || unavailableId) {
        throw new PrintShopHttpError(
          409,
          'transfer_asset_missing',
          unavailableId
            ? `Il file ordinato ${unavailableId} non è pronto`
            : 'L’ordine non contiene fotografie da trasferire',
        );
      }
      let folderId = shipment.driveFolderId;
      let shareableLink = shipment.shareableLink;
      if (!folderId) {
        const recovered = await this.deps.drive.findShipmentFolderByShipmentId?.(shipmentId);
        const folder = recovered || await (async () => {
          const parentId = await this.deps.drive!.findOrCreateLabParentFolder();
          return this.deps.drive!.createShipmentFolder(
            parentId,
            sanitizeFileName(order.orderNumber),
            {
              labShipmentId: shipmentId,
              orderId: shipment.orderId,
              expiresAt: new Date(timestampMillis(shipment.expiresAt)).toISOString(),
              deferPublicAccess: true,
            },
          );
        })();
        folderId = folder.folderId;
        shareableLink = folder.webViewLink;
        try {
          await updateOwned({
            driveFolderId: folderId,
            shareableLink: shareableLink || null,
            expiresAt: shipment.expiresAt,
            updatedAt: this.now(),
          });
        } catch (error) {
          if (!recovered && this.deps.drive.deleteDriveFile) {
            await this.deps.drive.deleteDriveFile(folderId).catch(() => undefined);
          }
          throw error;
        }
      }
      const latest = await shipmentRef.get();
      shipment = latest.data();
      const files: any[] = Array.isArray(shipment.files) ? [...shipment.files] : [];

      // Un rimborso o un cambio di stato terminale avvenuto mentre veniva
      // creata la cartella deve fermare il trasferimento prima degli originali.
      order = await this.requirePrintOrder(shipment.orderId);
      assertLabOrderAction(order, LAB_TRANSFER_STATUSES);

      if (!files.some(file => file.kind === 'manifest')) {
        const html = await this.manifestHtml(shipment.orderId);
        const recovered = await this.deps.drive.findDriveFilesInFolder?.(
          folderId, `${order.orderNumber}-distinta.html`,
        );
        if (recovered && recovered.length > 1) {
          throw new Error('Più distinte omonime su Drive: verifica la cartella prima di riprendere.');
        }
        const uploaded = recovered?.[0] || await this.deps.drive.uploadStreamToDriveFolder(
          folderId,
          `${order.orderNumber}-distinta.html`,
          'text/html',
          Readable.from([Buffer.from(html, 'utf8')]),
        );
        files.push({
          kind: 'manifest',
          driveFileId: uploaded.fileId,
          name: `${order.orderNumber}-distinta.html`,
          size: uploaded.size || Buffer.byteLength(html, 'utf8'),
          mimeType: 'text/html',
          ...(uploaded.webViewLink ? { webViewLink: uploaded.webViewLink } : {}),
          uploadedAt: this.now(),
        });
      }

      let transferred = files.filter(file => file.kind !== 'manifest').length;
      const transferEntries = (order.printShop?.items || []).flatMap((item: any) =>
        (item.assignments || []).map((assignment: any) => ({
          asset: assetsById.get(assignment.assetId),
          assignment: { ...assignment, sku: item.sku },
        })),
      );
      const transferTotal = new Set(transferEntries.map((entry: any) =>
        `${entry.asset?.id || entry.assignment.assetId}:${isComposedSku(entry.assignment.sku)
          ? JSON.stringify(entry.assignment.composition || {})
          : 'original'}`,
      )).size;
      for (const [index, entry] of transferEntries.entries()) {
        const asset = entry.asset;
        const assignment = entry.assignment;
        if (!asset) continue;
        const transferKey = `${asset.id}:${isComposedSku(assignment.sku) ? JSON.stringify(assignment.composition || {}) : 'original'}`;
        const composed = assignment && isComposedSku(assignment.sku)
          ? await this.composePolaroid(asset, assignment.composition)
          : undefined;
        if (files.some(file =>
          file.transferKey === transferKey ||
          (!file.transferKey && !composed && file.assetId === asset.id),
        )) continue;
        const fileName = `${String(index + 1).padStart(4, '0')}_${sanitizeFileName(
          composed ? `${asset.id}-polaroid.jpg` : `${asset.id}_${asset.originalName || 'foto.jpg'}`,
        )}`;
        const recovered = await this.deps.drive.findDriveFilesInFolder?.(folderId, fileName);
        if (recovered && recovered.length > 1) {
          throw new Error('Più file omonimi su Drive: verifica la cartella prima di riprendere.');
        }
        await updateOwned({ 'transfer.heartbeatAt': this.now() });
        const uploaded = recovered?.[0] || await this.deps.drive.uploadStreamToDriveFolder(
          folderId,
          fileName,
          'image/jpeg',
          composed ? Readable.from([composed])
            : this.deps.storage.bucket().file(asset.storagePath).createReadStream(),
        );
        files.push({
          kind: composed ? 'composed' : 'original',
          assetId: asset.id,
          transferKey,
          driveFileId: uploaded.fileId,
          name: fileName,
          size: uploaded.size || 0,
          mimeType: 'image/jpeg',
          ...(uploaded.webViewLink ? { webViewLink: uploaded.webViewLink } : {}),
          uploadedAt: this.now(),
        });
        transferred++;
        await updateOwned({
          files,
          'transfer.transferred': transferred,
          'transfer.heartbeatAt': this.now(),
          updatedAt: this.now(),
        });
      }
      await this.deps.db.runTransaction(async (transaction: any) => {
        const currentShipmentDoc = await transaction.get(shipmentRef);
        if (currentShipmentDoc.data()?.transfer?.runId !== runId) {
          throw new PrintShopHttpError(409, 'transfer_superseded', 'Trasferimento ripreso da un altro processo.');
        }
        const currentOrderDoc = await transaction.get(
          this.deps.db.collection('orders').doc(shipment.orderId),
        );
        if (!currentOrderDoc.exists || currentOrderDoc.data()?.orderType !== 'print_shop') {
          throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
        }
        assertLabOrderAction(
          { id: currentOrderDoc.id, ...currentOrderDoc.data() },
          LAB_TRANSFER_STATUSES,
        );
        const finishedAt = this.now();
        transaction.update(shipmentRef, {
          files,
          driveFolderId: folderId,
          shareableLink: shareableLink || null,
          'transfer.status': 'completed',
          'transfer.total': transferTotal,
          'transfer.transferred': transferTotal,
          'transfer.failed': [],
          'transfer.finishedAt': finishedAt,
          'transfer.heartbeatAt': finishedAt,
          updatedAt: finishedAt,
        });
      });
    } catch (error: any) {
      if (error?.code === 'transfer_superseded') throw error;
      await updateOwned({
        'transfer.status': 'failed',
        'transfer.lastError': String(error?.message || error).slice(0, 500),
        'transfer.finishedAt': this.now(),
        'transfer.heartbeatAt': this.now(),
        updatedAt: this.now(),
      });
      throw error;
    }
  }

  async sendLabShipment(
    orderId: string,
    shipmentId: string,
    input: { labId?: string },
    adminEmail: string,
  ): Promise<any> {
    if (!this.deps.mail) {
      throw new PrintShopHttpError(503, 'mail_unavailable', 'Invio email non configurato');
    }
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const shipmentRef = this.deps.db.collection('labShipments').doc(shipmentId);
    const [initialOrder, shipmentDoc] = await Promise.all([
      this.requirePrintOrder(orderId),
      shipmentRef.get(),
    ]);
    if (
      !shipmentDoc.exists ||
      shipmentDoc.data()?.sourceType !== 'print_shop' ||
      shipmentDoc.data()?.orderId !== orderId
    ) {
      throw new PrintShopHttpError(404, 'shipment_not_found', 'Spedizione non trovata');
    }
    assertLabOrderAction(initialOrder, LAB_TRANSFER_STATUSES);
    const initialShipment = shipmentDoc.data();
    if (initialShipment.status === 'inviato' && initialShipment.sentAt) {
      return { id: shipmentDoc.id, ...initialShipment, idempotentReplay: true };
    }
    if (initialShipment.transfer?.status !== 'completed' || !initialShipment.driveFolderId) {
      throw new PrintShopHttpError(
        409,
        'transfer_incomplete',
        'Attendi il completamento del trasferimento su Google Drive',
      );
    }
    const labId = input.labId || initialShipment.labId;
    if (!labId) throw new PrintShopHttpError(400, 'lab_required', 'Seleziona un laboratorio');
    const labDoc = await this.deps.db.collection('labs').doc(labId).get();
    if (!labDoc.exists || labDoc.data()?.attivo === false || !labDoc.data()?.email) {
      throw new PrintShopHttpError(404, 'lab_not_found', 'Laboratorio non valido');
    }
    let lab = labDoc.data();
    assertLabDataProcessingAgreement(lab);
    const now = this.now();
    const expiryDays = Math.min(Math.max(Number(initialShipment.expiryDays || 20), 1), 90);
    const policyExpiryMillis = now.toMillis() + expiryDays * 24 * 60 * 60 * 1000;
    const existingExpiryMillis = timestampMillis(initialShipment.expiresAt);
    const expiresAt = Timestamp.fromMillis(
      existingExpiryMillis > 0
        ? Math.min(existingExpiryMillis, policyExpiryMillis)
        : policyExpiryMillis,
    );
    const claimToken = hashId(
      `lab-send:${shipmentId}:${adminEmail}:${now.toMillis()}:${Math.random()}`,
    );
    let claimedOrder: any;
    let claimedShipment: any;
    let replay = false;
    await this.deps.db.runTransaction(async (transaction: any) => {
      const [freshShipment, freshOrder] = await Promise.all([
        transaction.get(shipmentRef),
        transaction.get(orderRef),
      ]);
      if (
        !freshShipment.exists ||
        freshShipment.data()?.sourceType !== 'print_shop' ||
        freshShipment.data()?.orderId !== orderId ||
        !freshOrder.exists ||
        freshOrder.data()?.orderType !== 'print_shop'
      ) {
        throw new PrintShopHttpError(404, 'shipment_not_found', 'Spedizione non trovata');
      }
      claimedOrder = { id: freshOrder.id, ...freshOrder.data() };
      claimedShipment = freshShipment.data();
      const freshLab = await transaction.get(this.deps.db.collection('labs').doc(labId));
      if (!freshLab.exists || freshLab.data()?.attivo === false || !freshLab.data()?.email) {
        throw new PrintShopHttpError(404, 'lab_not_found', 'Laboratorio non valido');
      }
      assertLabDataProcessingAgreement(freshLab.data());
      lab = freshLab.data();
      assertLabOrderAction(claimedOrder, LAB_TRANSFER_STATUSES);
      if (claimedShipment.status === 'inviato' && claimedShipment.sentAt) {
        replay = true;
        return;
      }
      assertLabOrderAction(claimedOrder, LAB_CREATE_STATUSES);
      if (claimedShipment.transfer?.status !== 'completed' || !claimedShipment.driveFolderId) {
        throw new PrintShopHttpError(
          409,
          'transfer_incomplete',
          'Attendi il completamento del trasferimento su Google Drive',
        );
      }
      if (!input.labId && claimedShipment.labId !== labId) {
        throw new PrintShopHttpError(
          409,
          'shipment_changed',
          'Il laboratorio è cambiato: ricarica la spedizione',
        );
      }
      const previousSend = claimedShipment.sendState || {};
      const recentClaim =
        previousSend.status === 'sending' &&
        timestampMillis(previousSend.attemptedAt) > now.toMillis() - 15 * 60 * 1000;
      if (recentClaim) {
        throw new PrintShopHttpError(409, 'send_running', 'Invio al laboratorio già in corso');
      }
      transaction.update(shipmentRef, {
        sendState: {
          status: 'sending',
          claimToken,
          attemptedAt: now,
          attempts: Number(previousSend.attempts || 0) + 1,
        },
        expiresAt,
        updatedAt: now,
      });
    });
    if (replay) {
      return { id: shipmentId, ...claimedShipment, idempotentReplay: true };
    }

    let shareableLink = claimedShipment.shareableLink as string | undefined;
    let activePermissionId = claimedShipment.drivePermissionId as string | undefined;
    try {
      const permissionMatchesLab = Boolean(
        claimedShipment.drivePermissionId &&
        normalizeEmail(claimedShipment.drivePermissionEmail || '') === normalizeEmail(lab.email),
      );
      if (!this.deps.drive?.shareShipmentFolderWithUser || !claimedShipment.driveFolderId) {
        throw new PrintShopHttpError(
          503,
          'drive_share_unavailable',
          'Condivisione sicura della cartella Drive non configurata',
        );
      }
      if (
        claimedShipment.drivePermissionId &&
        !permissionMatchesLab &&
        this.deps.drive.revokeShipmentFolderPermission
      ) {
        await this.deps.drive.revokeShipmentFolderPermission(
          claimedShipment.driveFolderId,
          claimedShipment.drivePermissionId,
        );
      }
      // Esegue sempre l'audit dei permessi: l'helper rimuove eventuali legacy
      // `anyone` e reader di laboratori precedenti anche quando il documento
      // Firestore contiene già un permissionId apparentemente valido.
      const shared = await this.deps.drive.shareShipmentFolderWithUser(
        claimedShipment.driveFolderId,
        lab.email,
      );
      shareableLink = shared.webViewLink;
      activePermissionId = shared.permissionId;
      if (!shareableLink) {
        throw new PrintShopHttpError(502, 'drive_share_failed', 'Google Drive non ha restituito il link');
      }
      await this.deps.db.runTransaction(async (transaction: any) => {
        const current = await transaction.get(shipmentRef);
        if (current.data()?.sendState?.claimToken !== claimToken) {
          throw new PrintShopHttpError(409, 'send_claim_lost', 'Invio già finalizzato da un’altra richiesta');
        }
        transaction.update(shipmentRef, {
          shareableLink,
          drivePermissionId: shared.permissionId,
          drivePermissionEmail: lab.email,
          drivePermissionRevokedAt: FieldValue.delete(),
          expiresAt,
          updatedAt: this.now(),
        });
      });
      const studio = await this.deps.mail.studio();
      const html = createLabEmail({
        labName: lab.nome || 'Laboratorio',
        studio,
        orderNumber: claimedOrder.orderNumber,
        assetCount: referencedAssetIds(claimedOrder).length,
        link: shareableLink,
        expiresAt: expiresAt.toDate(),
      });
      await this.deps.mail.send(
        lab.email,
        `File pronti per la stampa: ${claimedOrder.orderNumber} | ${studio.name}`,
        html,
        {
          type: 'print_shop_lab_shipment',
          relatedDocId: shipmentId,
          relatedDocType: 'labShipment',
          clientName: lab.nome || 'Laboratorio',
        },
      );
    } catch (error: any) {
      if (
        activePermissionId &&
        claimedShipment.driveFolderId &&
        this.deps.drive?.revokeShipmentFolderPermission
      ) {
        await this.deps.drive.revokeShipmentFolderPermission(
          claimedShipment.driveFolderId,
          activePermissionId,
        ).catch(() => undefined);
      }
      await this.deps.db.runTransaction(async (transaction: any) => {
        const current = await transaction.get(shipmentRef);
        if (current.data()?.sendState?.claimToken !== claimToken) return;
        transaction.update(shipmentRef, {
          sendState: {
            ...current.data().sendState,
            status: 'failed',
            failedAt: this.now(),
            lastError: String(error?.message || error).slice(0, 500),
          },
          drivePermissionId: FieldValue.delete(),
          drivePermissionEmail: FieldValue.delete(),
          drivePermissionRevokedAt: this.now(),
          updatedAt: this.now(),
        });
      }).catch(() => undefined);
      throw error;
    }

    await this.deps.db.runTransaction(async (transaction: any) => {
      const [freshShipment, freshOrder] = await Promise.all([
        transaction.get(shipmentRef),
        transaction.get(orderRef),
      ]);
      if (!freshShipment.exists || freshShipment.data()?.sendState?.claimToken !== claimToken) {
        throw new PrintShopHttpError(409, 'send_claim_lost', 'Invio già finalizzato da un’altra richiesta');
      }
      const sentAt = this.now();
      const currentOrder = freshOrder.exists
        ? { id: freshOrder.id, ...freshOrder.data() }
        : undefined;
      const mayAdvanceOrder = Boolean(
        currentOrder && isLabOrderActionAllowed(currentOrder, LAB_CREATE_STATUSES),
      );
      transaction.update(shipmentRef, {
        status: 'inviato',
        sentAt,
        expiresAt,
        labId,
        labNome: lab.nome || 'Laboratorio',
        labEmail: lab.email,
        sentBy: adminEmail,
        sendState: {
          ...freshShipment.data().sendState,
          status: 'sent',
          sentAt,
          ...(mayAdvanceOrder ? {} : { orderAdvanceSkipped: true }),
        },
        updatedAt: sentAt,
      });
      if (mayAdvanceOrder) {
        transaction.update(orderRef, {
          fulfillment: {
            ...currentOrder.fulfillment,
            status: 'sent_to_laboratory',
            laboratory: {
              ...(currentOrder.fulfillment?.laboratory || {}),
              laboratoryId: labId,
              laboratoryName: lab.nome || 'Laboratorio',
              labShipmentId: shipmentId,
              transferMethod: 'email',
              sentAt,
            },
          },
          stato: 'in_lavorazione',
          updatedAt: sentAt,
        });
      }
    });
    const currentOrder = await this.requirePrintOrder(orderId);
    if (currentOrder.fulfillment?.status === 'sent_to_laboratory') {
      await this.sendCustomerNotificationBestEffort(orderId, 'sent_to_laboratory');
    }
    const updated = await shipmentRef.get();
    return { id: updated.id, ...updated.data(), idempotentReplay: false };
  }

  async setLabShipmentCost(
    orderId: string,
    shipmentId: string,
    importo: number,
    adminEmail: string,
  ): Promise<{ shipment: any; order: any }> {
    if (!Number.isFinite(importo) || importo < 0 || importo > 1_000_000) {
      throw new PrintShopHttpError(400, 'invalid_cost', 'Costo laboratorio non valido');
    }
    const cents = Math.round((importo + Number.EPSILON) * 100);
    if (Math.abs(importo * 100 - cents) > 0.00001) {
      throw new PrintShopHttpError(400, 'invalid_cost', 'Usa al massimo due decimali');
    }
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const shipmentRef = this.deps.db.collection('labShipments').doc(shipmentId);
    const cashRef = this.deps.db
      .collection('cashMovements')
      .doc(`print_lab_cost_${hashId(shipmentId).slice(0, 32)}`);
    const now = this.now();
    await this.deps.db.runTransaction(async (transaction: any) => {
      const [orderDoc, shipmentDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(shipmentRef),
      ]);
      if (!orderDoc.exists || orderDoc.data()?.orderType !== 'print_shop') {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      if (
        !shipmentDoc.exists ||
        shipmentDoc.data()?.sourceType !== 'print_shop' ||
        shipmentDoc.data()?.orderId !== orderId
      ) {
        throw new PrintShopHttpError(404, 'shipment_not_found', 'Spedizione non trovata');
      }
      transaction.update(shipmentRef, {
        costoImporto: importo,
        costoImportoCents: cents,
        costoUpdatedAt: now,
        costoUpdatedBy: adminEmail,
        updatedAt: now,
      });
      if (cents > 0) {
        transaction.set(cashRef, {
          tipo: 'uscita',
          categoria: 'Produzione stampe',
          importo: importo,
          descrizione: `Costo laboratorio shop stampe ${orderDoc.data()?.orderNumber || orderId} - ${shipmentDoc.data()?.labNome || 'Laboratorio'}`,
          data: now,
          metodoPagamento: 'altro',
          note: `Costo di produzione collegato alla spedizione ${shipmentId}`,
          origine: 'print_shop',
          origineTema: 'print_shop',
          origineRef: orderId,
          orderId,
          labShipmentId: shipmentId,
          labId: shipmentDoc.data()?.labId || null,
          movementRole: 'supplier_cost',
          createdAt: now,
          updatedAt: now,
        });
      } else {
        transaction.delete(cashRef);
      }
    });
    const shipment = await shipmentRef.get();
    return {
      shipment: { id: shipment.id, ...shipment.data() },
      order: await this.adminOrder(orderId),
    };
  }

  async purgeExpiredAssets(options: { dryRun?: boolean } = {}): Promise<{
    eligible: number;
    purged: number;
    preparedPurged: number;
    failed: Array<{ orderId: string; error: string }>;
    dryRun: boolean;
  }> {
    const dryRun = options.dryRun === true;
    if (!dryRun) {
      await this.retryPendingGcsLifecycle(5).catch(error => {
        console.error('⚠️ [PrintShop] retry lifecycle GCS fallito:', error);
      });
    }
    const snapshot = await this.deps.db
      .collection('orders')
      .where('orderType', '==', 'print_shop')
      .get();
    const nowMillis = this.now().toMillis();
    const eligible = snapshot.docs.filter((doc: any) =>
      isOrderEligibleForRetentionPurge(doc.data(), nowMillis),
    );
    const failed: Array<{ orderId: string; error: string }> = [];
    let purged = 0;
    for (const orderDoc of eligible) {
      if (dryRun) continue;
      const claimToken = hashId(
        `retention:${orderDoc.id}:${nowMillis}:${Math.random()}`,
      );
      let claimed = false;
      try {
        await this.deps.db.runTransaction(async (transaction: any) => {
          const fresh = await transaction.get(orderDoc.ref);
          if (!fresh.exists || fresh.data()?.orderType !== 'print_shop') return;
          const order = fresh.data();
          if (!isOrderEligibleForRetentionPurge(order, nowMillis)) return;
          transaction.update(orderDoc.ref, {
            retention: {
              ...order.retention,
              status: 'purging',
              purgeClaimToken: claimToken,
              purgeClaimedAt: this.now(),
            },
            updatedAt: this.now(),
          });
          claimed = true;
        });
        if (!claimed) continue;
        const assetsSnapshot = await orderDoc.ref.collection('assets').get();
        const purgedAt = this.now();
        for (const assetDoc of assetsSnapshot.docs) {
          const asset = assetDoc.data();
          if (asset.assetsPurgedAt || asset.status === 'purged') continue;
          if (asset.storagePath) {
            await this.deps.storage
              .bucket()
              .file(asset.storagePath)
              .delete({ ignoreNotFound: true });
          }
          await assetDoc.ref.update({
            status: 'purged',
            assetsPurgedAt: purgedAt,
            finalizeClaimToken: FieldValue.delete(),
            finalizeClaimedAt: FieldValue.delete(),
            updatedAt: purgedAt,
          });
        }
        await this.deps.db.runTransaction(async (transaction: any) => {
          const fresh = await transaction.get(orderDoc.ref);
          if (fresh.data()?.retention?.purgeClaimToken !== claimToken) return;
          const freshOrder = fresh.data();
          const terminalPaymentStatuses = new Set([
            'paid',
            'paid_action_required',
            'refunded',
            'partially_refunded',
          ]);
          const expireUnpaidDraft =
            !terminalPaymentStatuses.has(freshOrder.payment?.status) &&
            MODIFIABLE_STATUSES.has(freshOrder.fulfillment?.status || 'draft');
          transaction.update(orderDoc.ref, {
            retention: {
              ...freshOrder.retention,
              ...(freshOrder.retention?.gcsLifecycle
                ? {
                    gcsLifecycle: {
                      ...freshOrder.retention.gcsLifecycle,
                      status: 'purged',
                      purgedAt,
                    },
                  }
                : {}),
              status: 'purged',
              assetsPurgedAt: purgedAt,
              purgeClaimToken: FieldValue.delete(),
              purgeClaimedAt: FieldValue.delete(),
            },
            'printShop.uploadQuota': {
              assetCount: 0,
              totalDeclaredBytes: 0,
              readyCount: 0,
              finalizingCount: 0,
            },
            ...(expireUnpaidDraft
              ? {
                  payment: {
                    ...freshOrder.payment,
                    status: 'expired',
                    expiredAt: purgedAt,
                  },
                  fulfillment: {
                    ...freshOrder.fulfillment,
                    status: 'cancelled',
                    cancelledAt: purgedAt,
                    cancellationReason: 'asset_retention_expired',
                  },
                  stato: 'annullato',
                }
              : {}),
            updatedAt: purgedAt,
          });
        });
        purged++;
      } catch (error: any) {
        failed.push({ orderId: orderDoc.id, error: String(error?.message || error).slice(0, 500) });
        await this.deps.db.runTransaction(async (transaction: any) => {
          const fresh = await transaction.get(orderDoc.ref);
          if (fresh.data()?.retention?.purgeClaimToken !== claimToken) return;
          transaction.update(orderDoc.ref, {
            'retention.status': 'failed',
            'retention.purgeClaimToken': FieldValue.delete(),
            'retention.purgeClaimedAt': FieldValue.delete(),
            'retention.lastError': String(error?.message || error).slice(0, 500),
            'retention.lastAttemptAt': this.now(),
            updatedAt: this.now(),
          });
        }).catch(() => undefined);
      }
    }
    let preparedPurged = 0;
    try {
      const preparedSnapshot = await this.deps.db
        .collectionGroup('assets')
        .where('expiresAt', '<=', this.now())
        .get();
      for (const assetDoc of preparedSnapshot.docs) {
        const asset = assetDoc.data();
        const staleFinalization =
          asset.status === 'finalizing' &&
          timestampMillis(asset.finalizeClaimedAt) <= nowMillis - 30 * 60 * 1000;
        if ((asset.status !== 'prepared' && !staleFinalization) || asset.assetsPurgedAt) continue;
        if (dryRun) {
          preparedPurged++;
          continue;
        }
        const claimToken = hashId(
          `prepared-retention:${assetDoc.ref.path}:${nowMillis}:${Math.random()}`,
        );
        let claimed = false;
        try {
          const orderRef = asset.orderId
            ? this.deps.db.collection('orders').doc(asset.orderId)
            : undefined;
          await this.deps.db.runTransaction(async (transaction: any) => {
            const freshAsset = await transaction.get(assetDoc.ref);
            const orderDoc = orderRef ? await transaction.get(orderRef) : undefined;
            if (!freshAsset.exists) return;
            const current = freshAsset.data();
            const currentStaleFinalization =
              current.status === 'finalizing' &&
              timestampMillis(current.finalizeClaimedAt) <= nowMillis - 30 * 60 * 1000;
            if (
              (current.status !== 'prepared' && !currentStaleFinalization) ||
              timestampMillis(current.expiresAt) > nowMillis ||
              current.assetsPurgedAt
            ) {
              return;
            }
            transaction.update(assetDoc.ref, {
              status: 'purging',
              purgeClaimToken: claimToken,
              purgeClaimedAt: this.now(),
              updatedAt: this.now(),
            });
            if (orderDoc?.exists) {
              const quota = orderDoc.data()?.printShop?.uploadQuota;
              if (Number.isSafeInteger(quota?.assetCount)) {
                transaction.update(orderRef, {
                  'printShop.uploadQuota.assetCount': Math.max(0, quota.assetCount - 1),
                  'printShop.uploadQuota.totalDeclaredBytes': Math.max(
                    0,
                    Number(quota.totalDeclaredBytes || 0) -
                      Number(current.declaredSizeBytes || current.sizeBytes || 0),
                  ),
                  'printShop.uploadQuota.finalizingCount': Math.max(
                    0,
                    Number(quota.finalizingCount || 0) -
                      (current.status === 'finalizing' ? 1 : 0),
                  ),
                  updatedAt: this.now(),
                });
              }
            }
            claimed = true;
          });
          if (!claimed) continue;
          if (asset.storagePath) {
            await this.deps.storage
              .bucket()
              .file(asset.storagePath)
              .delete({ ignoreNotFound: true });
          }
          const purgedAt = this.now();
          await this.deps.db.runTransaction(async (transaction: any) => {
            const fresh = await transaction.get(assetDoc.ref);
            if (fresh.data()?.purgeClaimToken !== claimToken) return;
            transaction.update(assetDoc.ref, {
              status: 'purged',
              assetsPurgedAt: purgedAt,
              purgeReason: 'prepared_upload_expired',
              purgeClaimToken: FieldValue.delete(),
              purgeClaimedAt: FieldValue.delete(),
              finalizeClaimToken: FieldValue.delete(),
              finalizeClaimedAt: FieldValue.delete(),
              updatedAt: purgedAt,
            });
          });
          preparedPurged++;
        } catch (error: any) {
          failed.push({
            orderId: asset.orderId || assetDoc.id,
            error: String(error?.message || error).slice(0, 500),
          });
          await this.deps.db.runTransaction(async (transaction: any) => {
            const fresh = await transaction.get(assetDoc.ref);
            if (fresh.data()?.purgeClaimToken !== claimToken) return;
            transaction.update(assetDoc.ref, {
              status: 'prepared',
              purgeClaimToken: FieldValue.delete(),
              purgeClaimedAt: FieldValue.delete(),
              purgeLastError: String(error?.message || error).slice(0, 500),
              updatedAt: this.now(),
            });
          }).catch(() => undefined);
        }
      }
    } catch (error: any) {
      // Un adapter Firestore privo di collectionGroup non deve impedire il
      // cleanup degli ordini; in produzione Admin SDK lo supporta sempre.
      if (typeof this.deps.db.collectionGroup === 'function') {
        failed.push({ orderId: 'prepared-assets', error: String(error?.message || error).slice(0, 500) });
      }
    }
    return { eligible: eligible.length, purged, preparedPurged, failed, dryRun };
  }

  async retryPendingGcsLifecycle(limit = 5): Promise<{ attempted: number }> {
    const snapshot = await this.deps.db
      .collection('orders')
      .where('orderType', '==', 'print_shop')
      .get();
    const pending = snapshot.docs
      .filter((doc: any) =>
        doc.data()?.fulfillment?.status === 'delivered' &&
        doc.data()?.retention?.status !== 'purged' &&
        doc.data()?.retention?.gcsLifecycle?.status !== 'armed',
      )
      .slice(0, Math.max(1, Math.min(limit, 25)));
    for (const doc of pending) {
      const deliveredAt = doc.data()?.fulfillment?.deliveredAt;
      if (!deliveredAt) continue;
      await this.armGcsLifecycleForDeliveredOrder(doc.id, deliveredAt).catch(() => undefined);
    }
    return { attempted: pending.length };
  }

  private async requireOwnerOrder(
    identity: PrintShopIdentity,
    orderId: string,
  ): Promise<any> {
    const order = await this.requirePrintOrder(orderId);
    if (order.ownerUid !== identity.uid) {
      // Non rivelare l'esistenza dell'ordine di un altro cliente.
      throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
    }
    return order;
  }

  private idempotency(
    uid: string,
    scope: string,
    key: string | undefined,
    payload: unknown,
    resourceType: 'order' | 'asset',
  ):
    | {
        ref: any;
        scope: string;
        keyHash: string;
        payloadHash: string;
        resourceId: string;
      }
    | undefined {
    if (!key) return undefined;
    const normalized = key.trim();
    if (!/^[a-z0-9._:-]{8,200}$/i.test(normalized)) {
      throw new PrintShopHttpError(
        400,
        'invalid_idempotency_key',
        'Idempotency-Key non valida',
      );
    }
    const keyHash = hashId(normalized);
    const markerId = hashId(`${uid}:${scope}:${normalized}`);
    return {
      ref: this.deps.db.collection('printShopIdempotency').doc(markerId),
      scope,
      keyHash,
      payloadHash: createHash('sha256').update(stableStringify(payload)).digest('hex'),
      resourceId: `${resourceType === 'order' ? 'ps' : 'pa'}_${markerId.slice(0, 28)}`,
    };
  }

  private async assertLiveRetentionConfigured(): Promise<void> {
    if (this.deps.paypal.config.environment !== 'live') return;
    const status = await this.checkGcsLifecycleConfiguration();
    if (!status.configured) {
      throw new PrintShopHttpError(
        503,
        'retention_lifecycle_not_configured',
        'Checkout live sospeso: configura e verifica la retention automatica degli originali',
      );
    }
  }

  private async loadSellerSnapshot(): Promise<PrintShopSellerSnapshot> {
    const doc = await this.deps.db.collection('settings').doc('studio').get();
    const data = doc.exists ? doc.data() : undefined;
    const snapshot: PrintShopSellerSnapshot = {
      name: cleanText(data?.name || data?.ragioneSociale, 200) || '',
      email: normalizeEmail(cleanText(data?.email, 254) || ''),
      phone: cleanText(data?.phone || data?.telefono, 60) || '',
      fiscalAddress: {
        street: cleanText(data?.fiscalVia || data?.address, 240) || '',
        postalCode: cleanText(data?.fiscalCap, 20) || '',
        city: cleanText(data?.fiscalComune, 120) || '',
        province: (cleanText(data?.fiscalProvincia, 10) || '').toUpperCase(),
        country: 'IT',
      },
      vatNumber: cleanText(data?.partitaIVA || data?.partitaIva, 40) || '',
      fiscalCode: cleanText(data?.codiceFiscale, 40) || '',
    };
    const address = snapshot.fiscalAddress;
    if (
      !snapshot.name ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(snapshot.email) ||
      !snapshot.phone ||
      !address.street ||
      !address.postalCode ||
      !address.city ||
      !address.province ||
      (!snapshot.vatNumber && !snapshot.fiscalCode)
    ) {
      throw new PrintShopHttpError(
        503,
        'seller_settings_incomplete',
        'Completa i dati fiscali e di contatto dello studio prima di attivare il checkout',
      );
    }
    return snapshot;
  }

  private async checkGcsLifecycleConfiguration(
    force = false,
  ): Promise<{ configured: boolean; bucket?: string }> {
    const checkedAt = Date.now();
    if (
      !force &&
      this.lifecycleCheckCache &&
      this.lifecycleCheckCache.checkedAt > checkedAt - 10 * 60_000
    ) {
      return {
        configured: this.lifecycleCheckCache.configured,
        ...(this.lifecycleCheckCache.bucket ? { bucket: this.lifecycleCheckCache.bucket } : {}),
      };
    }
    try {
      const bucket = this.deps.storage.bucket();
      const [metadata] = await bucket.getMetadata();
      const rules = Array.isArray(metadata.lifecycle?.rule) ? metadata.lifecycle.rule : [];
      const configured = rules.some((rule: any) =>
        rule?.action?.type === 'Delete' &&
        Number(rule?.condition?.daysSinceCustomTime) === this.retentionDays &&
        Array.isArray(rule?.condition?.matchesPrefix) &&
        rule.condition.matchesPrefix.includes('print-orders/'),
      );
      this.lifecycleCheckCache = {
        configured,
        checkedAt,
        ...(bucket.name ? { bucket: bucket.name } : {}),
      };
      return { configured, ...(bucket.name ? { bucket: bucket.name } : {}) };
    } catch {
      this.lifecycleCheckCache = { configured: false, checkedAt };
      return { configured: false };
    }
  }

  private draftRetention(now: Timestamp, order?: any) {
    if (order?.printRecovery?.version === 1) {
      return {
        status: 'scheduled', reason: 'draft',
        assetRetentionDays: Math.max(8, this.draftRetentionDays),
        deleteAfter: order.printRecovery.expiresAt,
      };
    }
    return {
      status: 'scheduled',
      reason: 'draft',
      assetRetentionDays: this.draftRetentionDays,
      deleteAfter: Timestamp.fromMillis(
        now.toMillis() + this.draftRetentionDays * 24 * 60 * 60 * 1000,
      ),
    };
  }

  private cancelledRetention(now: Timestamp, reason: 'cancelled' | 'refunded') {
    return {
      status: 'scheduled',
      reason,
      assetRetentionDays: this.cancelledRetentionDays,
      deleteAfter: Timestamp.fromMillis(
        now.toMillis() + this.cancelledRetentionDays * 24 * 60 * 60 * 1000,
      ),
    };
  }

  private async releaseFinalizeClaim(
    orderRef: any,
    assetRef: any,
    claimToken: string,
    error: unknown,
  ): Promise<void> {
    await this.deps.db.runTransaction(async (transaction: any) => {
      const [orderDoc, assetDoc] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(assetRef),
      ]);
      if (!assetDoc.exists || assetDoc.data()?.finalizeClaimToken !== claimToken) return;
      const now = this.now();
      transaction.update(assetRef, {
        status: 'prepared',
        finalizeClaimToken: FieldValue.delete(),
        finalizeClaimedAt: FieldValue.delete(),
        finalizeLastError: String((error as any)?.message || error).slice(0, 500),
        updatedAt: now,
      });
      if (orderDoc.exists) {
        const quota = orderDoc.data()?.printShop?.uploadQuota || {};
        transaction.update(orderRef, {
          'printShop.uploadQuota.finalizingCount': Math.max(
            0,
            Number(quota.finalizingCount || 1) - 1,
          ),
          updatedAt: now,
        });
      }
    }).catch(() => undefined);
  }

  private async releaseCaptureClaim(
    orderRef: any,
    claimToken: string,
    error: unknown,
  ): Promise<void> {
    await this.deps.db.runTransaction(async (transaction: any) => {
      const orderDoc = await transaction.get(orderRef);
      if (
        !orderDoc.exists ||
        orderDoc.data()?.payment?.captureClaimToken !== claimToken ||
        orderDoc.data()?.payment?.status === 'paid'
      ) {
        return;
      }
      const now = this.now();
      const order = orderDoc.data();
      const {
        captureClaimToken: _claimToken,
        captureClaimedAt: _claimedAt,
        ...payment
      } = order.payment || {};
      transaction.update(orderRef, {
        payment: {
          ...payment,
          captureStatus: 'retryable',
          captureFailedAt: now,
          captureLastError: String((error as any)?.message || error).slice(0, 500),
        },
        retention: {
          ...(order.retention || {}),
          status: 'scheduled',
          deleteAfter: Timestamp.fromMillis(
            Math.max(
              timestampMillis(order.retention?.deleteAfter),
              now.toMillis() + 24 * 60 * 60 * 1000,
            ),
          ),
        },
        updatedAt: now,
      });
    }).catch(() => undefined);
  }

  private async cleanupTerminalLabShipments(orderId: string): Promise<void> {
    const snapshot = await this.deps.db
      .collection('labShipments')
      .where('orderId', '==', orderId)
      .get();
    for (const shipmentDoc of snapshot.docs) {
      const shipment = shipmentDoc.data();
      if (shipment.sourceType !== 'print_shop' || shipment.status === 'scaduto') continue;
      const now = this.now();
      await shipmentDoc.ref.update({ expiresAt: now, updatedAt: now });
      if (!shipment.driveFolderId || !this.deps.drive?.deleteDriveFile) continue;
      try {
        if (
          shipment.drivePermissionId &&
          !shipment.drivePermissionRevokedAt &&
          this.deps.drive.revokeShipmentFolderPermission
        ) {
          await this.deps.drive.revokeShipmentFolderPermission(
            shipment.driveFolderId,
            shipment.drivePermissionId,
          );
          await shipmentDoc.ref.update({
            drivePermissionRevokedAt: this.now(),
            updatedAt: this.now(),
          });
        }
        await this.deps.drive.deleteDriveFile(shipment.driveFolderId);
        await shipmentDoc.ref.update({
          status: 'scaduto',
          deletedFromDrive: true,
          terminalCleanupAt: this.now(),
          updatedAt: this.now(),
        });
      } catch (error: any) {
        await shipmentDoc.ref.update({
          expiresAt: this.now(),
          terminalCleanupLastError: String(error?.message || error).slice(0, 500),
          updatedAt: this.now(),
        });
      }
    }
  }

  private async ensureUploadQuota(orderId: string, ownerUid: string): Promise<void> {
    const orderRef = this.deps.db.collection('orders').doc(orderId);
    const orderDoc = await orderRef.get();
    if (Number.isSafeInteger(orderDoc.data()?.printShop?.uploadQuota?.assetCount)) return;
    const assetsSnapshot = await orderRef.collection('assets').get();
    const computed = assetsSnapshot.docs.reduce(
      (
        quota: {
          assetCount: number;
          totalDeclaredBytes: number;
          readyCount: number;
          finalizingCount: number;
        },
        doc: any,
      ) => {
        const asset = doc.data();
        if (asset.status === 'purged') return quota;
        quota.assetCount++;
        quota.totalDeclaredBytes += Number(asset.declaredSizeBytes || asset.sizeBytes || 0);
        if (asset.status === 'ready') quota.readyCount++;
        if (asset.status === 'finalizing') quota.finalizingCount++;
        return quota;
      },
      { assetCount: 0, totalDeclaredBytes: 0, readyCount: 0, finalizingCount: 0 },
    );
    await this.deps.db.runTransaction(async (transaction: any) => {
      const fresh = await transaction.get(orderRef);
      if (!fresh.exists || fresh.data()?.ownerUid !== ownerUid) {
        throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
      }
      if (Number.isSafeInteger(fresh.data()?.printShop?.uploadQuota?.assetCount)) return;
      transaction.update(orderRef, {
        'printShop.uploadQuota': {
          ...computed,
          version: 1,
          backfilledAt: this.now(),
        },
        updatedAt: this.now(),
      });
    });
  }

  private async requirePrintOrder(orderId: string): Promise<any> {
    assertDocumentId(orderId, 'orderId');
    const doc = await this.deps.db.collection('orders').doc(orderId).get();
    if (!doc.exists || doc.data()?.orderType !== 'print_shop') {
      throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
    }
    return { id: doc.id, ...doc.data() };
  }

  private async listAssets(orderId: string): Promise<any[]> {
    const snapshot = await this.deps.db
      .collection('orders')
      .doc(orderId)
      .collection('assets')
      .get();
    return snapshot.docs.map((doc: any) => ({ id: doc.id, ...doc.data() }));
  }

  private async requireReadyAssets(
    orderId: string,
    items: readonly PrintOrderItemSnapshot[],
  ): Promise<Map<string, any>> {
    const assetIds = new Set(
      items.flatMap(item => item.assignments.map(assignment => assignment.assetId)),
    );
    const assetsById = new Map<string, any>();
    for (const assetId of assetIds) {
      assertDocumentId(assetId, 'assetId');
      const doc = await this.deps.db
        .collection('orders')
        .doc(orderId)
        .collection('assets')
        .doc(assetId)
        .get();
      if (!doc.exists || doc.data()?.status !== 'ready') {
        throw new PrintShopHttpError(
          409,
          'asset_not_ready',
          'Completa il caricamento di tutte le fotografie prima del riepilogo',
          { assetId },
        );
      }
      assetsById.set(assetId, { id: doc.id, ref: doc.ref, ...doc.data() });
    }
    for (const item of items) {
      if (item.pricingModel !== 'package') continue;
      const hashes = new Set<string>();
      const visualFingerprints: Array<{
        assetId: string;
        hash: string;
        color: { r: number; g: number; b: number };
      }> = [];
      for (const assignment of item.assignments) {
        const asset = assetsById.get(assignment.assetId);
        const hash = asset?.sha256;
        if (typeof hash !== 'string' || !hash) {
          throw new PrintShopHttpError(
            409,
            'asset_not_ready',
            'Una fotografia non è stata verificata correttamente',
            { assetId: assignment.assetId },
          );
        }
        if (hashes.has(hash)) {
          throw new PrintShopHttpError(
            400,
            'duplicate_photo_content',
            'Le 50 fotografie Polaroid devono essere tutte diverse, anche se hanno nomi differenti',
            { assetId: assignment.assetId },
          );
        }
        hashes.add(hash);
        if (
          typeof asset?.perceptualHash !== 'string' ||
          !/^[a-f0-9]{16}$/i.test(asset.perceptualHash) ||
          !Number.isFinite(asset?.perceptualColor?.r) ||
          !Number.isFinite(asset?.perceptualColor?.g) ||
          !Number.isFinite(asset?.perceptualColor?.b)
        ) {
          throw new PrintShopHttpError(
            409,
            'asset_not_ready',
            'Una fotografia non dispone della verifica visiva richiesta',
            { assetId: assignment.assetId },
          );
        }
        const duplicateVisual = visualFingerprints.find(candidate =>
          perceptualHammingDistance(candidate.hash, asset.perceptualHash) <= 6 &&
          colorDistance(candidate.color, asset.perceptualColor) <= 45,
        );
        if (duplicateVisual) {
          throw new PrintShopHttpError(
            400,
            'duplicate_photo_content',
            'Le 50 fotografie Polaroid devono essere visivamente tutte diverse',
            { assetId: assignment.assetId, duplicateOf: duplicateVisual.assetId },
          );
        }
        visualFingerprints.push({
          assetId: assignment.assetId,
          hash: asset.perceptualHash,
          color: asset.perceptualColor,
        });
      }
    }
    return assetsById;
  }

  /**
   * Produces the immutable Polaroid production sheet.  This deliberately runs
   * only when the paid artefact is exported: customer uploads remain private
   * originals and are never overwritten.
   */
  private async composePolaroid(asset: any, composition?: any): Promise<Buffer> {
    const source = await this.deps.storage.bucket().file(asset.storagePath).download();
    // Apply EXIF orientation before measuring/cropping: coordinates from the
    // editor are always expressed in the displayed (upright) image space.
    const orientedBuffer = await sharp(source[0], {
      failOn: 'error',
      limitInputPixels: this.maxImagePixels,
    }).rotate().toBuffer();
    const image = sharp(orientedBuffer, { failOn: 'error', limitInputPixels: this.maxImagePixels });
    const metadata = await image.metadata();
    const sourceWidth = Number(metadata.width || 0);
    const sourceHeight = Number(metadata.height || 0);
    if (!sourceWidth || !sourceHeight) {
      throw new PrintShopHttpError(409, 'invalid_jpeg', 'Il file Polaroid non contiene una fotografia');
    }
    const zoom = Number.isFinite(composition?.zoom) ? Math.min(4, Math.max(1, composition.zoom)) : 1;
    const x = Number.isFinite(composition?.x) ? Math.min(1, Math.max(0, composition.x)) : 0.5;
    const y = Number.isFinite(composition?.y) ? Math.min(1, Math.max(0, composition.y)) : 0.5;
    const targetAspect = 1008 / 1260;
    const sourceAspect = sourceWidth / sourceHeight;
    let cropWidth = sourceWidth;
    let cropHeight = sourceHeight;
    if (sourceAspect > targetAspect) cropWidth = Math.round(sourceHeight * targetAspect);
    else cropHeight = Math.round(sourceWidth / targetAspect);
    cropWidth = Math.max(1, Math.round(cropWidth / zoom));
    cropHeight = Math.max(1, Math.round(cropHeight / zoom));
    const left = Math.max(0, Math.min(sourceWidth - cropWidth, Math.round(x * sourceWidth - cropWidth / 2)));
    const top = Math.max(0, Math.min(sourceHeight - cropHeight, Math.round(y * sourceHeight - cropHeight / 2)));
    const cropped = await image
      .extract({ left, top, width: cropWidth, height: cropHeight })
      .resize(1008, 1260, { fit: 'fill' })
      .jpeg({ quality: 95 })
      .toBuffer();
    return sharp({
      create: {
        width: 1200,
        height: 1800,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .composite([{ input: cropped, left: 96, top: 96 }])
      .withMetadata({ density: Math.max(72, Math.round(1008 / (84 / 25.4))) })
      .jpeg({ quality: 95 })
      .toBuffer();
  }

  private async loadCatalog(): Promise<PrintShopCatalogProduct[]> {
    let snapshot: any;
    try {
      snapshot = await this.deps.db
        .collection('products')
        .where('attivo', '==', true)
        .get();
    } catch (error: any) {
      throw new PrintShopHttpError(
        503,
        'catalog_unavailable',
        'Catalogo temporaneamente non disponibile',
        String(error?.message || error),
      );
    }
    const candidates = snapshot.docs
      .map((doc: any) => ({ id: doc.id, ...doc.data() }))
      .filter((product: any) =>
        Array.isArray(product.salesChannels) &&
        product.salesChannels.includes('print_shop') &&
        typeof product.sku === 'string' &&
        PRINT_SHOP_CATALOG_SKUS.has(product.sku.trim().toLocaleUpperCase('en-US')),
      );
    if (candidates.length === 0) {
      throw new PrintShopHttpError(
        503,
        'catalog_not_seeded',
        'Il catalogo stampe non è ancora disponibile',
      );
    }
    const invalid = candidates.find((product: any) => !isCatalogProduct(product));
    if (invalid) {
      throw new PrintShopHttpError(
        503,
        'catalog_invalid',
        `Il prodotto ${cleanText(invalid.sku || invalid.id, 100) || 'senza SKU'} ha una configurazione non valida`,
      );
    }
    const catalog = candidates as PrintShopCatalogProduct[];
    const normalizedSkus = catalog.map(product => product.sku.trim().toUpperCase());
    if (new Set(normalizedSkus).size !== normalizedSkus.length) {
      throw new PrintShopHttpError(503, 'catalog_invalid', 'Il catalogo contiene SKU duplicati');
    }
    return catalog.sort((a, b) => a.displayOrder - b.displayOrder);
  }
}

export function extractCompletedCapture(
  response: PayPalOrderResponse,
): CompletedCapture | null {
  for (const unit of response.purchase_units || []) {
    for (const capture of unit.payments?.captures || []) {
      const amountCents = paypalValueToCents(capture.amount?.value);
      if (
        typeof capture.id !== 'string' ||
        String(capture.status || '').toUpperCase() !== 'COMPLETED' ||
        amountCents === null
      ) {
        continue;
      }
      return {
        captureId: capture.id,
        paypalOrderId: response.id,
        amountCents,
        currency: String(capture.amount?.currency_code || ''),
        status: String(capture.status),
        customId: cleanText(unit.custom_id, 200),
        invoiceId: cleanText(unit.invoice_id, 200),
        merchantId: cleanText(unit.payee?.merchant_id || capture.payee?.merchant_id, 200),
        payerEmail: cleanText(response.payer?.email_address, 254),
        ...paypalFeeFields(capture.seller_receivable_breakdown, capture.amount?.currency_code),
        raw: response,
      };
    }
  }
  return null;
}

function captureFromWebhook(event: any): CompletedCapture | null {
  const resource = event?.resource || {};
  const amountCents = paypalValueToCents(resource.amount?.value);
  const captureId = cleanText(resource.id, 200);
  const paypalOrderId = cleanText(
    resource.supplementary_data?.related_ids?.order_id,
    200,
  );
  if (!captureId || !paypalOrderId || amountCents === null) return null;
  return {
    captureId,
    paypalOrderId,
    amountCents,
    currency: String(resource.amount?.currency_code || ''),
    status: String(resource.status || ''),
    customId: cleanText(resource.custom_id, 200),
    invoiceId: cleanText(resource.invoice_id, 200),
    merchantId: cleanText(resource.payee?.merchant_id, 200),
    payerEmail: cleanText(resource.payer?.email_address, 254),
    ...paypalFeeFields(resource.seller_receivable_breakdown, resource.amount?.currency_code),
    raw: event,
  };
}

function paypalFeeFields(
  breakdown: any,
  captureCurrency: unknown,
): { paypalFeeCents?: number } {
  const fee = paypalValueToCents(breakdown?.paypal_fee?.value);
  if (
    fee === null ||
    String(breakdown?.paypal_fee?.currency_code || captureCurrency || '') !== PRINT_SHOP_CURRENCY
  ) {
    return {};
  }
  return { paypalFeeCents: fee };
}

function validateCaptureAgainstOrder(
  orderId: string,
  order: any,
  capture: CompletedCapture,
  expectedMerchantId?: string,
): void {
  if (
    capture.status.toUpperCase() !== 'COMPLETED' ||
    capture.paypalOrderId !== order.payment?.paypalOrderId ||
    capture.amountCents !== Number(order.totals?.totalCents) ||
    capture.currency !== PRINT_SHOP_CURRENCY ||
    (capture.customId && capture.customId !== orderId) ||
    (capture.invoiceId &&
      capture.invoiceId !== (order.payment?.invoiceId || order.orderNumber)) ||
    (expectedMerchantId && capture.merchantId !== expectedMerchantId)
  ) {
    throw new PrintShopHttpError(
      409,
      'paypal_capture_mismatch',
      'Il pagamento PayPal non corrisponde all’ordine',
    );
  }
}

function mapPayPalError(error: unknown): PrintShopHttpError {
  if (error instanceof PrintShopHttpError) return error;
  if (error instanceof PayPalConfigurationError) {
    return new PrintShopHttpError(503, 'paypal_not_configured', error.message);
  }
  if (error instanceof PayPalApiError) {
    return new PrintShopHttpError(
      error.status >= 400 && error.status < 500 ? 409 : 502,
      'paypal_error',
      'PayPal non ha completato l’operazione',
      error.details,
    );
  }
  return new PrintShopHttpError(502, 'paypal_error', 'PayPal temporaneamente non disponibile');
}

function quoteFingerprint(quote: PrintShopQuote): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        currency: quote.currency,
        catalogVersion: quote.catalogVersion,
        totals: quote.totals,
        coupon: quote.coupon,
        fulfillment: quote.fulfillment,
        items: quote.items,
      }),
    )
    .digest('hex');
}

function normalizeCouponCode(raw: unknown): string {
  if (raw == null || String(raw).trim() === '') return '';
  const code = String(raw).trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,32}$/.test(code)) {
    throw new PrintShopHttpError(400, 'coupon_invalid', 'Il codice coupon non è valido');
  }
  return code;
}

function normalizeCouponInput(input: PrintShopCouponInput): PrintShopCouponInput {
  const code = normalizeCouponCode(input.code);
  const startsAt = Date.parse(input.startsAt);
  const endsAt = Date.parse(input.endsAt);
  const scope = input.scope === 'selected' ? 'selected' : 'all';
  const minPrintQuantity = input.minPrintQuantity ?? 0;
  const eligibleSkus = [...new Set(
    (Array.isArray(input.eligibleSkus) ? input.eligibleSkus : [])
      .map(value => normalizeCatalogSku(value))
      .filter(Boolean),
  )].sort();
  if (!code || !Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt) {
    throw new PrintShopHttpError(400, 'invalid_coupon', 'I dati del coupon non sono validi');
  }
  if (
    !Number.isSafeInteger(input.value) || input.value <= 0 ||
    (input.discountType === 'percentage' && input.value > 100) ||
    ((input.discountType === 'fixed' || input.discountType === 'fixed_total') && input.value > 100_000_000) ||
    !Number.isSafeInteger(minPrintQuantity) || minPrintQuantity < 0 || minPrintQuantity > 100_000 ||
    (input.discountType === 'fixed_total' && minPrintQuantity < 1) ||
    (input.maxUses !== null && (!Number.isSafeInteger(input.maxUses) || input.maxUses < 1))
  ) {
    throw new PrintShopHttpError(400, 'invalid_coupon', 'Valore o limite utilizzi del coupon non valido');
  }
  if (
    eligibleSkus.length > 100 ||
    (scope === 'selected' && eligibleSkus.length === 0)
  ) {
    throw new PrintShopHttpError(
      400,
      'invalid_coupon_formats',
      'Seleziona almeno un formato, oppure scegli tutto lo shop',
    );
  }
  return {
    ...input,
    code,
    scope,
    eligibleSkus: scope === 'selected' ? eligibleSkus : [],
    minPrintQuantity,
    showOnPromotionsPage: input.showOnPromotionsPage === true,
    startsAt: new Date(startsAt).toISOString(),
    endsAt: new Date(endsAt).toISOString(),
  };
}

function timestampToIso(value: any): string | undefined {
  const millis = timestampMillis(value);
  return millis > 0 ? new Date(millis).toISOString() : undefined;
}

function couponForAdmin(id: string, value: any): Record<string, unknown> {
  const usedCount = Math.max(0, Number(value?.usedCount || 0));
  const reservedCount = Math.max(0, Number(value?.reservedCount || 0));
  const maxUses = value?.maxUses == null ? null : Number(value.maxUses);
  return {
    id,
    code: String(value?.code || ''),
    discountType: value?.discountType,
    value: Number(value?.value || 0),
    scope: couponScope(value),
    eligibleSkus: couponEligibleSkus(value),
    minPrintQuantity: couponMinPrintQuantity(value),
    startsAt: timestampToIso(value?.startsAt) || '',
    endsAt: timestampToIso(value?.endsAt) || '',
    maxUses,
    usedCount,
    reservedCount,
    remainingUses: maxUses === null ? null : Math.max(0, maxUses - usedCount - reservedCount),
    active: value?.active === true,
    showOnPromotionsPage: value?.showOnPromotionsPage === true,
    ...(isAdminCouponGraphic(value?.graphic) ? { graphic: value.graphic } : {}),
    ...(timestampToIso(value?.createdAt) ? { createdAt: timestampToIso(value.createdAt) } : {}),
    ...(timestampToIso(value?.updatedAt) ? { updatedAt: timestampToIso(value.updatedAt) } : {}),
  };
}

function isAdminCouponGraphic(value: any): value is PrintShopCouponGraphic {
  return Boolean(
    value &&
    PROMOTION_GRAPHIC_TEMPLATES.has(value.templateId) &&
    Object.prototype.hasOwnProperty.call(PROMOTION_GRAPHIC_SIZES, value.placementId) &&
    Number.isSafeInteger(value.width) &&
    Number.isSafeInteger(value.height) &&
    value.contentType === 'image/jpeg' &&
    typeof value.imageUrl === 'string' &&
    value.imageUrl.startsWith('https://firebasestorage.googleapis.com/') &&
    typeof value.storagePath === 'string' &&
    value.storagePath.startsWith('print-shop/promotions/'),
  );
}

function isPublicPromotionGraphic(value: any): value is PrintShopCouponGraphic {
  return Boolean(
    isAdminCouponGraphic(value) &&
    PROMOTION_GRAPHIC_SIZES[value.placementId as PrintShopGraphicPlacementId]?.[0] === value.width &&
    PROMOTION_GRAPHIC_SIZES[value.placementId as PrintShopGraphicPlacementId]?.[1] === value.height,
  );
}

function validateCouponUsable(coupon: any, nowMillis: number): void {
  if (!coupon || typeof coupon !== 'object') {
    throw new PrintShopHttpError(400, 'coupon_invalid', 'Il codice coupon non è valido');
  }
  if (coupon.active !== true) {
    throw new PrintShopHttpError(409, 'coupon_inactive', 'Questo coupon è disattivato');
  }
  const startsAt = timestampMillis(coupon.startsAt);
  const endsAt = timestampMillis(coupon.endsAt);
  if (startsAt > nowMillis) {
    throw new PrintShopHttpError(409, 'coupon_not_started', 'Questo coupon non è ancora valido');
  }
  if (!endsAt || endsAt < nowMillis) {
    throw new PrintShopHttpError(409, 'coupon_expired', 'Questo coupon è scaduto');
  }
}

function couponDiscountCents(coupon: any, subtotalCents: number): number {
  const value = Number(coupon.value);
  return Math.min(
    Math.max(0, subtotalCents),
    coupon.discountType === 'percentage'
      ? Math.round(subtotalCents * value / 100)
      : coupon.discountType === 'fixed_total'
        ? Math.max(0, subtotalCents - value)
      : value,
  );
}

function couponScope(coupon: any): 'all' | 'selected' {
  return coupon?.scope === 'selected' ? 'selected' : 'all';
}

function couponEligibleSkus(coupon: any): string[] {
  if (couponScope(coupon) !== 'selected' || !Array.isArray(coupon?.eligibleSkus)) return [];
  const normalized = coupon.eligibleSkus
    .map((sku: unknown) => String(sku).trim())
    .filter((sku: string) => sku.length > 0);
  return [...new Set<string>(normalized)].sort();
}

function couponEligibleSubtotal(coupon: any, items: readonly any[]): number {
  if (couponScope(coupon) !== 'selected') {
    return items.reduce((sum, item) => sum + Math.max(0, Number(item.lineTotalCents) || 0), 0);
  }
  const eligible = new Set(couponEligibleSkus(coupon));
  return items.reduce(
    (sum, item) => eligible.has(String(item.sku || '').trim())
      ? sum + Math.max(0, Number(item.lineTotalCents) || 0)
      : sum,
    0,
  );
}

function couponMinPrintQuantity(coupon: any): number {
  if (coupon?.minPrintQuantity == null) return 0;
  const value = Number(coupon?.minPrintQuantity ?? 0);
  if (!Number.isSafeInteger(value) || value < 0 || value > 100_000) {
    throw new PrintShopHttpError(409, 'coupon_invalid', 'La soglia minima del coupon non è valida');
  }
  return value;
}

function couponEligiblePrintQuantity(coupon: any, items: readonly any[]): number {
  const eligibleSkus = new Set(couponEligibleSkus(coupon));
  return items.reduce((total, item) => {
    if (couponScope(coupon) === 'selected' && !eligibleSkus.has(String(item.sku || '').trim())) {
      return total;
    }
    const copies = Array.isArray(item.assignments)
      ? item.assignments.reduce(
        (sum: number, assignment: any) => sum + Math.max(0, Number(assignment.copies) || 0),
        0,
      )
      : 0;
    return total + copies;
  }, 0);
}

function assertCouponMatchesSnapshot(coupon: any, applied: any, order: any): void {
  const scope = couponScope(coupon);
  const appliedScope = couponScope(applied);
  const eligibleSkus = couponEligibleSkus(coupon);
  const appliedEligibleSkus = couponEligibleSkus(applied);
  const items = order?.printShop?.items || [];
  const eligibleSubtotalCents = couponEligibleSubtotal(coupon, items);
  const minPrintQuantity = couponMinPrintQuantity(coupon);
  const eligiblePrintQuantity = couponEligiblePrintQuantity(coupon, items);
  const totalPrintQuantity = couponEligiblePrintQuantity({ scope: 'all' }, items);
  const quantityInvalid = coupon?.discountType === 'fixed_total'
    ? eligiblePrintQuantity !== minPrintQuantity || totalPrintQuantity !== minPrintQuantity
    : eligiblePrintQuantity < minPrintQuantity;
  if (
    normalizeCouponCode(coupon?.normalizedCode || coupon?.code) !== normalizeCouponCode(applied?.code) ||
    coupon?.discountType !== applied?.discountType ||
    Number(coupon?.value) !== Number(applied?.value) ||
    scope !== appliedScope ||
    eligibleSkus.join('|') !== appliedEligibleSkus.join('|') ||
    minPrintQuantity !== couponMinPrintQuantity(applied) ||
    quantityInvalid ||
    (scope === 'selected' && eligibleSubtotalCents <= 0) ||
    couponDiscountCents(coupon, eligibleSubtotalCents) !== Number(applied?.discountCents)
  ) {
    throw new PrintShopHttpError(409, 'coupon_changed', 'Le condizioni del coupon sono cambiate: aggiorna il riepilogo');
  }
}

function validateCouponRedemptionForCapture(
  applied: any,
  redemptionDoc: any,
  couponDoc: any,
  reservations: any,
  order: any,
  nowMillis: number,
): void {
  if (!couponDoc?.exists) {
    throw new PrintShopHttpError(409, 'coupon_invalid', 'Il coupon non è più disponibile');
  }
  validateCouponUsable(couponDoc.data(), nowMillis);
  assertCouponMatchesSnapshot(couponDoc.data(), applied, order);
  const redemption = redemptionDoc?.data();
  if (
    !redemptionDoc?.exists ||
    redemption?.state !== 'reserved' ||
    redemption?.couponId !== applied.id ||
    redemption?.quoteFingerprint !== order.quoteFingerprint ||
    timestampMillis(redemption?.expiresAt) <= nowMillis
  ) {
    throw new PrintShopHttpError(409, 'coupon_reservation_expired', 'La prenotazione del coupon è scaduta: aggiorna il riepilogo');
  }
  const activeCount = (reservations?.docs || []).filter((entry: any) =>
    entry.data()?.state === 'reserved' &&
    timestampMillis(entry.data()?.expiresAt) > nowMillis,
  ).length;
  const maximum = couponDoc.data()?.maxUses == null ? null : Number(couponDoc.data().maxUses);
  if (maximum !== null && Number(couponDoc.data()?.usedCount || 0) + activeCount > maximum) {
    throw new PrintShopHttpError(409, 'coupon_exhausted', 'Il coupon ha raggiunto il limite massimo di utilizzi');
  }
}

function validateCouponRedemptionForPayment(
  applied: any,
  redemptionDoc: any,
  order: any,
): void {
  // PayPal has already captured the money. Validate the frozen reservation,
  // not today's editable coupon terms; pre-capture validation happens earlier.
  const redemption = redemptionDoc?.data();
  if (
    !redemptionDoc?.exists ||
    !['reserved', 'redeemed'].includes(redemption?.state) ||
    redemption?.couponId !== applied.id ||
    redemption?.quoteFingerprint !== order.quoteFingerprint ||
    normalizeCouponCode(redemption?.code) !== normalizeCouponCode(applied?.code) ||
    Number(redemption?.discountCents) !== Number(applied?.discountCents)
  ) {
    throw new PrintShopHttpError(409, 'coupon_reservation_missing', 'Prenotazione coupon dell’ordine non trovata');
  }
}

function frozenPrintQuoteHash(order: any): string {
  return hashId(stableStringify({
    currency: order.currency, catalogVersion: order.catalogVersion, totals: order.totals,
    items: order.printShop?.items, fulfillment: { method: order.fulfillment?.method },
  }));
}

function manualAcceptanceSnapshotHash(order: any): string {
  return hashId(stableStringify({
    quoteHash: frozenPrintQuoteHash(order), ownerUid: order.ownerUid,
    shippingAddress: order.fulfillment?.shippingAddress || null,
    billingDetails: order.billingDetails || null,
  }));
}

function hasBoundAdminAcceptance(order: any): boolean {
  const acceptance = order.printShop?.adminAcceptance;
  return Boolean(acceptance?.version === 1 && acceptance.source === 'offline_request' &&
    timestampMillis(acceptance.acceptedAt) > 0 && acceptance.by && acceptance.note &&
    acceptance.recordId && acceptance.quoteFingerprint === order.quoteFingerprint &&
    acceptance.amountCents === order.totals?.totalCents &&
    acceptance.snapshotHash === manualAcceptanceSnapshotHash(order));
}

function requiredPaymentNote(input: { note: string; confirmed: boolean }): string {
  const note = cleanText(input.note, 500);
  if (input.confirmed !== true || !note || typeof input.note !== 'string' || input.note.trim().length > 500) {
    throw new PrintShopHttpError(400, 'payment_confirmation_required',
      'Inserisci una motivazione e conferma esplicitamente l’operazione.');
  }
  return note;
}

function hasPrintFinancialActivity(order: any): boolean {
  return Boolean(
    ['paid', 'paid_action_required', 'partially_refunded', 'refunded'].includes(order?.payment?.status) ||
    order?.payment?.paypalCaptureId || Number(order?.payment?.refundedCents || 0) > 0 ||
    order?.payment?.manualReceipt || Number(order?.acconto || 0) > 0 ||
    Number(order?.payment?.collectedCents || 0) > 0 ||
    (Array.isArray(order?.transactions) && order.transactions.length > 0) ||
    order?.payment?.captureClaimToken || ['capturing', 'completed'].includes(order?.payment?.captureStatus),
  );
}

function collectedPrintCents(order: any): number {
  const transactions = Array.isArray(order.transactions) ? order.transactions : [];
  // Transactions are the financial source of truth, including refund/overpayment entries.
  if (transactions.length) {
    const explicitRefunds = transactions.some((entry: any) => entry.tipo === 'rimborso');
    return Math.max(0, Math.round(transactions.reduce((sum: number, entry: any) =>
      sum + (entry.tipo === 'rimborso' ? -Math.abs(Number(entry.importo || 0)) : Number(entry.importo || 0)), 0) * 100) -
      (explicitRefunds ? 0 : Number(order.payment?.refundedCents || 0)));
  }
  return ['paid', 'paid_action_required', 'partially_refunded', 'refunded'].includes(order.payment?.status)
    ? Math.max(0, Number(order.payment?.amountCents ?? order.totals?.totalCents ?? 0) -
      Number(order.payment?.refundedCents || 0))
    : 0;
}

function assertDeferredCandidateData(order: any, nowMillis: number,
  options: { acceptingDraft?: boolean; lowResolutionConfirmed?: boolean } = {}): void {
  if (!order || order.orderType !== 'print_shop') {
    throw new PrintShopHttpError(404, 'order_not_found', 'Ordine non trovato');
  }
  if (!['draft', 'awaiting_payment', 'cancelled'].includes(order.fulfillment?.status) ||
    order.adminVisibility?.hidden === true || hasPrintFinancialActivity(order)) {
    throw new PrintShopHttpError(409, 'financial_operation_exists',
      'Stato ordine o incassi, rimborsi e capture incompatibili. Riconcilia il pagamento; non riattivare l’ordine.');
  }
  if (['purging', 'purged', 'failed', 'capture_in_progress'].includes(order.retention?.status) ||
    order.retention?.purgeClaimToken || order.retention?.gcsLifecycle ||
    (timestampMillis(order.retention?.deleteAfter) > 0 &&
      timestampMillis(order.retention.deleteAfter) <= nowMillis)) {
    throw new PrintShopHttpError(409, 'retention_incompatible',
      'File scaduti, eliminati o destinati alla cancellazione: è necessario un nuovo ordine.');
  }
  const items = order.printShop?.items;
  const total = order.totals?.totalCents;
  const legal = order.legal;
  const complete = Array.isArray(items) && items.length > 0 &&
    items.every((item: any) => Number.isSafeInteger(item.lineTotalCents) && item.lineTotalCents > 0 &&
      Array.isArray(item.assignments) && item.assignments.length > 0 &&
      item.assignments.every((assignment: any) =>
        typeof assignment.assetId === 'string' && assignment.assetId &&
        Number.isSafeInteger(assignment.copies) && assignment.copies > 0 &&
        (!isComposedSku(item.sku) || (
          assignment.composition?.version === 1 &&
          Number.isFinite(assignment.composition.x) && assignment.composition.x >= 0 && assignment.composition.x <= 1 &&
          Number.isFinite(assignment.composition.y) && assignment.composition.y >= 0 && assignment.composition.y <= 1 &&
          Number.isFinite(assignment.composition.zoom) && assignment.composition.zoom >= 1 && assignment.composition.zoom <= 4)))) &&
    Number.isSafeInteger(total) && total > 0 &&
    items.reduce((sum: number, item: any) => sum + item.lineTotalCents, Number(order.totals.shippingCents || 0)) === total &&
    typeof order.quoteFingerprint === 'string' && order.quoteFingerprint.length > 0 &&
    (options.acceptingDraft || hasBoundAdminAcceptance(order) ||
      (legal?.termsAcceptedAt && legal?.privacyAcceptedAt && legal?.personalizedProductionAcceptedAt &&
        legal.quoteFingerprint === order.quoteFingerprint && Number(legal.totalCents) === total)) &&
    (!order.printShop?.qualityWarnings?.length || (options.acceptingDraft && options.lowResolutionConfirmed) ||
      (order.printShop.lowResolutionAccepted === true &&
        order.printShop.lowResolutionAcceptedFingerprint === order.quoteFingerprint));
  if (!complete || order.currency !== PRINT_SHOP_CURRENCY) {
    throw new PrintShopHttpError(409, 'order_incomplete',
      order.fulfillment?.status === 'cancelled'
        ? 'Ordine annullato senza configurazione e conferma valide: crea un nuovo ordine.'
        : options.acceptingDraft
        ? 'Bozza incompleta: servono formati, quantità, riepilogo con prezzo valido e conferma delle eventuali foto a bassa risoluzione.'
        : 'Ordine non confermato: completa il checkout oppure accetta manualmente la bozza su richiesta del cliente prima di autorizzare il pagamento alla consegna.');
  }
  if (order.fulfillment.method === 'shipping') {
    normalizePostalAddress(order.fulfillment.shippingAddress);
    normalizeBillingDetails(order.billingDetails);
  }
}

export function printShopLegalManifestHash(
  manifest: PrintShopLegalManifest | Record<string, unknown> = PRINT_SHOP_LEGAL_MANIFEST,
): string {
  return createHash('sha256').update(stableStringify(manifest)).digest('hex');
}

function compatibilityProducts(items: readonly PrintOrderItemSnapshot[]): any[] {
  return items.map(item => {
    const isPackage = item.pricingModel === 'package';
    return {
      prodottoId: item.productId,
      prodottoNome: `${item.productName} - ${item.finish === 'glossy' ? 'Lucida' : 'Opaca'}`,
      prodottoPrezzo: centsToEuros(
        isPackage ? item.packagePriceCents || item.lineTotalCents : item.unitPriceCents || 0,
      ),
      prodottoNumeroFoto: item.assetCount,
      quantita: isPackage ? 1 : item.copyCount,
      sku: item.sku,
      printFinish: item.finish,
      printFitMode: item.fitMode,
      lineTotalCents: item.lineTotalCents,
    };
  });
}

function isComposedSku(sku: unknown): boolean {
  return String(sku || '').trim().toUpperCase() === POLAROID_SKU;
}

function printShopTransferEntryKeys(items: any[]): string[] {
  return [...new Set(items.flatMap((item: any) =>
    (item.assignments || []).map((assignment: any) =>
      `${assignment.assetId}:${isComposedSku(item.sku)
        ? JSON.stringify(assignment.composition || {})
        : 'original'}`,
    ),
  ))];
}

function findOrderAssignment(order: any, assetId: string): any | undefined {
  for (const item of order.printShop?.items || []) {
    for (const assignment of item.assignments || []) {
      if (assignment.assetId === assetId) return { ...assignment, sku: item.sku };
    }
  }
  return undefined;
}

function polaroidCropDpi(width: number, height: number, composition?: any): number {
  if (!width || !height) return 0;
  const aspect = POLAROID_FRAME.imageWidthMm / POLAROID_FRAME.imageHeightMm;
  const baseWidth = width / height > aspect ? height * aspect : width;
  const baseHeight = width / height > aspect ? height : width / aspect;
  const zoom = Number.isFinite(composition?.zoom) ? Math.min(4, Math.max(1, composition.zoom)) : 1;
  return Math.min(baseWidth / zoom / (POLAROID_FRAME.imageWidthMm / 25.4), baseHeight / zoom / (POLAROID_FRAME.imageHeightMm / 25.4));
}

function calculateQualityWarnings(
  items: readonly PrintOrderItemSnapshot[],
  assets: Map<string, any>,
  catalog: readonly PrintShopCatalogProduct[],
) {
  const warnings: Array<{
    assetId: string;
    sku: string;
    effectiveDpi: number;
    warningBelowDpi: number;
    targetDpi: number;
  }> = [];
  for (const item of items) {
    const product = catalog.find(candidate => candidate.sku === item.sku);
    if (!product) continue;
    const printLongInches = Math.max(item.widthMm, item.heightMm) / 25.4;
    const printShortInches = Math.min(item.widthMm, item.heightMm) / 25.4;
    for (const assignment of item.assignments) {
      const asset = assets.get(assignment.assetId);
      const pixelLong = Math.max(Number(asset?.widthPx || 0), Number(asset?.heightPx || 0));
      const pixelShort = Math.min(Number(asset?.widthPx || 0), Number(asset?.heightPx || 0));
      if (!pixelLong || !pixelShort || !printLongInches || !printShortInches) continue;
      const longDpi = pixelLong / printLongInches;
      const shortDpi = pixelShort / printShortInches;
      // "cover" riempie e ritaglia: conta l'asse limitante. "border" adatta
      // l'intera immagine: conta l'asse che determina la scala di adattamento.
       const effectiveDpi = isComposedSku(item.sku)
         ? Math.round(polaroidCropDpi(Number(asset?.widthPx || 0), Number(asset?.heightPx || 0), (assignment as any).composition))
         : Math.round(item.fitMode === 'cover' ? Math.min(longDpi, shortDpi) : Math.max(longDpi, shortDpi));
      const warningBelowDpi = product.printSpec.qualityWarningDpi;
      if (effectiveDpi < warningBelowDpi) {
        warnings.push({
          assetId: assignment.assetId,
          sku: item.sku,
          effectiveDpi,
          warningBelowDpi,
          targetDpi: product.printSpec.qualityTargetDpi,
        });
      }
    }
  }
  return warnings;
}

function compatibilityStatus(status: PrintShopFulfillmentStatus): string {
  if (status === 'draft' || status === 'awaiting_payment') return 'bozza';
  if (status === 'delivered') return 'completato';
  if (status === 'cancelled') return 'annullato';
  return 'in_lavorazione';
}

function assertModifiable(
  order: any,
  nowMillis = Date.now(),
  options: { allowPendingPaypal?: boolean } = {},
): void {
  const retentionStatus = order.retention?.status;
  const retentionExpired =
    timestampMillis(order.retention?.deleteAfter) > 0 &&
    timestampMillis(order.retention?.deleteAfter) <= nowMillis;
  const pendingPaypalLocked = Boolean(
    !options.allowPendingPaypal &&
    order.payment?.status === 'pending' &&
    order.payment?.paypalOrderId,
  );
  if (
    order.payment?.status === 'paid' || order.payment?.status === 'deferred' ||
    order.printShop?.adminAcceptance ||
    !MODIFIABLE_STATUSES.has(order.fulfillment?.status || 'draft') ||
    pendingPaypalLocked ||
    retentionExpired ||
    retentionStatus === 'purging' ||
    retentionStatus === 'purged' ||
    retentionStatus === 'failed' ||
    retentionStatus === 'capture_in_progress'
  ) {
    throw new PrintShopHttpError(
      409,
      'order_locked',
      'L’ordine non può più essere modificato',
    );
  }
}

function referencedAssetIds(order: any): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of (order.printShop?.items || []) as PrintOrderItemSnapshot[]) {
    for (const assignment of item.assignments || []) {
      const assetId = cleanText(assignment.assetId, 200);
      if (assetId && !seen.has(assetId)) {
        seen.add(assetId);
        result.push(assetId);
      }
    }
  }
  return result;
}

function isLabOrderActionAllowed(
  order: any,
  statuses: ReadonlySet<PrintShopFulfillmentStatus>,
): boolean {
  return (
    hasPrintProductionPayment(order) &&
    statuses.has(order?.fulfillment?.status as PrintShopFulfillmentStatus)
  );
}

function assertLabOrderAction(
  order: any,
  statuses: ReadonlySet<PrintShopFulfillmentStatus>,
): void {
  if (!hasPrintProductionPayment(order)) {
    throw new PrintShopHttpError(
      409,
      'payment_required',
      'Il pagamento anticipato non risulta acquisito',
    );
  }
  if (!statuses.has(order?.fulfillment?.status as PrintShopFulfillmentStatus)) {
    throw new PrintShopHttpError(
      409,
      'lab_action_not_allowed',
      `Operazione laboratorio non consentita nello stato ${order?.fulfillment?.status || 'sconosciuto'}`,
    );
  }
}

function assertLabDataProcessingAgreement(lab: any): void {
  if (!hasValidLabDpa(lab)) {
    throw new PrintShopHttpError(
      409,
      'lab_dpa_required',
      'Il laboratorio non può ricevere file finché l’accordo sul trattamento dei dati non risulta firmato',
    );
  }
}

function isCatalogProduct(value: any): value is PrintShopCatalogProduct {
  const pricing = value?.printSpec?.pricing;
  const tiersValid = pricing?.model === 'tiered' &&
    Array.isArray(pricing.tiers) &&
    pricing.tiers.length > 0 &&
    pricing.tiers.every((tier: any, index: number) => {
      if (
        !Number.isSafeInteger(tier?.minQuantity) || tier.minQuantity < 1 ||
        !Number.isSafeInteger(tier?.unitPriceCents) || tier.unitPriceCents < 1 ||
        (tier.maxQuantity !== undefined &&
          (!Number.isSafeInteger(tier.maxQuantity) || tier.maxQuantity < tier.minQuantity))
      ) return false;
      if (index === 0 && tier.minQuantity !== 1) return false;
      const previous = pricing.tiers[index - 1];
      if (index > 0 && (previous.maxQuantity === undefined || tier.minQuantity !== previous.maxQuantity + 1)) {
        return false;
      }
      return index === pricing.tiers.length - 1 || tier.maxQuantity !== undefined;
    });
  const normalizedSku = typeof value?.sku === 'string'
    ? value.sku.trim().toUpperCase()
    : '';
  const finishes = value?.printSpec?.finishes;
  const fitModes = value?.printSpec?.fitModes;
  const isPolaroidSku = normalizedSku === POLAROID_SKU;
  const polaroidValid = !isPolaroidSku || (
    value?.printSpec?.widthMm === POLAROID_FRAME.widthMm &&
    value?.printSpec?.heightMm === POLAROID_FRAME.heightMm &&
    Array.isArray(fitModes) && fitModes.length === 1 && fitModes[0] === 'cover' &&
    pricing?.model === 'tiered' && pricing.tiers.length === 1 &&
    pricing.tiers[0].minQuantity === 1 && pricing.tiers[0].unitPriceCents === 100 &&
    pricing.tiers[0].maxQuantity === undefined
  );
  const packageValid = pricing?.model === 'package' &&
    Number.isSafeInteger(pricing.packageSize) && pricing.packageSize > 0 &&
    Number.isSafeInteger(pricing.packagePriceCents) && pricing.packagePriceCents > 0 &&
    typeof pricing.requireDistinctAssets === 'boolean' &&
    typeof pricing.allowMultiplePackages === 'boolean';
  return Boolean(
    value &&
      typeof value.id === 'string' &&
      typeof value.sku === 'string' && value.sku.trim() &&
      typeof value.nome === 'string' && value.nome.trim() &&
      typeof value.categoria === 'string' && PRINT_SHOP_CATEGORY_IDS.has(value.categoria) &&
      value.currency === PRINT_SHOP_CURRENCY &&
      Number.isSafeInteger(value.catalogVersion) && value.catalogVersion > 0 &&
      Number.isSafeInteger(value.displayOrder) && value.displayOrder >= 0 &&
      Number.isFinite(value.prezzo) && value.prezzo >= 0 &&
      Number.isFinite(value.prezzoFinale) && value.prezzoFinale >= 0 &&
      Number.isFinite(value.sconto) && value.sconto >= 0 &&
      Number.isFinite(value.printSpec?.widthMm) && value.printSpec.widthMm > 0 &&
      Number.isFinite(value.printSpec?.heightMm) && value.printSpec.heightMm > 0 &&
      Number.isFinite(value.printSpec?.qualityWarningDpi) && value.printSpec.qualityWarningDpi > 0 &&
      Number.isFinite(value.printSpec?.qualityTargetDpi) &&
      value.printSpec.qualityTargetDpi >= value.printSpec.qualityWarningDpi &&
      Array.isArray(finishes) && finishes.length === 2 &&
      new Set(finishes).size === 2 &&
      finishes.includes('glossy') && finishes.includes('matte') &&
       Array.isArray(fitModes) && (isPolaroidSku ? fitModes.length === 1 : fitModes.length === 2) &&
       new Set(fitModes).size === (isPolaroidSku ? 1 : 2) &&
       (isPolaroidSku ? fitModes.includes('cover') : fitModes.includes('border') && fitModes.includes('cover')) &&
       (tiersValid || packageValid) &&
       polaroidValid,
  );
}

function sanitizeAdminPrintOrder(order: any): any {
  const {
    paypalFeeCents: _paypalFeeCents,
    paypalFeeStatus: _paypalFeeStatus,
    netAmountCents: _netAmountCents,
    ...payment
  } = order.payment || {};
  const {
    supplierCosts: _supplierCosts,
    totalSupplierCostCents: _totalSupplierCostCents,
    estimatedMarginCents: _estimatedMarginCents,
    paypalFeeCents: _printShopPaypalFeeCents,
    ...printShop
  } = order.printShop || {};
  return {
    ...order,
    payment,
    printShop,
  };
}

function publicOwnerOrder(order: any, assets?: any[]): any {
  return {
    ...(order.printRecovery ? {
      recoveryReminders: { stopped: Boolean(order.printRecovery.stoppedAt) },
    } : {}),
    id: order.id,
    orderNumber: order.orderNumber,
    catalogVersion: order.catalogVersion,
    currency: order.currency,
    customer: order.customer
      ? {
          name: order.customer.name,
          email: order.customer.email,
          ...(order.customer.phone ? { phone: order.customer.phone } : {}),
        }
      : undefined,
    totals: order.totals,
    quoteFingerprint: order.quoteFingerprint,
    payment: {
      method: order.payment?.method || 'paypal',
      status: order.payment?.status || 'pending',
      collectedCents: collectedPrintCents(order),
      dueCents: Math.max(0, Number(order.totals?.totalCents || 0) - collectedPrintCents(order)),
      ...(order.payment?.deferredAuthorization ? {
        deferredAuthorization: {
          amountCents: order.payment.deferredAuthorization.amountCents,
          authorizedAt: order.payment.deferredAuthorization.authorizedAt,
        },
      } : {}),
      ...(order.payment?.amountCents !== undefined
        ? { amountCents: order.payment.amountCents }
        : {}),
      ...(order.payment?.currency ? { currency: order.payment.currency } : {}),
      ...(order.payment?.paidAt ? { paidAt: order.payment.paidAt } : {}),
      ...(order.payment?.refundedAt ? { refundedAt: order.payment.refundedAt } : {}),
      ...(order.payment?.refundedCents !== undefined
        ? { refundedCents: order.payment.refundedCents }
        : {}),
    },
    fulfillment: {
      method: order.fulfillment?.method === 'shipping' ? 'shipping' : 'studio_pickup',
      status: order.fulfillment?.status || 'draft',
      ...(order.fulfillment?.shippingAddress
        ? { shippingAddress: order.fulfillment.shippingAddress }
        : {}),
      ...(order.fulfillment?.readyAt ? { readyAt: order.fulfillment.readyAt } : {}),
      ...(order.fulfillment?.deliveredAt
        ? { deliveredAt: order.fulfillment.deliveredAt }
        : {}),
      ...(order.fulfillment?.deliveryRecord?.source === 'outside_platform'
        ? { deliveredOutsideShop: true }
        : {}),
      ...(order.fulfillment?.cancelledAt
        ? { cancelledAt: order.fulfillment.cancelledAt }
        : {}),
    },
    ...(order.billingDetails ? { billingDetails: order.billingDetails } : {}),
    printShop: {
      items: Array.isArray(order.printShop?.items) ? order.printShop.items : [],
      acceptedByStudio: !!order.printShop?.adminAcceptance,
      requestedItems: Array.isArray(order.printShop?.requestedItems)
        ? order.printShop.requestedItems
        : [],
      assetCount: Number(order.printShop?.assetCount || 0),
      copyCount: Number(order.printShop?.copyCount || 0),
      assetRetentionDays: Number(order.printShop?.assetRetentionDays || 0),
      lowResolutionAccepted: order.printShop?.lowResolutionAccepted === true,
      qualityWarnings: Array.isArray(order.printShop?.qualityWarnings)
        ? order.printShop.qualityWarnings
        : [],
      ...(order.printShop?.coupon ? {
        coupon: {
          code: order.printShop.coupon.code,
          discountType: order.printShop.coupon.discountType,
          value: order.printShop.coupon.value,
          discountCents: order.printShop.coupon.discountCents,
          minPrintQuantity: couponMinPrintQuantity(order.printShop.coupon),
          scope: couponScope(order.printShop.coupon),
          eligibleSkus: couponEligibleSkus(order.printShop.coupon),
        },
      } : {}),
      ...(order.printShop?.customerNotes
        ? { customerNotes: order.printShop.customerNotes }
        : {}),
    },
    ...(assets ? { assets: assets.map(publicAsset) } : {}),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    ...(order.submittedAt ? { submittedAt: order.submittedAt } : {}),
  };
}

function publicAsset(asset: any): any {
  return {
    id: asset.id,
    status: asset.status,
    originalName: asset.originalName,
    contentType: asset.contentType || asset.declaredContentType,
    sizeBytes: asset.sizeBytes || asset.declaredSizeBytes,
    ...(asset.widthPx ? { widthPx: asset.widthPx } : {}),
    ...(asset.heightPx ? { heightPx: asset.heightPx } : {}),
    ...(asset.qualityWarning ? { qualityWarning: asset.qualityWarning } : {}),
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
    ...(asset.finalizedAt ? { finalizedAt: asset.finalizedAt } : {}),
  };
}

function normalizeCatalogSku(value: string): string {
  const normalized = (cleanText(value, 80) || '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]{1,79}$/.test(normalized)) {
    throw new PrintShopHttpError(400, 'invalid_sku', 'SKU non valido');
  }
  return normalized;
}

function positiveEnvInt(name: string, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(process.env[name]);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : fallback;
}

function isOrderEligibleForRetentionPurge(order: any, nowMillis: number): boolean {
  const deleteAfter = timestampMillis(order?.retention?.deleteAfter);
  if (deleteAfter <= 0 || deleteAfter > nowMillis || order?.retention?.status === 'purged') {
    return false;
  }

  // Un claim recente appartiene a un'altra istanza. Dopo 30 minuti è invece
  // recuperabile: delete(ignoreNotFound) e purgeClaimToken rendono il retry
  // idempotente anche se l'istanza precedente dovesse riprendere.
  const recentPurge =
    order?.retention?.status === 'purging' &&
    timestampMillis(order?.retention?.purgeClaimedAt) > nowMillis - 30 * 60 * 1000;
  const recentCapture =
    order?.retention?.status === 'capture_in_progress' &&
    timestampMillis(order?.payment?.captureClaimedAt) > nowMillis - 30 * 60 * 1000;
  if (recentPurge || recentCapture) return false;

  // Il pagamento non deve mai far scadere file ancora in produzione. Per un
  // ordine pagato il fallback applicativo interviene soltanto dopo la consegna
  // e la deleteAfter impostata in quel passaggio; così copre anche customTime
  // GCS partial/fallito senza riaprire la race con capture/produzione.
  if (hasPrintProductionPayment(order) && order?.fulfillment?.status !== 'cancelled') {
    return (
      order?.fulfillment?.status === 'delivered' &&
      timestampMillis(order?.fulfillment?.deliveredAt) > 0
    );
  }
  return true;
}

async function computePerceptualFingerprint(
  buffer: Buffer,
  maxPixels = 80_000_000,
): Promise<{ hash: string; color: { r: number; g: number; b: number } }> {
  const { data } = await sharp(buffer, { limitInputPixels: maxPixels })
    .rotate()
    .resize(9, 8, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let hash = '';
  let nibble = 0;
  let nibbleBits = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 9; x++) {
      const offset = (y * 9 + x) * 3;
      red += data[offset];
      green += data[offset + 1];
      blue += data[offset + 2];
      if (x < 8) {
        const next = offset + 3;
        const luminance = data[offset] * 299 + data[offset + 1] * 587 + data[offset + 2] * 114;
        const nextLuminance = data[next] * 299 + data[next + 1] * 587 + data[next + 2] * 114;
        nibble = (nibble << 1) | (luminance > nextLuminance ? 1 : 0);
        nibbleBits++;
        if (nibbleBits === 4) {
          hash += nibble.toString(16);
          nibble = 0;
          nibbleBits = 0;
        }
      }
    }
  }
  const pixels = 9 * 8;
  return {
    hash: hash.padStart(16, '0'),
    color: {
      r: Math.round(red / pixels),
      g: Math.round(green / pixels),
      b: Math.round(blue / pixels),
    },
  };
}

function tryAcquireFinalizeSlot(limit: number): (() => void) | null {
  if (processFinalizeSlotsInUse >= limit) return null;
  processFinalizeSlotsInUse++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    processFinalizeSlotsInUse = Math.max(0, processFinalizeSlotsInUse - 1);
  };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(Math.max(1, concurrency), Math.max(1, items.length)) },
    async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await worker(items[index]!, index);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

function perceptualHammingDistance(left: string, right: string): number {
  let distance = 0;
  const bitCounts = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const xor = Number.parseInt(left[index], 16) ^ Number.parseInt(right[index], 16);
    distance += bitCounts[xor] || 0;
  }
  return distance;
}

function colorDistance(
  left: { r: number; g: number; b: number },
  right: { r: number; g: number; b: number },
): number {
  return Math.sqrt(
    (left.r - right.r) ** 2 +
      (left.g - right.g) ** 2 +
      (left.b - right.b) ** 2,
  );
}

function csvCell(value: string): string {
  const neutralized = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function sanitizeFileName(value: string): string {
  return (
    value
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180) || 'file.jpg'
  );
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function createLabEmail(input: {
  labName: string;
  studio: { name: string; email: string; phone: string };
  orderNumber: string;
  assetCount: number;
  link: string;
  expiresAt: Date;
}): string {
  const expiry = new Intl.DateTimeFormat('it-IT', {
    dateStyle: 'long',
    timeZone: 'Europe/Rome',
  }).format(input.expiresAt);
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#333">
    <div style="max-width:600px;margin:auto;padding:24px">
      <h1 style="color:#8b5a3c">File pronti per la stampa</h1>
      <p>Ciao <strong>${escapeHtml(input.labName)}</strong>,</p>
      <p>${escapeHtml(input.studio.name)} ti ha inviato l’ordine
      <strong>${escapeHtml(input.orderNumber)}</strong>.</p>
      <p>Originali JPG: <strong>${input.assetCount}</strong>. Nella cartella trovi anche la distinta HTML con formato, carta, adattamento e copie: si apre con qualsiasi browser.</p>
      <p style="margin:28px 0"><a href="${escapeHtml(input.link)}" style="background:#8b5a3c;color:#fff;padding:14px 24px;text-decoration:none;border-radius:6px">Scarica file e distinta</a></p>
      <p>Il collegamento sarà disponibile fino al <strong>${escapeHtml(expiry)}</strong>.</p>
      <p>${escapeHtml(input.studio.name)}<br>${escapeHtml(input.studio.email)} · ${escapeHtml(input.studio.phone)}</p>
    </div></body></html>`;
}

function createCustomerOrderEmail(
  kind: CustomerNotificationKind,
  order: any,
  studio: { name: string; email: string; phone: string; address?: string },
  ordersUrl?: string,
): string {
  const customerName = escapeHtml(order.customer?.name || order.nomeCliente || 'Cliente');
  const isShipping = order.fulfillment?.method === 'shipping';
  const shippingAddress = order.fulfillment?.shippingAddress;
  const deliveryLabel = isShipping ? 'Spedizione' : 'Ritiro';
  const deliveryValue = isShipping ? 'A domicilio' : 'In studio';
  const shippingAddressText = shippingAddress
    ? `${escapeHtml(shippingAddress.street)} ${escapeHtml(shippingAddress.houseNumber)}, ${escapeHtml(shippingAddress.postalCode)} ${escapeHtml(shippingAddress.city)} (${escapeHtml(shippingAddress.province)})`
    : '';
  const rows = (order.printShop?.items || [])
    .map(
      (item: any) => `<tr>
        <td style="padding:16px 12px;border-bottom:1px solid #e5e9e3;color:#425563"><strong>${escapeHtml(item.productName)}</strong><br><span style="font-size:12px;color:#7d8e97">${item.widthMm}×${item.heightMm} mm · ${item.finish === 'glossy' ? 'carta lucida' : 'carta opaca'} · ${item.fitMode === 'border' ? 'foto intera con bordo bianco' : 'riempi tutto il foglio'}</span></td>
        <td style="padding:16px 8px;border-bottom:1px solid #e5e9e3;text-align:center;color:#425563;font-weight:700">${Number(item.copyCount || 0)}</td>
        <td style="padding:16px 12px;border-bottom:1px solid #e5e9e3;text-align:right;color:#425563;font-weight:700">€ ${centsToEuros(Number(item.lineTotalCents || 0)).toFixed(2).replace('.', ',')}</td>
      </tr>`,
    )
    .join('');
  const copy = customerNotificationCopy(kind, order);
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
  <body style="margin:0;padding:0;background:#f4f2ed;font-family:Arial,sans-serif;color:#425563">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f2ed"><tr><td align="center" style="padding:28px 12px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;background:#ffffff;border-radius:22px;overflow:hidden;box-shadow:0 8px 30px rgba(66,85,99,.10)">
        <tr><td style="padding:24px 32px;background:#ffffff;border-bottom:1px solid #e5e9e3;text-align:center">
          <div style="font-family:Georgia,serif;font-size:13px;letter-spacing:.22em;color:#708594">IMAGE STUDIO</div>
        </td></tr>
        <tr><td style="padding:38px 32px;background:#708594;text-align:center;color:#ffffff">
          <div style="display:inline-block;padding:7px 13px;border-radius:20px;background:#c89b89;font-size:12px;font-weight:700;letter-spacing:.06em">${escapeHtml(copy.label.toUpperCase())}</div>
          <h1 style="margin:18px 0 8px;font-family:Georgia,serif;font-size:34px;font-weight:400;line-height:1.15">${escapeHtml(copy.label)}</h1>
          <p style="margin:0;color:#eef1ec;font-size:15px">Ordine ${escapeHtml(order.orderNumber)}</p>
        </td></tr>
        <tr><td style="padding:32px">
          <p style="margin:0 0 14px;font-size:17px">Ciao <strong>${customerName}</strong>,</p>
          <p style="margin:0 0 24px;line-height:1.65;color:#657985">${escapeHtml(copy.message)}</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:24px;border:1px solid #dfe5dd;border-radius:14px;background:#f8f9f6"><tr>
            <td style="padding:15px;text-align:center;border-right:1px solid #dfe5dd"><span style="display:block;font-size:11px;color:#7d8e97;text-transform:uppercase">Ordine</span><strong style="font-size:13px">${escapeHtml(order.orderNumber)}</strong></td>
            <td style="padding:15px;text-align:center"><span style="display:block;font-size:11px;color:#7d8e97;text-transform:uppercase">${deliveryLabel}</span><strong style="font-size:13px">${deliveryValue}</strong></td>
          </tr></table>
          ${!isShipping && studio.address ? `<div style="margin:-12px 0 24px;padding:14px 16px;background:#f8f9f6;border:1px solid #dfe5dd;border-radius:12px;font-size:13px"><strong>Ritiro in studio</strong><br>${escapeHtml(studio.address)}</div>` : ''}
          ${isShipping && shippingAddressText ? `<div style="margin:-12px 0 24px;padding:14px 16px;background:#f8f9f6;border:1px solid #dfe5dd;border-radius:12px;font-size:13px;line-height:1.5"><strong>Indirizzo di consegna</strong><br>${shippingAddressText}</div>` : ''}
          <h2 style="margin:0 0 10px;font-family:Georgia,serif;font-size:21px;font-weight:400;color:#425563">Riepilogo delle stampe</h2>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse"><tbody>${rows}${Number(order.totals?.shippingCents || 0) > 0 ? `<tr><td colspan="2" style="padding:14px 12px;border-bottom:1px solid #e5e9e3;color:#657985">Spedizione</td><td style="padding:14px 12px;border-bottom:1px solid #e5e9e3;text-align:right;font-weight:700">€ ${centsToEuros(Number(order.totals.shippingCents)).toFixed(2).replace('.', ',')}</td></tr>` : ''}</tbody>
            <tfoot><tr><td colspan="2" style="padding:18px 12px;background:#f3f0eb;font-weight:700;border-radius:0 0 0 12px">${order.payment?.status === 'paid' ? 'Totale pagato' : 'Totale ordine'}</td><td style="padding:18px 12px;background:#f3f0eb;text-align:right;font-size:20px;font-weight:700;color:#b77f68;border-radius:0 0 12px 0">€ ${centsToEuros(Number(order.totals?.totalCents || 0)).toFixed(2).replace('.', ',')}</td></tr></tfoot>
          </table>
          ${order.payment?.status === 'deferred' ? `<p>Pagamento alla consegna — da incassare: € ${centsToEuros(Number(order.totals?.totalCents || 0)).toFixed(2).replace('.', ',')}. Nessun pagamento ricevuto.</p>` : ''}
          ${order.payment?.status === 'pending' ? '<p>Il pagamento non risulta ancora acquisito.</p>' : ''}
          <div style="margin-top:26px;padding:18px;border-left:4px solid #aab8a4;background:#f5f7f3;border-radius:8px;color:#657985;font-size:14px;line-height:1.55">${kind === 'ready_for_pickup' && !isShipping ? 'Porta con te il numero d’ordine indicato in questa email.' : 'Ti aggiorneremo ai successivi passaggi del tuo ordine.'}${ordersUrl ? `<br><a href="${escapeHtml(ordersUrl)}" style="color:#425563;font-weight:700">Consulta lo stato in I miei ordini</a>` : ''}</div>
        </td></tr>
        <tr><td style="padding:24px 32px;background:#425563;color:#eef1ec;text-align:center;font-size:12px;line-height:1.65">
          <strong style="font-family:Georgia,serif;font-size:16px">${escapeHtml(studio.name)}</strong><br>${escapeHtml(studio.email)} · ${escapeHtml(studio.phone)}
        </td></tr>
      </table>
    </td></tr></table>
  </body></html>`;
}
