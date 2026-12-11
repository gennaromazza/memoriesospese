/**
 * LABORATORIO / STAMPA - Types & Interfaces
 * Anagrafica laboratori di stampa + tracce operative di consegna file (spedizioni)
 *
 * Traccia operativa INDIPENDENTE dal sistema gallerie:
 * - i file vivono su Google Drive (cartella dedicata, separata dai backup e dalle gallerie)
 * - sono transitori: auto-eliminati dopo la scadenza configurabile
 */

import { Timestamp } from 'firebase/firestore';
import type { LabMockupCatalog } from './mockup-workflow';

/**
 * Laboratorio di stampa salvato in anagrafica
 */
export interface Lab {
  id: string;
  nome: string;
  email: string;
  /** Catalogo mockup configurato per il laboratorio, se presente. */
  mockupCatalog?: LabMockupCatalog;
  telefono?: string;
  note?: string;
  /** Stato del contratto da responsabile del trattamento (GDPR art. 28). */
  dataProcessingAgreementStatus?: 'pending' | 'signed';
  dataProcessingAgreementSignedAt?: Timestamp;
  dataProcessingAgreementReference?: string;
  attivo: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface InsertLab {
  nome: string;
  email: string;
  telefono?: string;
  note?: string;
  dataProcessingAgreementStatus?: 'pending' | 'signed';
  dataProcessingAgreementSignedAt?: Timestamp;
  dataProcessingAgreementReference?: string;
}

export interface UpdateLab {
  nome?: string;
  email?: string;
  telefono?: string;
  note?: string;
  attivo?: boolean;
  dataProcessingAgreementStatus?: 'pending' | 'signed';
  dataProcessingAgreementSignedAt?: Timestamp | null;
  dataProcessingAgreementReference?: string | null;
}

export interface LabCostReportEntry {
  jobId: string;
  jobNome: string;
  costoId: string;
  descrizione: string;
  importo: number;
  data?: Timestamp | Date | string | {
    seconds?: number;
    _seconds?: number;
    nanoseconds?: number;
    _nanoseconds?: number;
  };
}

export interface LabCostReportGroup {
  labId: string;
  labNome: string;
  attivo: boolean | null;
  totale: number;
  numeroCosti: number;
  costi: LabCostReportEntry[];
}

export interface LabCostsReport {
  laboratori: LabCostReportGroup[];
  senzaLaboratorio: {
    totale: number;
    numeroCosti: number;
  };
}

export type StatoCostoLaboratorio = 'stima' | 'consuntivo';

export interface LabStatementJobCost {
  jobId: string;
  jobNome: string;
  costoId: string;
  descrizione: string;
  importo: number;
  stato: StatoCostoLaboratorio;
  data: Timestamp;
}

export interface LabSupplierCharge {
  costoId: string;
  descrizione: string;
  importo: number;
  stato: StatoCostoLaboratorio;
  data: Timestamp;
}

/** Un conteggio del laboratorio, distinto dai singoli pagamenti in cassa. */
export interface LabSupplierStatement {
  id: string;
  labId: string;
  labNome: string;
  nome: string;
  saldoResiduo: number;
  /** Charges that have no explicit Job association. They remain studio expenses. */
  costi?: LabSupplierCharge[];
  /** Charges explicitly associated with Jobs. */
  lavori: LabStatementJobCost[];
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface LabSupplierStatementFE extends Omit<LabSupplierStatement, 'createdAt' | 'updatedAt' | 'lavori' | 'costi'> {
  createdAt: Date;
  updatedAt: Date;
  lavori: Array<Omit<LabStatementJobCost, 'data'> & { data: Date }>;
  costi?: Array<Omit<LabSupplierCharge, 'data'> & { data: Date }>;
}

/**
 * Stati della spedizione al laboratorio (traccia operativa, NON stato commerciale del job)
 */
export type LabShipmentStatus =
  | 'da_inviare'   // file caricati, link non ancora inviato
  | 'inviato'      // link inviato al laboratorio
  | 'in_stampa'    // laboratorio sta stampando
  | 'ricevuto'     // stampe ricevute
  | 'scaduto';     // file auto-eliminati da Drive dopo scadenza

/**
 * Metadati di un singolo file caricato su Drive per la spedizione
 */
export interface LabShipmentFile {
  driveFileId: string;
  name: string;
  size: number;          // byte
  /** Per spedizioni shop collega il file all'asset privato dell'ordine. */
  assetId?: string;
  /** Distinta HTML oppure originale JPG; assente sui documenti legacy. */
  kind?: 'manifest' | 'original' | 'note_attachment' | 'supplemental' | 'other';
  mimeType?: string;
  /** Sorgente esatta dell’originale fotolibro per rilevare sostituzioni nella stessa versione. */
  sourceStoragePath?: string;
  sourcePageId?: string;
  sourcePageNumber?: number;
  webViewLink?: string;  // link diretto al file (opzionale, lo share è a livello cartella)
  uploadedAt: Timestamp;
}

export interface ObsoletePhotobookPageFile {
  driveFileId: string;
  name: string;
  pageNumber?: number;
  sourceStoragePath?: string;
}

export interface MissingPhotobookPageFile {
  pageNumber: number;
  name: string;
  storagePath: string;
}

/** Copia storica di una nota con foto scelta per il laboratorio. */
export interface LabShipmentJobPhotoNoteSnapshot {
  sourceNoteId: string;
  note: string;
  sourceImageUrl?: string;
  sourceStoragePath?: string;
  driveFileId?: string;
  driveFileName?: string;
}

/**
 * Istruzioni congelate al momento della creazione della spedizione.
 * Non vengono mai rilette o riscritte sul job originale.
 */
export interface LabShipmentJobNotesSnapshot {
  jobId: string;
  generalNote?: string;
  photoNotes: LabShipmentJobPhotoNoteSnapshot[];
  capturedAt: Timestamp;
  capturedBy?: string;
}

/** Copia dei dati operativi dell'ordine walk-in al momento della creazione dell'invio. */
export interface LabShipmentWalkInOrderSnapshot {
  orderId: string;
  orderTitle: string;
  customerName: string;
  orderDescription: string;
  products: Array<{
    name: string;
    quantity: number;
    isCustom?: boolean;
    detail?: string;
    components?: Array<{ name: string; quantity: number }>;
  }>;
  capturedAt: Timestamp;
}

/**
 * Stato del trasferimento pagine fotolibro → Drive eseguito in background
 * sul server (fotolibri grandi: la copia può durare minuti).
 * - running: in corso (heartbeat aggiornato ad ogni pagina)
 * - completed: tutte le pagine trasferite
 * - partial: concluso ma con alcune pagine fallite (retry idempotente)
 * - failed: errore fatale prima/durante il ciclo
 */
export type LabShipmentPageTransferStatus = 'running' | 'completed' | 'partial' | 'failed';

export interface LabShipmentPageTransfer {
  /** Reserved before upload; reused after an ambiguous Drive response. */
  uploadIds?: Record<string, { id: string; storagePath: string }>;
  phase?: 'copying' | 'verifying' | 'instructions' | null;
  currentPageNumber?: number | null;
  instructionsError?: string | null;
  status: LabShipmentPageTransferStatus;
  total: number;
  transferred: number;
  skipped: number;
  failed: Array<{ pageNumber: number; error: string }>;
  error?: string;
  startedAt?: Timestamp;
  finishedAt?: Timestamp | null;
  heartbeatAt?: Timestamp;
}

/** Trasferimento generico Storage → Drive, usato dagli ordini print_shop. */
export interface LabShipmentTransfer {
  status: 'pending' | 'running' | 'completed' | 'partial' | 'failed';
  total: number;
  transferred: number;
  failed: Array<{ assetId?: string; error: string }>;
  lastError?: string;
  startedAt?: Timestamp;
  finishedAt?: Timestamp;
  heartbeatAt?: Timestamp;
}

export interface LabShipmentSendState {
  status: 'sending' | 'sent' | 'failed';
  claimToken?: string;
  attempts: number;
  attemptedAt: Timestamp;
  sentAt?: Timestamp;
  failedAt?: Timestamp;
  lastError?: string;
  /** L'email è partita, ma lo stato ordine non è stato regredito dopo un cambio concorrente. */
  orderAdvanceSkipped?: boolean;
}

/**
 * Spedizione di file di stampa verso un laboratorio, collegata a un job.
 * Collezione Firestore: labShipments
 */
export interface LabShipment {
  /** Riferimento alla copia immutabile del mockup approvato dallo studio. */
  mockupSnapshot?: { version: number; revision: number; packageVersion?: number; materialFileNames?: string[]; photobookId: string; labId: string; modelName: string; confirmedAt: string; driveFileId: string };
  mockupTransfer?: { status: 'uploading' | 'attached' | 'needs_review'; revision: number; claim: string };
  mockupDispatching?: boolean;
  id: string;
  /** Legacy/job e fotolibri usano jobId; lo shop usa orderId. */
  jobId?: string;
  orderId?: string;
  orderNumber?: string;
  sourceType?: 'job' | 'photobook' | 'print_shop' | 'walk_in';

  // Laboratorio destinatario (snapshot denormalizzato per storico)
  labId?: string;
  labNome?: string;
  labEmail?: string;

  descrizione?: string;
  /** Testo modificabile destinato esclusivamente al laboratorio. */
  labNote?: string;
  /** Snapshot delle note del job scelte per questa singola spedizione. */
  jobNotesSnapshot?: LabShipmentJobNotesSnapshot;
  /** Snapshot operativo dell'ordine walk-in; non contiene dati di pagamento o contatto. */
  walkInOrderSnapshot?: LabShipmentWalkInOrderSnapshot;

  // File su Google Drive
  files: LabShipmentFile[];
  driveFolderId?: string;   // sottocartella dedicata alla spedizione
  shareableLink?: string;   // URL Drive; nello shop richiede l'account nominativo del lab
  /** Permission Drive nominativa usata dallo shop (mai `anyone`). */
  drivePermissionId?: string;
  drivePermissionEmail?: string;
  drivePermissionRevokedAt?: Timestamp;

  // Stato e tempistiche
  status: LabShipmentStatus;
  sentAt?: Timestamp;        // quando il link è stato inviato al lab
  /** Conferma dello studio di un invio esterno; non implica una data o scadenza automatica. */
  manualDispatch?: {
    source: 'studio_confirmation';
    recordedAt?: Timestamp;
    actualSentAt?: Timestamp | null;
    filesManagedManually: boolean;
    emailSentManually: boolean;
    driveInventoryReconciliation?: string;
    note?: string;
  };
  expiryDays: number;        // giorni prima dell'auto-eliminazione (default 20)
  expiresAt?: Timestamp;     // calcolato al momento dell'invio (sentAt + expiryDays)
  deletedFromDrive?: boolean; // true dopo l'auto-eliminazione dei file
  expiryDeletionLastAttemptAt?: Timestamp;
  expiryDeletionLastError?: string;
  sendState?: LabShipmentSendState;

  // Costo laboratorio collegato al job (tipo 'fornitore')
  costoId?: string;
  costoImporto?: number;

  // Trasferimento pagine fotolibro in background (solo spedizioni da fotolibro)
  pageTransfer?: LabShipmentPageTransfer;
  drivePageVerification?: { status: 'verified' | 'failed'; error?: string };
  photobookPageCleanup?: {
    id: string;
    status: 'running' | 'completed' | 'needs_review';
    archiveFolderId?: string;
    obsoleteFileIds?: string[];
    archivedFileIds?: string[];
    error?: string;
    instructionsUpdated?: boolean;
    startedAt?: Timestamp;
    finishedAt?: Timestamp;
  };
  archivedPhotobookPages?: Array<LabShipmentFile & {
    archivedAt: Timestamp;
    archivedBy?: string;
    archiveFolderId: string;
  }>;
  obsoletePhotobookPages?: ObsoletePhotobookPageFile[];
  missingPhotobookPages?: MissingPhotobookPageFile[];
  /** Fotolibro di origine, quando sourceType='photobook'. */
  photobookId?: string;
  /** Version of the pages copied to this shipment (legacy shipments may omit it). */
  photobookVersion?: number;
  /** Transport failed after invocation; studio must check delivery before retry. */
  photobookDispatchUncertain?: boolean;
  /** Server-derived recovery eligibility; mutations recheck transactionally. */
  photobookRecovery?: {
    pageTransferAbandoned: boolean;
    dispatchAbandoned: boolean;
    pageCleanupAbandoned: boolean;
  };
  transfer?: LabShipmentTransfer;

  createdAt: Timestamp;
  updatedAt: Timestamp;
  createdBy?: string;
}

export interface InsertLabShipment {
  jobId?: string;
  orderId?: string;
  sourceType?: 'job' | 'photobook' | 'print_shop' | 'walk_in';
  descrizione?: string;
  labNote?: string;
  labId?: string;
  expiryDays?: number;
}

export interface UpdateLabShipment {
  descrizione?: string;
  labNote?: string;
  labId?: string;
  status?: LabShipmentStatus;
  expiryDays?: number;
}

export const LAB_SHIPMENT_DEFAULT_EXPIRY_DAYS = 20;

export const LAB_SHIPMENT_STATUS_LABELS: Record<LabShipmentStatus, string> = {
  da_inviare: 'Da inviare',
  inviato: 'Inviato',
  in_stampa: 'In stampa',
  ricevuto: 'Ricevuto',
  scaduto: 'Scaduto',
};
