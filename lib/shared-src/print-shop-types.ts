/**
 * Contratti condivisi del dominio "stampe online".
 *
 * I prezzi commerciali sono sempre espressi in centesimi. I tipi non importano
 * Timestamp da Firebase, così possono essere usati sia nel browser sia dal
 * backend Admin SDK.
 */

export const PRINT_SHOP_CURRENCY = 'EUR' as const;
export const PRINT_SHOP_CATALOG_VERSION = 4;
export const PRINT_SHOP_ASSET_RETENTION_DAYS = 90;
export const PRINT_SHOP_MAX_JPEG_BYTES = 50 * 1024 * 1024;

export type PrintShopCurrency = typeof PRINT_SHOP_CURRENCY;
export type PrintFinish = 'glossy' | 'matte';
export type PrintFitMode = 'border' | 'cover';
export type PrintSalesChannel = 'admin' | 'booking' | 'print_shop';
export type PrintShopDeliveryMethod = 'studio_pickup' | 'shipping';

export interface PrintShopShippingConfig {
  enabled: boolean;
  priceCents: number;
  estimatedMinDays: number;
  estimatedMaxDays: number;
}

export interface PrintShopPostalAddress {
  street: string;
  houseNumber: string;
  postalCode: string;
  city: string;
  province: string;
  country: 'IT';
}

export interface PrintShopBillingDetails {
  fiscalCode: string;
  residenceAddress: PrintShopPostalAddress;
}

export interface PrintPriceTier {
  minQuantity: number;
  maxQuantity?: number;
  unitPriceCents: number;
}

export interface PrintTieredPricing {
  model: 'tiered';
  tiers: readonly PrintPriceTier[];
}

export interface PrintPackagePricing {
  model: 'package';
  packageSize: number;
  packagePriceCents: number;
  /** Se true ogni fotografia del pacchetto deve riferirsi a un asset diverso. */
  requireDistinctAssets: boolean;
  /** La prima versione dello shop vende un solo pacchetto Polaroid per riga. */
  allowMultiplePackages: boolean;
}

export type PrintPricing = PrintTieredPricing | PrintPackagePricing;

export interface PrintProductSpec {
  widthMm: number;
  heightMm: number;
  finishes: readonly PrintFinish[];
  fitModes: readonly PrintFitMode[];
  pricing: PrintPricing;
  qualityWarningDpi: number;
  qualityTargetDpi: number;
}

/** Campi che estendono un prodotto gestionale rendendolo vendibile nello shop. */
export interface PrintShopProductFields {
  sku: string;
  salesChannels: readonly PrintSalesChannel[];
  currency: PrintShopCurrency;
  catalogVersion: number;
  printSpec: PrintProductSpec;
}

/**
 * Prodotto completo usato dalla fixture e dal seed Firestore. I campi italiani
 * conservano la compatibilità con l'attuale collection `products`.
 */
export interface PrintShopCatalogProduct extends PrintShopProductFields {
  id: string;
  nome: string;
  descrizione: string;
  prezzo: number;
  sconto: number;
  prezzoFinale: number;
  numeroFoto: number;
  categoria: string;
  attivo: boolean;
  immagini: readonly string[];
  displayOrder: number;
}

export interface PrintShopCategorySeed {
  id: string;
  nome: string;
  value: string;
  attivo: boolean;
  displayOrder: number;
}

export interface PrintAssetAssignmentInput {
  assetId: string;
  /** Numero di copie della stessa fotografia. */
  copies: number;
  /** Centro dell'immagine originale (0..1), zoom rispetto al cover minimo. */
  composition?: PrintPolaroidComposition;
}

export interface PrintPolaroidComposition {
  version: 1;
  x: number;
  y: number;
  zoom: number;
}

export interface PrintOrderItemInput {
  sku: string;
  finish: PrintFinish;
  fitMode: PrintFitMode;
  assignments: readonly PrintAssetAssignmentInput[];
}

export interface PrintShopQuoteInput {
  items: readonly PrintOrderItemInput[];
  fulfillment?: { method: PrintShopDeliveryMethod };
  couponCode?: string;
}

export type PrintShopCouponDiscountType = 'percentage' | 'fixed' | 'fixed_total';

/** Snapshot of the coupon applied to a server-calculated quote. */
export interface PrintShopAppliedCoupon {
  code: string;
  discountType: PrintShopCouponDiscountType;
  value: number;
  discountCents: number;
  /** Minimum copies required, or exact package quantity for fixed_total coupons. */
  minPrintQuantity?: number;
  /** Missing scope on legacy coupons is interpreted as all formats. */
  scope?: 'all' | 'selected';
  eligibleSkus?: readonly string[];
}

/** Admin-facing coupon contract. Dates are ISO strings at the API boundary. */
export interface PrintShopCoupon {
  id: string;
  code: string;
  discountType: PrintShopCouponDiscountType;
  /** Percentage points, fixed discount in cents, or fixed package total in cents. */
  value: number;
  startsAt: string;
  endsAt: string;
  maxUses: number | null;
  usedCount: number;
  reservedCount: number;
  remainingUses: number | null;
  active: boolean;
  /** Coupon visibility on the public print promotions area; missing on legacy docs means hidden. */
  showOnPromotionsPage: boolean;
  scope: 'all' | 'selected';
  eligibleSkus: readonly string[];
  /** Minimum copies required, or exact package quantity for fixed_total coupons. */
  minPrintQuantity?: number;
  /** Grafica promozionale salvata; storagePath è visibile soltanto nell'area admin. */
  graphic?: PrintShopCouponGraphic;
  createdAt?: string;
  updatedAt?: string;
}

export type PrintShopGraphicTemplateId = 'contact-sheet' | 'darkroom' | 'gallery-label' | 'field-notes';
export type PrintShopGraphicPlacementId =
  | 'instagram-organic-34'
  | 'instagram-organic-square'
  | 'meta-feed-45'
  | 'meta-feed-square'
  | 'stories-reels'
  | 'whatsapp-status'
  | 'whatsapp-channel-square'
  | 'whatsapp-channel-45';

export interface PrintShopCouponGraphic {
  templateId: PrintShopGraphicTemplateId;
  placementId: PrintShopGraphicPlacementId;
  width: number;
  height: number;
  contentType: 'image/jpeg';
  imageUrl: string;
  storagePath: string;
  updatedAt?: string;
}

export type PrintShopCouponInput = Pick<
  PrintShopCoupon,
  'code' | 'discountType' | 'value' | 'startsAt' | 'endsAt' | 'maxUses' | 'active' | 'showOnPromotionsPage' | 'scope' | 'eligibleSkus' | 'minPrintQuantity'
>;

/** Margine riservato alle risposte amministrative; non va aggiunto ai DTO pubblici. */
export type PrintShopMarginStatus = 'actual' | 'estimated' | 'incomplete';

export interface PrintShopOrderFinancialItem {
  sku: string;
  productName: string;
  copyCount: number;
  unitCostCents: number | null;
  lineCostCents: number | null;
}

export interface PrintShopOrderFinancialRecord {
  orderId: string;
  orderNumber: string;
  customerName: string;
  date: string | null;
  paymentMethod: string;
  paymentStatus: string;
  fulfillmentMethod: PrintShopDeliveryMethod;
  revenueCents: number;
  copyCount: number;
  items: readonly PrintShopOrderFinancialItem[];
  estimatedPrintCostCents: number | null;
  /** Current settings are used only for missing historical costs, without persisting a backfill. */
  unitCostBasis?: 'order_snapshot' | 'current_settings';
  supplierCostCents: number | null;
  supplierCostComplete: boolean;
  productionCostCents: number | null;
  productionCostBasis: 'actual' | 'estimated' | null;
  paypalFeeCents: number | null;
  marginCents: number | null;
  marginStatus: PrintShopMarginStatus;
  missingReasons: readonly string[];
}

/** Public, safe-to-display fields for an explicitly promoted print coupon. */
export interface PrintShopPublicPromotion {
  code: string;
  discountType: PrintShopCouponDiscountType;
  /** Percentage points, fixed discount in cents, or fixed package total in cents. */
  value: number;
  startsAt: string;
  endsAt: string;
  scope: 'all' | 'selected';
  eligibleFormats: readonly { sku: string; name: string }[];
  minPrintQuantity: number;
  /** URL e dimensioni della creatività pubblicata, mai il percorso interno di Storage. */
  graphic?: Pick<PrintShopCouponGraphic, 'imageUrl' | 'width' | 'height' | 'contentType'>;
}

export interface AppliedPrintTier {
  minQuantity: number;
  maxQuantity?: number;
  unitPriceCents: number;
}

/** Snapshot immutabile di una riga, da incorporare nell'ordine. */
export interface PrintOrderItemSnapshot {
  productId: string;
  sku: string;
  productName: string;
  category: string;
  catalogVersion: number;
  currency: PrintShopCurrency;
  widthMm: number;
  heightMm: number;
  finish: PrintFinish;
  fitMode: PrintFitMode;
  pricingModel: PrintPricing['model'];
  assetCount: number;
  copyCount: number;
  /** Quantità complessiva dello SKU usata per scegliere lo scaglione. */
  pricingQuantity: number;
  unitPriceCents?: number;
  appliedTier?: AppliedPrintTier;
  packageSize?: number;
  packageCount?: number;
  packagePriceCents?: number;
  lineTotalCents: number;
  assignments: readonly PrintAssetAssignmentInput[];
}

export interface PrintShopQuote {
  currency: PrintShopCurrency;
  catalogVersion: number;
  items: readonly PrintOrderItemSnapshot[];
  totals: {
    subtotalCents: number;
    discountCents: number;
    shippingCents?: number;
    totalCents: number;
  };
  coupon?: PrintShopAppliedCoupon;
  /** Numero di file unici, anche se uno stesso asset appare in più righe. */
  assetCount: number;
  copyCount: number;
  fulfillment?: { method: PrintShopDeliveryMethod };
  /** Valutazione server-side della risoluzione rispetto al formato scelto. */
  qualityWarnings?: readonly PrintQualityWarning[];
  /** Hash server-side da inviare insieme ai consensi al momento del checkout. */
  quoteFingerprint?: string;
}

export interface PrintQualityWarning {
  assetId: string;
  sku: string;
  effectiveDpi: number;
  warningBelowDpi: number;
  targetDpi: number;
}

export type PrintShopFulfillmentStatus =
  | 'draft'
  | 'awaiting_payment'
  | 'submitted'
  | 'files_check'
  | 'ready_to_print'
  | 'sent_to_laboratory'
  | 'printing'
  | 'ready_for_pickup'
  | 'delivered'
  | 'cancelled';

/** Collegamento opzionale al laboratorio/fornitore incaricato della stampa. */
export interface PrintLaboratoryFulfillment<TTimestamp = unknown> {
  laboratoryId: string;
  laboratoryName?: string;
  supplierOrderReference?: string;
  transferMethod?: 'manual_download' | 'email' | 'api' | 'other';
  assignedAt?: TTimestamp;
  sentAt?: TTimestamp;
  acceptedAt?: TTimestamp;
  completedAt?: TTimestamp;
  notes?: string;
}

export interface PrintShopFulfillment<TTimestamp = unknown> {
  method: PrintShopDeliveryMethod;
  status: PrintShopFulfillmentStatus;
  shippingAddress?: PrintShopPostalAddress;
  laboratory?: PrintLaboratoryFulfillment<TTimestamp>;
  promisedAt?: TTimestamp;
  readyAt?: TTimestamp;
  deliveredAt?: TTimestamp;
}

export type PrintShopPaymentStatus =
  | 'pending'
  | 'deferred'
  | 'paid'
  | 'failed'
  | 'expired'
  | 'paid_action_required'
  | 'partially_refunded'
  | 'refunded';

export interface PrintShopPayment<TTimestamp = unknown> {
  /** Il checkout pubblico resta PayPal; il differimento è solo autorizzabile dallo studio. */
  method: 'paypal' | 'pay_on_delivery' | PrintShopManualPaymentMethod;
  status: PrintShopPaymentStatus;
  collectedCents?: number;
  dueCents?: number;
  deferredAuthorization?: {
    authorizedAt: TTimestamp;
    by?: string;
    note?: string;
    amountCents: number;
    quoteFingerprint?: string;
  };
  manualReceipt?: {
    method: PrintShopManualPaymentMethod;
    receivedAt: TTimestamp;
    recordedAt: TTimestamp;
    by: string;
    note: string;
    amountCents: number;
  };
  paypalOrderId?: string;
  paypalCaptureId?: string;
  paidAt?: TTimestamp;
}

export type PrintShopManualPaymentMethod = 'cash' | 'card' | 'bank_transfer' | 'other';

/** Never treats an unapproved pending payment as production-ready. */
export function hasPrintProductionPayment(order: {
  payment?: Partial<PrintShopPayment>;
  totals?: { totalCents?: number };
  quoteFingerprint?: string;
}): boolean {
  if (order.payment?.status === 'paid') return true;
  const authorization = order.payment?.deferredAuthorization;
  return Boolean(
    order.payment?.status === 'deferred' &&
    order.payment.method === 'pay_on_delivery' &&
    authorization?.authorizedAt &&
    authorization.by &&
    authorization.note &&
    Number.isSafeInteger(authorization.amountCents) &&
    authorization.amountCents > 0 &&
    authorization.amountCents === order.totals?.totalCents &&
    authorization.quoteFingerprint === order.quoteFingerprint &&
    authorization.quoteFingerprint,
  );
}

export interface PrintShopOrderFields<TTimestamp = unknown> {
  orderType: 'print_shop';
  orderNumber: string;
  ownerUid: string;
  clienteId: string;
  catalogVersion: number;
  currency: PrintShopCurrency;
  totals: PrintShopQuote['totals'];
  fulfillment: PrintShopFulfillment<TTimestamp>;
  billingDetails?: PrintShopBillingDetails;
  payment: PrintShopPayment<TTimestamp>;
  printShop: {
    items: readonly PrintOrderItemSnapshot[];
    assetCount: number;
    copyCount: number;
    assetRetentionDays: number;
    lowResolutionAccepted: boolean;
    customerNotes?: string;
    qualityWarnings?: readonly PrintQualityWarning[];
  };
}

export interface PrintJpegUploadCandidate {
  fileName: string;
  contentType: string;
  sizeBytes: number;
  /** Se disponibili, i primi byte permettono anche il controllo della firma JPEG. */
  firstBytes?: ArrayLike<number>;
}

export type PrintShopValidationCode =
  | 'EMPTY_ORDER'
  | 'INVALID_ITEM'
  | 'UNKNOWN_SKU'
  | 'INACTIVE_PRODUCT'
  | 'INVALID_FINISH'
  | 'INVALID_FIT_MODE'
  | 'EMPTY_ASSIGNMENTS'
  | 'INVALID_ASSET_ID'
  | 'DUPLICATE_ASSET'
  | 'INVALID_COPIES'
  | 'INVALID_POLAROID_COMPOSITION'
  | 'INVALID_PACKAGE_SIZE'
  | 'PACKAGE_REQUIRES_DISTINCT_ASSETS'
  | 'PACKAGE_REQUIRES_SINGLE_COPIES'
  | 'MULTIPLE_PACKAGES_NOT_ALLOWED'
  | 'UNSUPPORTED_QUANTITY'
  | 'INVALID_FILE_NAME'
  | 'INVALID_CONTENT_TYPE'
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'INVALID_JPEG_SIGNATURE';

export interface PrintShopValidationIssue {
  code: PrintShopValidationCode;
  message: string;
  path?: string;
}

export interface PrintShopValidationResult {
  valid: boolean;
  issues: readonly PrintShopValidationIssue[];
}

export class PrintShopValidationError extends Error {
  readonly issues: readonly PrintShopValidationIssue[];

  constructor(issues: readonly PrintShopValidationIssue[]) {
    super(issues.map(issue => issue.message).join('; '));
    this.name = 'PrintShopValidationError';
    this.issues = issues;
  }
}
