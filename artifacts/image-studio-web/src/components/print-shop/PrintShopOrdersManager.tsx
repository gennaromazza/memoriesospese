import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  Image as ImageIcon,
  Loader2,
  PackageCheck,
  Printer,
  RefreshCw,
  Search,
  Send,
  Trash2,
  WalletCards,
} from 'lucide-react';
import { apiRequest } from '@/lib/queryClient';
import { convertFirestoreTimestamp } from '@/lib/firebase';
import { POLAROID_FRAME, POLAROID_SKU } from '@shared/print-shop-catalog';
import type { PrintPolaroidComposition, PrintShopOrderFinancialRecord } from '@shared/print-shop-types';
import { polaroidCropStyle } from '@/features/print-shop/polaroid-crop';
import { printOrderPhone, printOrderWhatsAppLink } from '@shared/print-order-contact';
import { getAllLabs } from '@/lib/labs';
import { eligiblePrintShopLabs, isLabDpaSigned } from '@/features/print-shop/lab-dpa';
import { labTransferDisplay } from '@/features/print-shop/lab-transfer-display';
import { DeferredPaymentPanel, paymentNextStep, type DeferredPanelOrder, type DeferredPaymentPanelHandle } from './DeferredPaymentPanel';
import { printPaymentAmounts, printPaymentStatusLabel, printPaymentStatusTone } from '@/features/print-shop/order-display';
import { useToast } from '@/hooks/use-toast';
import { LAB_SHIPMENT_STATUS_LABELS, type Lab, type LabShipment } from '@shared/lab-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import CustomerOrderNotifications from './CustomerOrderNotifications';

type FulfillmentStatus =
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

interface PrintOrderItemSummary {
  productName?: string;
  prodottoNome?: string;
  formatLabel?: string;
  finish?: 'glossy' | 'matte';
  fitMode?: 'border' | 'cover';
  quantity?: number;
  quantita?: number;
  copyCount?: number;
  totalCents?: number;
  sku?: string;
  assignments?: Array<{
    assetId: string;
    copies: number;
    composition?: PrintPolaroidComposition;
  }>;
}

interface PrintOrderSummary {
  id: string;
  quoteFingerprint?: string;
  manualAcceptanceEligibility?: { canAccept?: boolean; reason?: string; snapshotHash?: string; requiresLowResolutionConfirmation?: boolean };
  orderNumber?: string;
  nomeCliente?: string;
  emailCliente?: string;
  telefonoCliente?: string;
  whatsappCliente?: string;
  customer?: { name?: string; displayName?: string; email?: string; phone?: string };
  totals?: { totalCents?: number; shippingCents?: number };
  totale?: number;
  payment?: {
    status?: string;
    method?: string;
    paidAt?: unknown;
    paypalCaptureId?: string;
    collectedCents?: number;
    dueCents?: number;
    deferredAuthorization?: { authorizedAt?: unknown; by?: string; note?: string; amountCents?: number };
    manualReceipt?: { method?: string; receivedAt?: unknown; recordedAt?: unknown; by?: string; note?: string; amountCents?: number };
  };
  deferredPaymentEligibility?: { canAuthorize?: boolean; canRestore?: boolean; reason?: string };
  printAdminMail?: { status?: string; attempts?: number; lastError?: string };
  notifications?: Record<string, {
    kind?: string;
    status?: string;
    label?: string;
    attempts?: number;
    manualResends?: number;
    manualResendHistory?: Array<{ attempt?: number; by?: string; at?: string }>;
  }>;
  fulfillment?: {
    method?: 'studio_pickup' | 'shipping';
    status?: FulfillmentStatus;
    updatedAt?: unknown;
    deliveryRecord?: {
      source?: 'outside_platform';
      previousStatus?: FulfillmentStatus;
      recordedAt?: unknown;
      recordedBy?: string;
      note?: string;
      notifyCustomer?: boolean;
      lastCorrectedAt?: unknown;
      lastCorrectedBy?: string;
    };
    deliveryCorrections?: Array<{
      correctionId?: string;
      correctedAt?: unknown;
      correctedBy?: string;
      reason?: string;
      correctedNote?: string;
      previousDeliveryRecord?: {
        note?: string;
        recordedAt?: unknown;
        recordedBy?: string;
      };
    }>;
    shippingAddress?: { street: string; houseNumber: string; postalCode: string; city: string; province: string; country: 'IT' };
  };
  billingDetails?: {
    fiscalCode?: string;
    residenceAddress?: { street: string; houseNumber: string; postalCode: string; city: string; province: string; country: 'IT' };
  };
  printShop?: {
    adminAcceptance?: { acceptedAt?: unknown; by?: string; note?: string; amountCents?: number };
    assetCount?: number;
    copyCount?: number;
    lowResolutionAccepted?: boolean;
    items?: PrintOrderItemSummary[];
    totalSupplierCostCents?: number;
    estimatedMarginCents?: number;
  };
  printShopFinancials?: PrintShopOrderFinancialRecord;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface PrintOrderDetail extends PrintOrderSummary {
  assets?: Array<{
    id?: string;
    originalName?: string;
    widthPx?: number;
    heightPx?: number;
    validationStatus?: string;
    qualityWarning?: boolean;
  }>;
  labShipments?: LabShipment[];
}

const STATUS_LABELS: Record<FulfillmentStatus, string> = {
  draft: 'Bozza',
  awaiting_payment: 'In attesa del pagamento',
  submitted: 'Ordine ricevuto',
  files_check: 'Controllo file',
  ready_to_print: 'Pronto per il laboratorio',
  sent_to_laboratory: 'Inviato al laboratorio',
  printing: 'In stampa',
  ready_for_pickup: 'Pronto per il ritiro',
  delivered: 'Consegnato',
  cancelled: 'Annullato',
};

const STATUS_COLORS: Record<FulfillmentStatus, string> = {
  draft: 'bg-stone-100 text-stone-700 border-stone-200',
  awaiting_payment: 'bg-orange-100 text-orange-800 border-orange-200',
  submitted: 'bg-blue-100 text-blue-800 border-blue-200',
  files_check: 'bg-amber-100 text-amber-800 border-amber-200',
  ready_to_print: 'bg-violet-100 text-violet-800 border-violet-200',
  sent_to_laboratory: 'bg-purple-100 text-purple-800 border-purple-200',
  printing: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  ready_for_pickup: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  delivered: 'bg-green-100 text-green-800 border-green-200',
  cancelled: 'bg-red-100 text-red-800 border-red-200',
};

const STATUS_OPTIONS = Object.keys(STATUS_LABELS) as FulfillmentStatus[];

function statusLabel(status: FulfillmentStatus, shipping = false, acceptedByStudio = false): string {
  if (status === 'awaiting_payment' && acceptedByStudio) return 'Accettato dallo studio · in attesa del pagamento';
  return shipping && status === 'ready_for_pickup' ? 'Pronto per la spedizione' : STATUS_LABELS[status];
}

const NEXT_PRODUCTION_STATUSES: Partial<Record<FulfillmentStatus, FulfillmentStatus[]>> = {
  submitted: ['files_check', 'ready_to_print'],
  files_check: ['ready_to_print'],
  ready_to_print: ['sent_to_laboratory', 'printing'],
  sent_to_laboratory: ['printing', 'ready_for_pickup'],
  printing: ['ready_for_pickup'],
  ready_for_pickup: ['delivered'],
};

function euroFromCents(value?: number): string {
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format((value || 0) / 100);
}

function optionalEuroFromCents(value: number | null | undefined): string {
  return value === null || value === undefined ? 'Non disponibile' : euroFromCents(value);
}

function orderTotalCents(order: PrintOrderSummary): number {
  if (typeof order.totals?.totalCents === 'number') return order.totals.totalCents;
  return Math.round((order.totale || 0) * 100);
}

function orderCustomerName(order: PrintOrderSummary): string {
  return order.customer?.name || order.customer?.displayName || order.nomeCliente || 'Cliente';
}

function OrderContact({ order }: { order: PrintOrderSummary }) {
  const phone = printOrderPhone(order);
  const link = printOrderWhatsAppLink(order);
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <span>Cellulare: {phone || 'Non disponibile'}</span>
      {link ? (
        <Button asChild size="sm" variant="outline">
          <a href={link} target="_blank" rel="noopener noreferrer">Contatta su WhatsApp</a>
        </Button>
      ) : phone ? <span className="text-stone-500">Numero non valido per WhatsApp</span> : null}
    </div>
  );
}

function orderCustomerEmail(order: PrintOrderSummary): string {
  return order.customer?.email || order.emailCliente || '';
}

function formatDate(value: unknown): string {
  const date = convertFirestoreTimestamp(value);
  return date
    ? new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeStyle: 'short' }).format(date)
    : '—';
}

async function downloadProtected(path: string, fallbackName: string): Promise<void> {
  const response = await apiRequest('GET', path);
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const matched = disposition.match(/filename\*?=(?:UTF-8''|\")?([^\";]+)/i);
  const fileName = matched ? decodeURIComponent(matched[1].replace(/\"/g, '')) : fallbackName;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function AdminPolaroidPreview({
  orderId,
  assetId,
  composition,
  fileName,
}: {
  orderId: string;
  assetId: string;
  composition: PrintPolaroidComposition;
  fileName: string;
}) {
  const [imageUrl, setImageUrl] = useState<string>();
  const [imageSize, setImageSize] = useState<{ widthPx: number; heightPx: number }>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    setImageUrl(undefined);
    setImageSize(undefined);
    setFailed(false);
    void apiRequest(
      'GET',
      `/api/print-shop/admin/orders/${encodeURIComponent(orderId)}/assets/${encodeURIComponent(assetId)}/preview`,
    )
      .then((response) => {
        if (!response.ok) throw new Error('Anteprima non disponibile');
        return response.blob();
      })
      .then((blob) => {
        objectUrl = URL.createObjectURL(blob);
        if (active) setImageUrl(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [assetId, orderId]);

  const frameStyle = {
    left: `${POLAROID_FRAME.xMm / POLAROID_FRAME.widthMm * 100}%`,
    top: `${POLAROID_FRAME.yMm / POLAROID_FRAME.heightMm * 100}%`,
    width: `${POLAROID_FRAME.imageWidthMm / POLAROID_FRAME.widthMm * 100}%`,
    height: `${POLAROID_FRAME.imageHeightMm / POLAROID_FRAME.heightMm * 100}%`,
  };

  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg bg-stone-50 p-2">
      <div
        className="relative w-12 flex-none overflow-hidden rounded-[2px] bg-white shadow-sm"
        style={{ aspectRatio: `${POLAROID_FRAME.widthMm} / ${POLAROID_FRAME.heightMm}` }}
        aria-label={`Anteprima Polaroid di ${fileName}`}
      >
        <div className="absolute overflow-hidden bg-stone-100" style={frameStyle}>
          {imageUrl && (
            <img
              src={imageUrl}
              alt=""
              className="absolute max-w-none"
              onLoad={(event) => setImageSize({
                widthPx: event.currentTarget.naturalWidth,
                heightPx: event.currentTarget.naturalHeight,
              })}
              style={imageSize
                ? polaroidCropStyle(imageSize, composition)
                : { width: '100%', height: '100%', objectFit: 'cover' }}
            />
          )}
        </div>
      </div>
      <div className="min-w-0">
        <p className="truncate text-xs font-medium text-stone-800">{fileName}</p>
        <p className="text-xs text-stone-500">
          {failed ? 'Anteprima non disponibile' : `Inquadratura confermata · zoom ${composition.zoom.toFixed(2)}×`}
        </p>
      </div>
    </div>
  );
}

export default function PrintShopOrdersManager() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, navigate] = useLocation();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get('printOrderId'));
  const [compositionPreviewLimit, setCompositionPreviewLimit] = useState(24);
  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [outsideDeliveryDialogOpen, setOutsideDeliveryDialogOpen] = useState(false);
  const [outsideDeliveryNote, setOutsideDeliveryNote] = useState('');
  const [outsideDeliveryNotifyCustomer, setOutsideDeliveryNotifyCustomer] = useState(false);
  const [deliveryCorrectionDialogOpen, setDeliveryCorrectionDialogOpen] = useState(false);
  const [deliveryCorrectionId, setDeliveryCorrectionId] = useState('');
  const [deliveryCorrectionReason, setDeliveryCorrectionReason] = useState('');
  const [correctedDeliveryNote, setCorrectedDeliveryNote] = useState('');
  const [labDialogOpen, setLabDialogOpen] = useState(false);
  const paymentPanelRef = useRef<DeferredPaymentPanelHandle>(null);
  const paymentHandoff = useRef(false);
  const [nextStatus, setNextStatus] = useState<FulfillmentStatus>('files_check');
  const [statusNote, setStatusNote] = useState('');
  const [selectedLabId, setSelectedLabId] = useState('');
  const [costDialogOpen, setCostDialogOpen] = useState(false);
  const [selectedShipmentId, setSelectedShipmentId] = useState('');
  const [supplierCost, setSupplierCost] = useState('');
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [retryQueuedAt, setRetryQueuedAt] = useState<Record<string, number>>({});
  const [marginPeriod, setMarginPeriod] = useState<'all' | 'month' | '90days' | 'year'>('all');

  useEffect(() => {
    const handleNotificationNavigation = (event: Event) => {
      const destination = (event as CustomEvent<{ destination?: string }>).detail
        ?.destination;
      if (!destination) return;

      try {
        const target = new URL(destination, window.location.origin);
        if (target.origin !== window.location.origin) return;
        const deepLinkedOrderId = target.searchParams.get('printOrderId');
        if (deepLinkedOrderId) setSelectedOrderId(deepLinkedOrderId);
      } catch {
        // Ignora destinazioni non valide.
      }
    };

    window.addEventListener("admin-notification-navigate", handleNotificationNavigation);
    return () => {
      window.removeEventListener("admin-notification-navigate", handleNotificationNavigation);
    };
  }, []);

  const listQuery = useQuery<{ orders: PrintOrderSummary[] }>({
    queryKey: ['/api/print-shop/admin/orders', statusFilter],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: '100' });
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const response = await apiRequest('GET', `/api/print-shop/admin/orders?${params}`);
      return response.json();
    },
  });

  const financialReportQuery = useQuery<{ orders: PrintShopOrderFinancialRecord[] }>({
    queryKey: ['/api/print-shop/admin/financial-report'],
    queryFn: async () => {
      const response = await apiRequest('GET', '/api/print-shop/admin/financial-report');
      return response.json();
    },
    staleTime: 30_000,
  });

  const detailQuery = useQuery<{ order: PrintOrderDetail; assets?: PrintOrderDetail['assets'] }>({
    queryKey: ['/api/print-shop/admin/orders', selectedOrderId],
    enabled: !!selectedOrderId,
    queryFn: async () => {
      const response = await apiRequest('GET', `/api/print-shop/admin/orders/${selectedOrderId}`);
      const payload = await response.json();
      if (payload.order && payload.assets && !payload.order.assets) payload.order.assets = payload.assets;
      return payload;
    },
  });

  const shipmentsQuery = useQuery<{ shipments: LabShipment[] }>({
    queryKey: ['/api/print-shop/admin/orders', selectedOrderId, 'lab-shipments'],
    enabled: !!selectedOrderId,
    refetchInterval: (query) => {
      const shipments = query.state.data?.shipments || [];
      const hasActiveTransfer = shipments.some((shipment) =>
        ['pending', 'running'].includes(shipment.transfer?.status || ''),
      );
      return hasActiveTransfer || Object.keys(retryQueuedAt).length > 0 ? 2_000 : false;
    },
    queryFn: async () => {
      const response = await apiRequest('GET', `/api/print-shop/admin/orders/${selectedOrderId}/lab-shipments`);
      return response.json();
    },
  });

  useEffect(() => {
    const queuedIds = Object.keys(retryQueuedAt);
    if (!queuedIds.length) return;
    const shipments = shipmentsQuery.data?.shipments || [];
    const now = Date.now();
    const next = { ...retryQueuedAt };
    for (const shipmentId of queuedIds) {
      const shipment = shipments.find((entry) => entry.id === shipmentId);
      const status = shipment?.transfer?.status;
      const finishedAt = convertFirestoreTimestamp(shipment?.transfer?.finishedAt)?.getTime();
      const attemptFailed = (status === 'failed' || status === 'partial') &&
        typeof finishedAt === 'number' && finishedAt >= next[shipmentId];
      if (status === 'running' || status === 'completed' || attemptFailed || now - next[shipmentId] >= 30_000) {
        delete next[shipmentId];
      }
    }
    if (Object.keys(next).length !== queuedIds.length) setRetryQueuedAt(next);
  }, [retryQueuedAt, shipmentsQuery.data]);

  const labsQuery = useQuery<Lab[]>({
    queryKey: ['/api/labs', 'active'],
    queryFn: () => getAllLabs(true),
  });
  const eligibleLabs = useMemo(() => eligiblePrintShopLabs(labsQuery.data || []), [labsQuery.data]);
  const blockedLabsCount = (labsQuery.data || []).filter((lab) => lab.attivo !== false && !isLabDpaSigned(lab)).length;
  const selectedLabEligible = eligibleLabs.some((lab) => lab.id === selectedLabId);

  const invalidateOrder = async (updatedOrder?: DeferredPanelOrder) => {
    if (updatedOrder) {
      queryClient.setQueryData(['/api/print-shop/admin/orders', updatedOrder.id], { order: updatedOrder });
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['/api/print-shop/admin/orders'] }),
      queryClient.invalidateQueries({ queryKey: ['/api/print-shop/admin/orders', selectedOrderId] }),
      queryClient.invalidateQueries({ queryKey: ['/api/print-shop/admin/financial-report'] }),
      queryClient.invalidateQueries({ queryKey: ['finance-dashboard'] }),
    ]);
  };

  const statusMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOrderId) throw new Error('Ordine non selezionato');
      const response = await apiRequest('PATCH', `/api/print-shop/admin/orders/${selectedOrderId}/status`, {
        status: nextStatus,
        ...(statusNote.trim() ? { note: statusNote.trim() } : {}),
      });
      return response.json();
    },
    onSuccess: async () => {
      await invalidateOrder();
      setStatusDialogOpen(false);
      setStatusNote('');
      toast({ title: 'Stato aggiornato', description: statusLabel(nextStatus, selectedOrder?.fulfillment?.method === 'shipping') });
    },
    onError: (error: Error) => toast({ title: 'Aggiornamento non riuscito', description: error.message, variant: 'destructive' }),
  });

  const outsideDeliveryMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOrderId) throw new Error('Ordine non selezionato');
      const response = await apiRequest(
        'POST',
        `/api/print-shop/admin/orders/${selectedOrderId}/delivered-outside-platform`,
        {
          confirmed: true,
          note: outsideDeliveryNote.trim(),
          notifyCustomer: outsideDeliveryNotifyCustomer,
        },
      );
      return response.json() as Promise<{
        idempotentReplay: boolean;
        notification: { sent: boolean; skipped: boolean } | null;
      }>;
    },
    onSuccess: async (result) => {
      await invalidateOrder();
      setOutsideDeliveryDialogOpen(false);
      setOutsideDeliveryNote('');
      setOutsideDeliveryNotifyCustomer(false);
      toast({
        title: result.idempotentReplay ? 'Consegna già registrata' : 'Consegna registrata',
        description: result.idempotentReplay
          ? 'Non sono state aggiunte altre modifiche né inviate email duplicate.'
          : result.notification?.sent
            ? 'La notifica di consegna è stata inviata al cliente.'
            : result.notification?.skipped
              ? 'Consegna registrata; la notifica non è stata inviata. Controlla l’email e lo stato prima di riprovare.'
              : 'Stato e cronologia aggiornati senza inviare un’email al cliente.',
      });
    },
    onError: (error: Error) => toast({
      title: 'Registrazione non riuscita',
      description: error.message,
      variant: 'destructive',
    }),
  });

  const deliveryCorrectionMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOrderId) throw new Error('Ordine non selezionato');
      const response = await apiRequest(
        'POST',
        `/api/print-shop/admin/orders/${selectedOrderId}/delivered-outside-platform/corrections`,
        {
          confirmed: true,
          correctionId: deliveryCorrectionId,
          reason: deliveryCorrectionReason.trim(),
          correctedNote: correctedDeliveryNote.trim(),
        },
      );
      return response.json() as Promise<{ idempotentReplay: boolean }>;
    },
    onSuccess: async (result) => {
      await invalidateOrder();
      setDeliveryCorrectionDialogOpen(false);
      setDeliveryCorrectionId('');
      setDeliveryCorrectionReason('');
      setCorrectedDeliveryNote('');
      toast({
        title: result.idempotentReplay ? 'Rettifica già registrata' : 'Consegna rettificata',
        description: 'Pagamento, stato di produzione e notifiche non sono stati modificati.',
      });
    },
    onError: (error: Error) => toast({
      title: 'Rettifica non riuscita',
      description: error.message,
      variant: 'destructive',
    }),
  });

  const deleteOrderMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOrderId) throw new Error('Ordine non selezionato');
      const response = await apiRequest('DELETE', `/api/print-shop/admin/orders/${selectedOrderId}`);
      return response.json() as Promise<{ financialRecordRetained: boolean }>;
    },
    onSuccess: async (result) => {
      setDeleteDialogOpen(false);
      setSelectedOrderId(null);
      await queryClient.invalidateQueries({ queryKey: ['/api/print-shop/admin/orders'] });
      toast({
        title: 'Ordine eliminato dal pannello',
        description: result.financialRecordRetained
          ? 'Il record contabile del pagamento è stato conservato.'
          : 'La bozza è stata annullata e i file sono stati avviati alla cancellazione.',
      });
    },
    onError: (error: Error) => toast({ title: 'Eliminazione non riuscita', description: error.message, variant: 'destructive' }),
  });

  const retryNotification = useMutation({
    mutationFn: async () => {
      if (!selectedOrderId) throw new Error('Ordine non selezionato');
      const response = await apiRequest('POST',
        `/api/print-shop/admin/orders/${selectedOrderId}/notification/retry`, { confirmed: true });
      return response.json() as Promise<{ sent: boolean }>;
    },
    onSuccess: async (result) => {
      await invalidateOrder();
      toast({ title: result.sent ? 'Notifica inviata allo studio' : 'Notifica non inviata',
        description: result.sent ? undefined : 'Controlla il destinatario studio e lo stato dell’invio. Il pagamento resta confermato.' });
    },
    onError: (error: Error) => toast({ title: 'Invio non riuscito', description: error.message, variant: 'destructive' }),
  });

  const customerNotificationResend = useMutation({
    mutationFn: async (kind: string) => {
      if (!selectedOrderId) throw new Error('Ordine non selezionato');
      const response = await apiRequest(
        'POST',
        `/api/print-shop/admin/orders/${selectedOrderId}/customer-notifications/${encodeURIComponent(kind)}/resend`,
        { confirmed: true },
      );
      return response.json() as Promise<{ sent: boolean; skipped: boolean }>;
    },
    onSuccess: async (result) => {
      await invalidateOrder();
      toast({
        title: result.sent ? 'Email reinviata' : 'Email non inviata',
        description: result.sent
          ? 'Il nuovo tentativo è registrato nell’ordine.'
          : result.skipped
            ? 'Controlla l’indirizzo email del cliente e la configurazione di invio.'
            : 'Il messaggio non è stato accettato. Controlla lo stato prima di riprovare.',
        variant: result.sent ? 'default' : 'destructive',
      });
    },
    onError: (error: Error) => toast({
      title: 'Reinvio non riuscito',
      description: error.message,
      variant: 'destructive',
    }),
  });

  const labMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOrderId || !selectedLabId) throw new Error('Seleziona un laboratorio');
      if (!selectedLabEligible) throw new Error('Il laboratorio non ha un accordo DPA firmato: invio file bloccato');
      const response = await apiRequest('POST', `/api/print-shop/admin/orders/${selectedOrderId}/lab-shipments`, {
        labId: selectedLabId,
        expiryDays: 90,
      });
      return response.json();
    },
    onSuccess: async () => {
      await shipmentsQuery.refetch();
      setLabDialogOpen(false);
      toast({
        title: 'Invio al laboratorio preparato',
        description: 'Il trasferimento degli originali su Drive continua in background.',
      });
    },
    onError: (error: Error) => toast({ title: 'Preparazione non riuscita', description: error.message, variant: 'destructive' }),
  });

  const sendShipmentMutation = useMutation({
    mutationFn: async (shipmentId: string) => {
      if (!selectedOrderId) throw new Error('Ordine non selezionato');
      const response = await apiRequest(
        'POST',
        `/api/print-shop/admin/orders/${selectedOrderId}/lab-shipments/${shipmentId}/send`,
        {},
      );
      return response.json();
    },
    onSuccess: async () => {
      await Promise.all([shipmentsQuery.refetch(), invalidateOrder()]);
      toast({ title: 'Ordine inviato al laboratorio', description: 'Il link è stato inviato e lo storico è aggiornato.' });
    },
    onError: (error: Error) => toast({ title: 'Invio non riuscito', description: error.message, variant: 'destructive' }),
  });

  const retryShipmentTransferMutation = useMutation({
    mutationFn: async (shipmentId: string) => {
      if (!selectedOrderId) throw new Error('Ordine non selezionato');
      const response = await apiRequest(
        'POST',
        `/api/print-shop/admin/orders/${selectedOrderId}/lab-shipments/${shipmentId}/transfer`,
        {},
      );
      return response.json() as Promise<{ shipmentId: string; status: string }>;
    },
    onSuccess: async (result, shipmentId) => {
      if (result.status === 'queued') {
        setRetryQueuedAt((current) => ({ ...current, [shipmentId]: Date.now() }));
      }
      await shipmentsQuery.refetch();
      toast({
        title: result.status === 'completed' ? 'Trasferimento già completato' : 'Nuovo tentativo avviato',
        description: result.status === 'completed'
          ? 'I file sono già disponibili nella cartella del laboratorio.'
          : 'Controlla qui l’avanzamento; il pulsante si riattiverà solo dopo l’esito del tentativo.',
      });
    },
    onError: (error: Error) => toast({
      title: 'Nuovo tentativo non avviato',
      description: error.message,
      variant: 'destructive',
    }),
  });

  const supplierCostMutation = useMutation({
    mutationFn: async () => {
      if (!selectedOrderId || !selectedShipmentId) throw new Error('Spedizione non selezionata');
      const normalized = supplierCost.trim().replace(',', '.');
      const amount = Number(normalized);
      if (!Number.isFinite(amount) || amount < 0) throw new Error('Inserisci un costo valido');
      const response = await apiRequest(
        'POST',
        `/api/print-shop/admin/orders/${selectedOrderId}/lab-shipments/${selectedShipmentId}/cost`,
        { importo: amount },
      );
      return response.json();
    },
    onSuccess: async () => {
      await Promise.all([
        shipmentsQuery.refetch(),
        invalidateOrder(),
        queryClient.invalidateQueries({ queryKey: ['/api/print-shop/admin/financial-report'] }),
        queryClient.invalidateQueries({ queryKey: ['finance-dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['cash-movements'] }),
        queryClient.invalidateQueries({ queryKey: ['financial-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['monthly-data'] }),
      ]);
      setCostDialogOpen(false);
      setSelectedShipmentId('');
      setSupplierCost('');
      toast({ title: 'Costo laboratorio salvato', description: 'Il consuntivo è registrato una sola volta e aggiorna il margine dell’ordine.' });
    },
    onError: (error: Error) => toast({ title: 'Costo non salvato', description: error.message, variant: 'destructive' }),
  });

  const orders = listQuery.data?.orders || [];
  const filteredOrders = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('it-IT');
    if (!query) return orders;
    return orders.filter((order) =>
      [order.orderNumber, orderCustomerName(order), orderCustomerEmail(order)]
        .filter(Boolean)
        .some((value) => String(value).toLocaleLowerCase('it-IT').includes(query)),
    );
  }, [orders, search]);

  const metrics = useMemo(() => ({
    total: orders.length,
    toPrint: orders.filter((order) => ['submitted', 'files_check', 'ready_to_print'].includes(order.fulfillment?.status || '')).length,
    printing: orders.filter((order) => ['sent_to_laboratory', 'printing'].includes(order.fulfillment?.status || '')).length,
    ready: orders.filter((order) => order.fulfillment?.status === 'ready_for_pickup').length,
  }), [orders]);

  const financialRows = useMemo(() => {
    const rows = financialReportQuery.data?.orders || [];
    const now = new Date();
    let start: Date | null = null;
    if (marginPeriod === 'month') start = new Date(now.getFullYear(), now.getMonth(), 1);
    if (marginPeriod === '90days') {
      start = new Date(now);
      start.setDate(start.getDate() - 90);
    }
    if (marginPeriod === 'year') start = new Date(now.getFullYear(), 0, 1);
    return rows.filter((row) => {
      if (!start) return true;
      const date = row.date ? new Date(row.date) : null;
      return date !== null && !Number.isNaN(date.getTime()) && date >= start && date <= now;
    });
  }, [financialReportQuery.data?.orders, marginPeriod]);

  const marginMetrics = useMemo(() => financialRows.reduce((totals, row) => {
    totals.revenue += row.revenueCents;
    if (row.productionCostCents !== null) totals.productionCost += row.productionCostCents;
    if (row.paypalFeeCents !== null) totals.paypalFees += row.paypalFeeCents;
    if (row.marginCents !== null) {
      totals.margin += row.marginCents;
      totals.complete += 1;
    } else totals.incomplete += 1;
    return totals;
  }, { revenue: 0, productionCost: 0, paypalFees: 0, margin: 0, complete: 0, incomplete: 0 }), [financialRows]);

  const selectedOrder = detailQuery.data?.order;
  const nextPaymentStep = selectedOrder ? paymentNextStep(selectedOrder) : undefined;
  const shipments = shipmentsQuery.data?.shipments || selectedOrder?.labShipments || [];
  const selectedStatus = selectedOrder?.fulfillment?.status || 'submitted';
  const availableNextStatuses = NEXT_PRODUCTION_STATUSES[selectedStatus] || [];
  const canRecordOutsideDelivery = !!selectedOrder &&
    selectedOrder.payment?.status === 'paid' &&
    !['delivered', 'cancelled'].includes(selectedStatus);
  const canCorrectOutsideDelivery = selectedOrder?.fulfillment?.deliveryRecord?.source === 'outside_platform' &&
    selectedStatus === 'delivered';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-2xl font-semibold text-stone-900">Stampe online</h2>
          <p className="mt-1 text-sm text-stone-600">Ordini, pagamenti, file, produzione e laboratori in un unico flusso.</p>
        </div>
        <Button variant="outline" onClick={() => {
          void Promise.all([listQuery.refetch(), financialReportQuery.refetch()]);
        }} disabled={listQuery.isFetching || financialReportQuery.isFetching}>
          <RefreshCw className={`mr-2 h-4 w-4 ${listQuery.isFetching || financialReportQuery.isFetching ? 'animate-spin' : ''}`} />
          Aggiorna
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ['Ordini', metrics.total],
          ['Da preparare', metrics.toPrint],
          ['In stampa', metrics.printing],
          ['Pronti', metrics.ready],
        ].map(([label, value]) => (
          <Card key={String(label)}>
            <CardContent className="p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-stone-500">{label}</p>
              <p className="mt-1 text-2xl font-semibold text-stone-900">{value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <CardTitle>Margine ordini stampe</CardTitle>
            <CardDescription>
              Margine calcolato su incassi effettivi, costi copie, consuntivi laboratorio e commissioni PayPal.
              I valori di cassa già registrati non vengono aggiunti una seconda volta.
            </CardDescription>
          </div>
          <Select value={marginPeriod} onValueChange={(value) => setMarginPeriod(value as typeof marginPeriod)}>
            <SelectTrigger className="w-full sm:w-48" aria-label="Periodo margini stampe"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Tutto lo storico</SelectItem>
              <SelectItem value="month">Questo mese</SelectItem>
              <SelectItem value="90days">Ultimi 90 giorni</SelectItem>
              <SelectItem value="year">Quest’anno</SelectItem>
            </SelectContent>
          </Select>
        </CardHeader>
        <CardContent className="space-y-4">
          {financialReportQuery.isLoading ? (
            <div className="flex min-h-24 items-center justify-center" role="status">
              <Loader2 className="h-6 w-6 animate-spin text-stone-500" />
              <span className="sr-only">Caricamento margini stampe</span>
            </div>
          ) : financialReportQuery.isError ? (
            <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
              Impossibile caricare i margini: {(financialReportQuery.error as Error).message}
            </div>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
                {[
                  ['Incassato', euroFromCents(marginMetrics.revenue)],
                  ['Costi produzione noti', euroFromCents(marginMetrics.productionCost)],
                  ['Commissioni PayPal note', euroFromCents(marginMetrics.paypalFees)],
                  ['Margine calcolabile', euroFromCents(marginMetrics.margin)],
                  ['Da completare', marginMetrics.incomplete],
                ].map(([label, value]) => (
                  <div key={String(label)} className="rounded-lg border bg-stone-50 p-3">
                    <p className="text-xs font-medium text-stone-500">{label}</p>
                    <p className="mt-1 text-lg font-semibold text-stone-900">{value}</p>
                    {label === 'Margine calcolabile' && marginMetrics.incomplete > 0 && (
                      <p className="text-xs text-amber-700">{marginMetrics.complete} ordini calcolabili; gli altri sono esclusi dal totale</p>
                    )}
                  </div>
                ))}
              </div>
              {financialRows.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-stone-500">
                  Nessun ordine nel periodo selezionato.
                </p>
              ) : (
                <div className="max-h-[560px] overflow-auto rounded-lg border">
                  <table className="min-w-[900px] w-full text-left text-sm">
                    <thead className="sticky top-0 z-10 bg-stone-100 text-xs uppercase text-stone-600">
                      <tr>
                        <th className="p-3">Ordine</th>
                        <th className="p-3 text-right">Incassato</th>
                        <th className="p-3 text-right">Copie · stima</th>
                        <th className="p-3 text-right">Laboratorio · effettivo</th>
                        <th className="p-3 text-right">PayPal</th>
                        <th className="p-3 text-right">Margine</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {financialRows.map((row) => (
                        <tr key={row.orderId} className="align-top hover:bg-stone-50">
                          <td className="max-w-64 p-3">
                            <Button variant="link" className="h-auto p-0 font-medium" onClick={() => {
                              setCompositionPreviewLimit(24);
                              setSelectedOrderId(row.orderId);
                            }}>{row.orderNumber}</Button>
                            <p className="text-xs text-stone-500">{row.customerName || 'Cliente'} · {row.date
                              ? new Intl.DateTimeFormat('it-IT', { dateStyle: 'short' }).format(new Date(row.date))
                              : 'Data non disponibile'}</p>
                          </td>
                          <td className="p-3 text-right tabular-nums">{euroFromCents(row.revenueCents)}</td>
                          <td className="p-3 text-right tabular-nums">
                            {optionalEuroFromCents(row.estimatedPrintCostCents)}
                            {row.unitCostBasis === 'current_settings' && <p className="mt-1 text-xs text-amber-700">Stima ai costi attuali</p>}
                          </td>
                          <td className="p-3 text-right tabular-nums">{optionalEuroFromCents(row.supplierCostCents)}</td>
                          <td className="p-3 text-right tabular-nums">{optionalEuroFromCents(row.paypalFeeCents)}</td>
                          <td className="p-3 text-right">
                            <span className="font-semibold tabular-nums">{optionalEuroFromCents(row.marginCents)}</span>
                            <Badge variant="outline" className="ml-2">
                              {row.marginStatus === 'actual' ? 'Consuntivo' :
                                row.marginStatus === 'estimated' ? 'Stimato' : 'Incompleto'}
                            </Badge>
                            {row.missingReasons.length > 0 && (
                              <p className="mt-1 max-w-64 text-left text-xs text-amber-700">
                                {row.missingReasons.join(' ')}
                              </p>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="grid gap-3 p-4 md:grid-cols-[1fr_240px]">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Cerca numero ordine, cliente o email" className="pl-9" />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger><SelectValue placeholder="Tutti gli stati" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Tutti gli stati</SelectItem>
              {STATUS_OPTIONS.map((status) => <SelectItem key={status} value={status}>{STATUS_LABELS[status]}</SelectItem>)}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      {listQuery.isLoading ? (
        <div className="flex min-h-48 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-stone-500" /></div>
      ) : listQuery.isError ? (
        <Card className="border-red-200 bg-red-50"><CardContent className="p-6 text-red-800">Impossibile caricare gli ordini: {(listQuery.error as Error).message}</CardContent></Card>
      ) : filteredOrders.length === 0 ? (
        <Card><CardContent className="p-10 text-center text-stone-500"><Printer className="mx-auto mb-3 h-9 w-9" />Nessun ordine corrisponde ai filtri.</CardContent></Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {filteredOrders.map((order) => {
            const status = order.fulfillment?.status || 'submitted';
            const paymentStatus = order.payment?.status;
            return (
              <Card key={order.id} className="transition-shadow hover:shadow-md">
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <CardTitle className="text-lg">{order.orderNumber || order.id}</CardTitle>
                      <CardDescription>{orderCustomerName(order)} · {orderCustomerEmail(order)}</CardDescription>
                    </div>
                    <Badge variant="outline" className={STATUS_COLORS[status]}>{statusLabel(status, order.fulfillment?.method === 'shipping', !!order.printShop?.adminAcceptance)}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <OrderContact order={order} />
                  <div className="grid grid-cols-2 gap-3 rounded-xl bg-stone-50 p-3 text-sm sm:grid-cols-4">
                    <div><span className="block text-stone-500">Pagamento</span><span className={`font-semibold ${printPaymentStatusTone(paymentStatus)}`}>{printPaymentStatusLabel(paymentStatus)}</span>{paymentStatus === 'deferred' && <span className="block text-xs text-stone-500">Da incassare {euroFromCents(printPaymentAmounts({ totals: { totalCents: orderTotalCents(order) }, payment: order.payment }).dueCents)}</span>}</div>
                    <div><span className="block text-stone-500">Totale</span><span className="font-semibold">{euroFromCents(orderTotalCents(order))}</span></div>
                    <div><span className="block text-stone-500">File</span><span className="font-semibold">{order.printShop?.assetCount || 0}</span></div>
                    <div><span className="block text-stone-500">Copie</span><span className="font-semibold">{order.printShop?.copyCount || 0}</span></div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-stone-500">Ricevuto {formatDate(order.createdAt)}</span>
                    <Button onClick={() => {
                      setCompositionPreviewLimit(24);
                      setSelectedOrderId(order.id);
                    }}>Apri ordine</Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog
        open={!!selectedOrderId}
        onOpenChange={(open) => {
          if (open) return;
          setSelectedOrderId(null);
          const url = new URL(window.location.href);
          if (!url.searchParams.has('printOrderId')) return;
          url.searchParams.delete('printOrderId');
          navigate(`${url.pathname}${url.search}${url.hash}`, { replace: true });
        }}
      >
        <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{selectedOrder?.orderNumber || 'Dettaglio ordine'}</DialogTitle>
            <DialogDescription>{selectedOrder ? `${orderCustomerName(selectedOrder)} · ${orderCustomerEmail(selectedOrder)}` : 'Caricamento…'}</DialogDescription>
          </DialogHeader>
          {detailQuery.isLoading || !selectedOrder ? (
            <div className="flex min-h-56 items-center justify-center"><Loader2 className="h-7 w-7 animate-spin" /></div>
          ) : (
            <div className="space-y-6">
              <OrderContact order={selectedOrder} />
              {selectedOrder.printAdminMail && (
                <section className="rounded-xl border p-4 text-sm">
                  <p>Notifica allo studio: {({
                    pending: 'In attesa', sending: 'Invio in corso', sent: 'Inviata',
                    failed: 'Invio fallito', uncertain: 'Consegna non verificabile',
                    exhausted: 'Tentativi esauriti', stopped: 'Interrotta',
                  } as Record<string, string>)[selectedOrder.printAdminMail.status || ''] || 'In attesa'}</p>
                  {selectedOrder.printAdminMail.lastError && <p className="mt-1 text-stone-500">{selectedOrder.printAdminMail.lastError}</p>}
                  {['failed', 'uncertain'].includes(selectedOrder.printAdminMail.status || '') &&
                    (selectedOrder.printAdminMail.attempts || 0) < 3 && (
                    <Button className="mt-2" variant="outline" disabled={retryNotification.isPending}
                      onClick={() => {
                        if (window.confirm('Verifica prima nella posta dello studio che questa notifica non sia già arrivata. Vuoi ritentare l’invio?')) retryNotification.mutate();
                      }}>Riprova la notifica allo studio</Button>
                  )}
                </section>
              )}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Card><CardContent className="p-4"><p className="text-xs text-stone-500">Totale ordine</p><p className="text-xl font-semibold">{euroFromCents(orderTotalCents(selectedOrder))}</p></CardContent></Card>
                <Card><CardContent className="p-4"><p className="text-xs text-stone-500">Pagamento</p><p className={`text-xl font-semibold ${printPaymentStatusTone(selectedOrder.payment?.status)}`}>{printPaymentStatusLabel(selectedOrder.payment?.status)}</p></CardContent></Card>
                <Card><CardContent className="p-4"><p className="text-xs text-stone-500">Fotografie</p><p className="text-xl font-semibold">{selectedOrder.printShop?.assetCount || selectedOrder.assets?.length || 0}</p></CardContent></Card>
                <Card><CardContent className="p-4"><p className="text-xs text-stone-500">Stampe totali</p><p className="text-xl font-semibold">{selectedOrder.printShop?.copyCount || 0}</p></CardContent></Card>
                <Card><CardContent className="p-4"><p className="text-xs text-stone-500">Costo copie · {selectedOrder.printShopFinancials?.unitCostBasis === 'current_settings' ? 'stima ai costi attuali' : 'stima'}</p><p className="text-xl font-semibold">{optionalEuroFromCents(selectedOrder.printShopFinancials?.estimatedPrintCostCents)}</p></CardContent></Card>
                <Card><CardContent className="p-4"><p className="text-xs text-stone-500">Laboratorio · consuntivo</p><p className="text-xl font-semibold">{optionalEuroFromCents(selectedOrder.printShopFinancials?.supplierCostCents)}</p></CardContent></Card>
                <Card><CardContent className="p-4"><p className="text-xs text-stone-500">Commissione PayPal</p><p className="text-xl font-semibold">{optionalEuroFromCents(selectedOrder.printShopFinancials?.paypalFeeCents)}</p></CardContent></Card>
                <Card>
                  <CardContent className="p-4">
                    <p className="text-xs text-stone-500">
                      {selectedOrder.printShopFinancials?.marginStatus === 'actual' ? 'Margine · consuntivo' :
                        selectedOrder.printShopFinancials?.marginStatus === 'estimated' ? 'Margine · stimato' : 'Margine · non determinabile'}
                    </p>
                    <p className="text-xl font-semibold">{optionalEuroFromCents(selectedOrder.printShopFinancials?.marginCents)}</p>
                  </CardContent>
                </Card>
              </div>

              <DeferredPaymentPanel key={selectedOrder.id} ref={paymentPanelRef} order={selectedOrder} onChanged={invalidateOrder} />

              <section className="rounded-xl border p-4">
                <h3 className="font-semibold text-stone-900">Dettaglio economico</h3>
                <p className="mt-1 text-sm text-stone-600">
                  Incassato: {euroFromCents(selectedOrder.printShopFinancials?.revenueCents ?? selectedOrder.payment?.collectedCents ?? 0)}
                  {selectedOrder.printShopFinancials?.productionCostBasis === 'actual'
                    ? ' · il margine usa il consuntivo del laboratorio al posto della stima copie.'
                    : selectedOrder.printShopFinancials?.productionCostBasis === 'estimated'
                      ? ' · il margine usa una stima basata sui costi unitari salvati.'
                      : ''}
                </p>
                {selectedOrder.printShopFinancials?.unitCostBasis === 'current_settings' && (
                  <p className="mt-3 text-sm text-amber-700">Per i costi mancanti nell’ordine, la stima usa il costo per copia attualmente configurato per ciascun formato. I dati storici non sono stati modificati.</p>
                )}
                {selectedOrder.printShopFinancials?.items?.length ? (
                  <div className="mt-3 divide-y rounded-lg border">
                    {selectedOrder.printShopFinancials.items.map((item, index) => (
                      <div key={`${item.sku}-${index}`} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                        <span className="font-medium">{item.productName} <span className="text-stone-500">({item.sku})</span></span>
                        <span className="tabular-nums">
                          {item.unitCostCents === null
                            ? 'Costo unitario non configurato'
                            : `${euroFromCents(item.unitCostCents)} × ${item.copyCount} = ${optionalEuroFromCents(item.lineCostCents)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-amber-700">Questo ordine non ha uno snapshot dei costi unitari attendibile; non è stato ricalcolato usando il listino attuale.</p>
                )}
                {!!selectedOrder.printShopFinancials?.missingReasons.length && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="status">
                    <p className="font-medium">Margine incompleto</p>
                    <ul className="mt-1 list-disc space-y-1 pl-5">
                      {selectedOrder.printShopFinancials.missingReasons.map((reason) => <li key={reason}>{reason}</li>)}
                    </ul>
                  </div>
                )}
              </section>

              <CustomerOrderNotifications
                notifications={selectedOrder.notifications}
                onResend={(kind) => customerNotificationResend.mutate(kind)}
                resendingKind={customerNotificationResend.isPending
                  ? customerNotificationResend.variables
                  : null}
              />

              <section className="rounded-xl border p-4">
                <h3 className="font-semibold text-stone-900">Consegna e fatturazione</h3>
                {selectedOrder.fulfillment?.method === 'shipping' ? (
                  <div className="mt-3 grid gap-4 text-sm sm:grid-cols-2">
                    <div>
                      <p className="font-medium">Spedizione a domicilio · {euroFromCents(selectedOrder.totals?.shippingCents)}</p>
                      <p className="mt-1 text-stone-600">{selectedOrder.fulfillment.shippingAddress ? `${selectedOrder.fulfillment.shippingAddress.street} ${selectedOrder.fulfillment.shippingAddress.houseNumber}, ${selectedOrder.fulfillment.shippingAddress.postalCode} ${selectedOrder.fulfillment.shippingAddress.city} (${selectedOrder.fulfillment.shippingAddress.province})` : 'Indirizzo non disponibile'}</p>
                    </div>
                    <div>
                      <p><span className="font-medium">Codice fiscale:</span> {selectedOrder.billingDetails?.fiscalCode || '—'}</p>
                      <p className="mt-1 text-stone-600"><span className="font-medium text-stone-800">Residenza:</span> {selectedOrder.billingDetails?.residenceAddress ? `${selectedOrder.billingDetails.residenceAddress.street} ${selectedOrder.billingDetails.residenceAddress.houseNumber}, ${selectedOrder.billingDetails.residenceAddress.postalCode} ${selectedOrder.billingDetails.residenceAddress.city} (${selectedOrder.billingDetails.residenceAddress.province})` : '—'}</p>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-sm text-stone-600">Ritiro gratuito in sede.</p>
                )}
              </section>

              <section>
                <h3 className="mb-3 font-semibold text-stone-900">Configurazioni di stampa</h3>
                <div className="space-y-2">
                  {(selectedOrder.printShop?.items || []).map((item, index) => {
                    const assignments = item.sku === POLAROID_SKU ? item.assignments || [] : [];
                    const visibleAssignments = assignments.slice(0, compositionPreviewLimit);
                    return (
                      <div key={index} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{item.productName || item.prodottoNome || item.formatLabel || `Gruppo ${index + 1}`}</p>
                          <p className="text-stone-500">
                            {item.finish === 'matte' ? 'Carta opaca' : 'Carta lucida'} · {item.fitMode === 'border' ? 'Foto intera con bordo bianco' : 'Riempi tutto il foglio'}
                          </p>
                          {assignments.length > 0 && (
                            <>
                              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                                {visibleAssignments.map((assignment) => {
                                  const asset = selectedOrder.assets?.find((entry) => entry.id === assignment.assetId);
                                  return (
                                    <div key={assignment.assetId}>
                                      {assignment.composition ? (
                                        <AdminPolaroidPreview
                                          orderId={selectedOrder.id}
                                          assetId={assignment.assetId}
                                          composition={assignment.composition}
                                          fileName={asset?.originalName || assignment.assetId}
                                        />
                                      ) : (
                                        <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">
                                          {asset?.originalName || assignment.assetId}: inquadratura non disponibile
                                        </p>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                              {assignments.length > visibleAssignments.length && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="mt-2"
                                  onClick={() => setCompositionPreviewLimit((count) => count + 24)}
                                >
                                  Mostra altre {Math.min(24, assignments.length - visibleAssignments.length)} inquadrature
                                </Button>
                              )}
                            </>
                          )}
                        </div>
                        <Badge variant="secondary">{item.copyCount || item.quantity || item.quantita || 0} stampe</Badge>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section>
                <div className="mb-3 flex items-center justify-between gap-3">
                  <h3 className="font-semibold text-stone-900">File originali</h3>
                  <span className="text-xs text-stone-500">Conservazione: 90 giorni dalla consegna</span>
                </div>
                <div className="rounded-xl border p-4">
                  <div className="flex flex-wrap items-center gap-4 text-sm">
                    <span className="flex items-center gap-2"><ImageIcon className="h-4 w-4" />{selectedOrder.assets?.length || selectedOrder.printShop?.assetCount || 0} JPG</span>
                    {selectedOrder.assets?.some((asset) => asset.qualityWarning) && (
                      <span className="flex items-center gap-2 text-amber-700"><AlertTriangle className="h-4 w-4" />Sono presenti avvisi qualità</span>
                    )}
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => downloadProtected(`/api/print-shop/admin/orders/${selectedOrder.id}/manifest?format=html`, `${selectedOrder.orderNumber || selectedOrder.id}.html`)}>
                      <Download className="mr-2 h-4 w-4" />Distinta HTML
                    </Button>
                    <Button variant="outline" onClick={() => downloadProtected(`/api/print-shop/admin/orders/${selectedOrder.id}/archive`, `${selectedOrder.orderNumber || selectedOrder.id}.zip`)}>
                      <FileArchive className="mr-2 h-4 w-4" />Originali ZIP
                    </Button>
                  </div>
                </div>
              </section>

              <section>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-semibold text-stone-900">Produzione laboratorio</h3>
                    <p className="text-xs text-stone-500">I file vengono trasferiti su Drive e collegati a questo ordine.</p>
                  </div>
                  <Button variant="outline" onClick={() => { setSelectedLabId(''); setLabDialogOpen(true); }}>
                    <Printer className="mr-2 h-4 w-4" />Prepara invio
                  </Button>
                </div>
                {shipmentsQuery.isLoading ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : shipments.length === 0 ? (
                  <div className="rounded-xl border border-dashed p-5 text-sm text-stone-500">Nessuna spedizione al laboratorio.</div>
                ) : (
                  <div className="space-y-2">
                    {shipments.map((shipment) => {
                      const transferData = shipment.transfer || shipment.pageTransfer;
                      const transferView = labTransferDisplay(transferData ? {
                        status: transferData.status,
                        total: transferData.total,
                        transferred: transferData.transferred,
                        lastError: shipment.transfer?.lastError || shipment.pageTransfer?.error,
                        failed: transferData.failed,
                      } : undefined);
                      const retryPending = !!retryQueuedAt[shipment.id];
                      const retryBusy = retryShipmentTransferMutation.isPending &&
                        retryShipmentTransferMutation.variables === shipment.id;
                      const canSend = shipment.transfer?.status === 'completed';
                      return (
                        <div key={shipment.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-sm">
                          <div className="min-w-0 flex-1">
                            <p className="font-medium">{shipment.labNome || 'Laboratorio da assegnare'}</p>
                            <p className="text-stone-500">{LAB_SHIPMENT_STATUS_LABELS[shipment.status]}</p>
                            <p className="mt-1 font-medium text-stone-800">
                              {retryPending ? 'Nuovo tentativo in attesa di avvio' : transferView.label}
                            </p>
                            {transferData && (
                              <div className="mt-2 max-w-md">
                                <div className="mb-1 flex items-center justify-between gap-3 text-xs text-stone-600">
                                  <span>{transferView.transferred} di {transferView.total} file trasferiti</span>
                                  <span>{transferView.percent}%</span>
                                </div>
                                <div
                                  role="progressbar"
                                  aria-label={`Avanzamento trasferimento per ${shipment.labNome || 'il laboratorio'}`}
                                  aria-valuemin={0}
                                  aria-valuemax={100}
                                  aria-valuenow={transferView.percent}
                                  className="h-2 overflow-hidden rounded-full bg-stone-200"
                                >
                                  <div
                                    className={`h-full rounded-full transition-[width] ${
                                      transferView.error ? 'bg-red-500' :
                                        transferView.percent === 100 ? 'bg-emerald-600' : 'bg-sky-600'
                                    }`}
                                    style={{ width: `${transferView.percent}%` }}
                                  />
                                </div>
                              </div>
                            )}
                            {transferView.error && (
                              <p className="mt-2 break-words text-xs text-red-700" role="alert">
                                Dettaglio: {transferView.error}
                              </p>
                            )}
                            <p className="mt-1 text-xs text-stone-500">Costo: {typeof shipment.costoImporto === 'number' ? new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(shipment.costoImporto) : 'da inserire'}</p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button size="sm" variant="outline" onClick={() => {
                              setSelectedShipmentId(shipment.id);
                              setSupplierCost(typeof shipment.costoImporto === 'number' ? String(shipment.costoImporto).replace('.', ',') : '');
                              setCostDialogOpen(true);
                            }}>
                              <WalletCards className="mr-2 h-4 w-4" />Costo
                            </Button>
                            {transferView.canRetry && (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={retryPending || retryBusy || retryShipmentTransferMutation.isPending}
                                onClick={() => retryShipmentTransferMutation.mutate(shipment.id)}
                              >
                                {retryBusy || retryPending
                                  ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                  : <RefreshCw className="mr-2 h-4 w-4" />}
                                {retryPending ? 'Tentativo in avvio' : 'Riprova trasferimento'}
                              </Button>
                            )}
                            {shipment.status === 'da_inviare' && (
                              <Button size="sm" disabled={!canSend || retryPending || sendShipmentMutation.isPending} onClick={() => sendShipmentMutation.mutate(shipment.id)}>
                                <Send className="mr-2 h-4 w-4" />Invia link
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className={STATUS_COLORS[selectedOrder.fulfillment?.status || 'submitted']}>
                    {statusLabel(selectedOrder.fulfillment?.status || 'submitted', selectedOrder.fulfillment?.method === 'shipping', !!selectedOrder.printShop?.adminAcceptance)}
                  </Badge>
                  <Button variant="outline" className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800" onClick={() => setDeleteDialogOpen(true)}>
                    <Trash2 className="mr-2 h-4 w-4" />Elimina dal pannello
                  </Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {availableNextStatuses.includes('ready_for_pickup') && (
                    <Button onClick={() => {
                      setNextStatus('ready_for_pickup');
                      setStatusDialogOpen(true);
                    }}>
                      <PackageCheck className="mr-2 h-4 w-4" />
                      {statusLabel('ready_for_pickup', selectedOrder.fulfillment?.method === 'shipping')}
                    </Button>
                  )}
                  {availableNextStatuses.length > 0 && (
                    <Button variant="outline" onClick={() => {
                      setNextStatus(availableNextStatuses[0]);
                      setStatusDialogOpen(true);
                    }}>
                      <PackageCheck className="mr-2 h-4 w-4" />Aggiorna stato
                    </Button>
                  )}
                  {canRecordOutsideDelivery && (
                    <Button
                      variant="outline"
                      onClick={() => setOutsideDeliveryDialogOpen(true)}
                    >
                      <CheckCircle2 className="mr-2 h-4 w-4" />
                      Registra consegna fuori piattaforma
                    </Button>
                  )}
                  {canCorrectOutsideDelivery && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        const currentNote = selectedOrder.fulfillment?.deliveryRecord?.note || '';
                        setDeliveryCorrectionId(crypto.randomUUID());
                        setDeliveryCorrectionReason('');
                        setCorrectedDeliveryNote(
                          currentNote.replace(/^Consegna già avvenuta fuori piattaforma:\s*/, ''),
                        );
                        setDeliveryCorrectionDialogOpen(true);
                      }}
                    >
                      Correggi dati consegna
                    </Button>
                  )}
                </div>
              </div>
              {selectedOrder.fulfillment?.deliveryRecord?.source === 'outside_platform' && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                  <p className="font-medium">
                    Consegna fuori piattaforma registrata il {formatDate(selectedOrder.fulfillment.deliveryRecord.recordedAt)}
                    {selectedOrder.fulfillment.deliveryRecord.recordedBy
                      ? ` da ${selectedOrder.fulfillment.deliveryRecord.recordedBy}`
                      : ''}
                    {selectedOrder.fulfillment.deliveryRecord.previousStatus
                      ? ` · stato precedente: ${statusLabel(selectedOrder.fulfillment.deliveryRecord.previousStatus, selectedOrder.fulfillment?.method === 'shipping')}`
                      : ''}
                  </p>
                  {selectedOrder.fulfillment.deliveryRecord.note && (
                    <p className="mt-1">{selectedOrder.fulfillment.deliveryRecord.note}</p>
                  )}
                  {!!selectedOrder.fulfillment.deliveryRecord.lastCorrectedAt && (
                    <p className="mt-1 text-xs">
                      Ultima rettifica il {formatDate(selectedOrder.fulfillment.deliveryRecord.lastCorrectedAt)}
                      {selectedOrder.fulfillment.deliveryRecord.lastCorrectedBy
                        ? ` da ${selectedOrder.fulfillment.deliveryRecord.lastCorrectedBy}`
                        : ''}
                    </p>
                  )}
                  {(selectedOrder.fulfillment.deliveryCorrections || []).length > 0 && (
                    <div className="mt-3 space-y-2 border-t border-amber-300 pt-2" data-testid="outside-delivery-corrections">
                      <p className="font-medium">Cronologia rettifiche</p>
                      {[...(selectedOrder.fulfillment.deliveryCorrections || [])].reverse().map((correction) => (
                        <div key={correction.correctionId || `${correction.correctedAt}-${correction.correctedBy}`} className="rounded-md bg-white/70 p-2">
                          <p className="text-xs">
                            {correction.correctedAt ? formatDate(correction.correctedAt) : 'Data non disponibile'}
                            {correction.correctedBy ? ` · ${correction.correctedBy}` : ''}
                          </p>
                          {correction.reason && <p className="mt-1">Motivo: {correction.reason}</p>}
                          {correction.previousDeliveryRecord?.note && (
                            <p className="mt-1 text-xs text-amber-900/80">
                              Dato precedente: {correction.previousDeliveryRecord.note}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Eliminare questo ordine dal pannello?</DialogTitle>
            <DialogDescription>
              {selectedOrder?.payment?.status === 'paid'
                ? 'L’ordine non sarà più visibile nella gestione operativa. Il pagamento e il record contabile verranno conservati per sicurezza e riconciliazione con PayPal.'
                : 'La bozza o l’ordine non pagato verrà annullato e le fotografie saranno avviate alla cancellazione.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)}>Annulla</Button>
            <Button variant="destructive" onClick={() => deleteOrderMutation.mutate()} disabled={deleteOrderMutation.isPending}>
              {deleteOrderMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
              Elimina dal pannello
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={statusDialogOpen} onOpenChange={setStatusDialogOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Aggiorna produzione</DialogTitle><DialogDescription>La modifica sarà visibile anche al cliente. Quando segni l’ordine pronto, il sistema tenta di inviare al cliente l’email di avviso per il ritiro o la spedizione.</DialogDescription></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2"><Label>Nuovo stato</Label><Select value={nextStatus} onValueChange={(value) => setNextStatus(value as FulfillmentStatus)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{availableNextStatuses.map((status) => <SelectItem key={status} value={status}>{statusLabel(status, selectedOrder?.fulfillment?.method === 'shipping')}</SelectItem>)}</SelectContent></Select></div>
            <div className="space-y-2"><Label htmlFor="print-status-note">Nota interna</Label><Textarea id="print-status-note" value={statusNote} onChange={(event) => setStatusNote(event.target.value)} placeholder="Facoltativa" /></div>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setStatusDialogOpen(false)}>Annulla</Button><Button onClick={() => statusMutation.mutate()} disabled={statusMutation.isPending}>{statusMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-2 h-4 w-4" />}Salva stato</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={outsideDeliveryDialogOpen} onOpenChange={(open) => {
        setOutsideDeliveryDialogOpen(open);
        if (!open) {
          setOutsideDeliveryNote('');
          setOutsideDeliveryNotifyCustomer(false);
        }
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Registrare una consegna già avvenuta?</DialogTitle>
            <DialogDescription>
              Questa azione segna l’ordine come consegnato senza richiedere o simulare foto,
              invio al laboratorio, stampa o spedizione tramite lo shop. La modifica è riservata
              agli ordini con pagamento confermato e non può essere annullata da qui.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="print-outside-delivery-note">Nota sulla consegna fuori piattaforma</Label>
              <Textarea
                id="print-outside-delivery-note"
                value={outsideDeliveryNote}
                onChange={(event) => setOutsideDeliveryNote(event.target.value)}
                placeholder="Indica quando e come è avvenuta la consegna"
                maxLength={500}
                required
              />
            </div>
            <label className="flex items-start gap-3 rounded-lg border p-3 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={outsideDeliveryNotifyCustomer}
                onChange={(event) => setOutsideDeliveryNotifyCustomer(event.target.checked)}
              />
              <span>
                Invia al cliente l’email di consegna
                <span className="mt-1 block text-stone-500">
                  Lascia deselezionato se il cliente è già stato avvisato.
                </span>
              </span>
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => {
              setOutsideDeliveryDialogOpen(false);
              setOutsideDeliveryNote('');
              setOutsideDeliveryNotifyCustomer(false);
            }}>
              Annulla
            </Button>
            <Button
              onClick={() => outsideDeliveryMutation.mutate()}
              disabled={!outsideDeliveryNote.trim() || outsideDeliveryMutation.isPending}
            >
              {outsideDeliveryMutation.isPending
                ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                : <CheckCircle2 className="mr-2 h-4 w-4" />}
              Conferma consegna avvenuta
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deliveryCorrectionDialogOpen} onOpenChange={(open) => {
        setDeliveryCorrectionDialogOpen(open);
        if (!open) {
          setDeliveryCorrectionId('');
          setDeliveryCorrectionReason('');
          setCorrectedDeliveryNote('');
        }
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Correggere i dati della consegna?</DialogTitle>
            <DialogDescription>
              La rettifica aggiunge una voce di audit e conserva i dati precedenti. Non cambia pagamento,
              stato di produzione o data di consegna e non invia email al cliente.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="print-delivery-correction-reason">Motivo della rettifica</Label>
              <Textarea
                id="print-delivery-correction-reason"
                data-testid="input-delivery-correction-reason"
                value={deliveryCorrectionReason}
                onChange={(event) => setDeliveryCorrectionReason(event.target.value)}
                placeholder="Spiega perché i dati registrati erano errati"
                maxLength={500}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="print-delivery-correction-note">Dati corretti della consegna</Label>
              <Textarea
                id="print-delivery-correction-note"
                data-testid="input-delivery-correction-note"
                value={correctedDeliveryNote}
                onChange={(event) => setCorrectedDeliveryNote(event.target.value)}
                placeholder="Indica i dati corretti"
                maxLength={500}
                required
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeliveryCorrectionDialogOpen(false)}>
              Annulla
            </Button>
            <Button
              data-testid="button-confirm-delivery-correction"
              onClick={() => deliveryCorrectionMutation.mutate()}
              disabled={
                !deliveryCorrectionReason.trim() ||
                !correctedDeliveryNote.trim() ||
                deliveryCorrectionMutation.isPending
              }
            >
              {deliveryCorrectionMutation.isPending
                ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                : <CheckCircle2 className="mr-2 h-4 w-4" />}
              Salva rettifica
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={labDialogOpen} onOpenChange={setLabDialogOpen}>
        <DialogContent onCloseAutoFocus={(event) => {
          if (!paymentHandoff.current) return;
          event.preventDefault();
          paymentHandoff.current = false;
          paymentPanelRef.current?.openPaymentAction();
        }}>
          <DialogHeader><DialogTitle>Prepara il laboratorio</DialogTitle><DialogDescription>Gli originali e la distinta verranno copiati nella cartella Drive della spedizione.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label>Laboratorio con DPA firmato</Label><Select value={selectedLabId} onValueChange={setSelectedLabId} disabled={eligibleLabs.length === 0}><SelectTrigger><SelectValue placeholder={eligibleLabs.length ? 'Seleziona laboratorio' : 'Nessun laboratorio abilitato'} /></SelectTrigger><SelectContent>{eligibleLabs.map((lab) => <SelectItem key={lab.id} value={lab.id}>{lab.nome}</SelectItem>)}</SelectContent></Select></div>
          {blockedLabsCount > 0 && <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><AlertTriangle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" /><p>{blockedLabsCount} {blockedLabsCount === 1 ? 'laboratorio è escluso' : 'laboratori sono esclusi'} perché l’accordo DPA non risulta firmato. Aggiorna l’anagrafica Laboratori per abilitarlo.</p></div>}
          {!['paid', 'deferred'].includes(selectedOrder?.payment?.status || '') && <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="lab-payment-required">
            {nextPaymentStep?.explanation || 'Carica il dettaglio per verificare i requisiti di pagamento.'}
            {nextPaymentStep?.action && <Button variant="outline" className="mt-3" data-testid="button-open-print-payment" onClick={() => {
              paymentHandoff.current = true;
              setLabDialogOpen(false);
            }}>Vai all’azione di pagamento</Button>}
          </div>}
          <DialogFooter><Button variant="outline" onClick={() => setLabDialogOpen(false)}>Annulla</Button><Button onClick={() => labMutation.mutate()} disabled={!selectedLabEligible || labMutation.isPending || !['paid', 'deferred'].includes(selectedOrder?.payment?.status || '')}>{labMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Printer className="mr-2 h-4 w-4" />}Prepara trasferimento</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={costDialogOpen} onOpenChange={setCostDialogOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Costo del laboratorio</DialogTitle><DialogDescription>Il costo fornitore aggiorna automaticamente il margine stimato dell'ordine.</DialogDescription></DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="print-supplier-cost">Importo in euro</Label>
            <Input id="print-supplier-cost" inputMode="decimal" value={supplierCost} onChange={(event) => setSupplierCost(event.target.value)} placeholder="0,00" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCostDialogOpen(false)}>Annulla</Button>
            <Button onClick={() => supplierCostMutation.mutate()} disabled={!supplierCost.trim() || supplierCostMutation.isPending}>
              {supplierCostMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Salva costo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
