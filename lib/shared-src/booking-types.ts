/**
 * TypeScript Types per Modulo Booking
 * Collections Firestore: products, booking_campaigns, bookings, orders, photo_selections
 */

import { Timestamp } from 'firebase/firestore';
import { WorkflowState } from './schema';
import type { BookingStato } from './states';

/**
 * PRODUCTS - Catalogo prodotti fotografici
 */

/**
 * BUNDLE ITEM - Singolo prodotto contenuto in un bundle
 */
export interface BundleItem {
  prodottoId: string;        // ID prodotto figlio
  prodottoNome: string;      // Nome prodotto (snapshot per visualizzazione)
  prodottoCategoria?: string; // Categoria prodotto (snapshot)
  quantita: number;          // Quantità (es. 2x Stampe)
  numeroFoto: number;        // Numero foto assegnabili a questo prodotto nel bundle
}

export interface Product {
  id: string;
  nome: string;
  descrizione: string;
  prezzo: number; // Prezzo base in euro
  sconto: number; // Sconto in percentuale (0-100)
  prezzoFinale: number; // Calcolato automaticamente
  /** Costo unitario gestionale, idratato solo per l'area admin e salvato separatamente. */
  costoUnitario?: number;
  numeroFoto: number; // Numero foto incluse nel prodotto (es. 20 per album)
  pesoGrammi?: number; // Peso di un esemplare in grammi, per la spedizione dello shop (0 o assente = non indicato)
  categoria: string; // Riferimento a ProductCategory.value
  attivo: boolean;
  immagini: string[]; // Array URLs immagini prodotto da Firebase Storage
  displayOrder?: number; // Ordine di visualizzazione (opzionale per backward compatibility)
  // Bundle fields
  isBundle?: boolean; // true = questo prodotto è un bundle contenente altri prodotti
  bundleItems?: BundleItem[]; // Prodotti contenuti nel bundle (solo se isBundle = true)
  fotoCondivise?: boolean; // true = gli altri prodotti usano la galleria di un prodotto sorgente
  prodottoSorgenteFotoId?: string; // ID del prodotto incluso che definisce la galleria condivisa
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface InsertProduct {
  nome: string;
  descrizione: string;
  prezzo: number;
  sconto: number;
  numeroFoto: number;
  /** Costo gestionale opzionale: non va scritto nel documento pubblico `products`. */
  costoUnitario?: number;
  pesoGrammi?: number; // Peso di un esemplare in grammi, per la spedizione dello shop
  categoria: string; // Riferimento a ProductCategory.value
  attivo: boolean;
  immagini?: string[]; // Opzionale in fase di creazione
  // Bundle fields
  isBundle?: boolean;
  bundleItems?: BundleItem[];
  fotoCondivise?: boolean;
  prodottoSorgenteFotoId?: string;
}

/**
 * PRODUCT CATEGORIES - Categorie prodotti dinamiche
 */
export interface ProductCategory {
  id: string;
  nome: string; // Nome visualizzato (es. "Album Fotografico")
  value: string; // Valore tecnico univoco (es. "album")
  attivo: boolean;
  displayOrder: number; // Ordine di visualizzazione nei dropdown
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface InsertProductCategory {
  nome: string;
  value: string;
  attivo: boolean;
  displayOrder: number;
}

export const DEFAULT_PRODUCT_CATEGORIES: InsertProductCategory[] = [
  {
    nome: 'Album Fotografico',
    value: 'album',
    displayOrder: 1,
    attivo: true
  },
  {
    nome: 'Stampe',
    value: 'stampe',
    displayOrder: 2,
    attivo: true
  },
  {
    nome: 'File Digitali',
    value: 'digitale',
    displayOrder: 3,
    attivo: true
  },
  {
    nome: 'Video/Montaggio',
    value: 'video',
    displayOrder: 4,
    attivo: true
  },
  {
    nome: 'Pacchetto Completo',
    value: 'pacchetto',
    displayOrder: 5,
    attivo: true
  }
];

/**
 * BOOKING CAMPAIGNS - Campagne di prenotazione stagionali
 */
export interface BookingCampaign {
  id: string;
  nome: string; // es. "Shooting Natalizio 2025"
  code: string; // es. "ABC123XY" - 8 char alphanumeric per URL /prenota/[code]
  descrizione: string;
  
  // Date validità - Firestore Timestamp, convertite in Date nel frontend
  dataInizio: Timestamp;
  dataFine: Timestamp;
  
  // Anticipo slider homepage (opzionale)
  giorniAnticipoSlider?: number; // Giorni prima di dataInizio in cui lo slider appare in homepage (default: 0)
  bloccaPrenotazioniPrimaInizio?: boolean; // Se true, blocca prenotazioni prima di dataInizio anche se slider visibile (default: false)
  
  // Tema associato (null se nessun tema)
  temaStagionale: string | null; // 'natale' | 'carnevale' | 'san-valentino' | 'pasqua' | 'halloween' | null
  
  // Orari lavorativi
  orarioApertura: string; // es. "09:00"
  orarioPausaInizio: string; // es. "13:00"
  orarioPausaFine: string; // es. "14:30"
  orarioChiusura: string; // es. "19:00"
  
  // Durata shooting (in minuti)
  durataShootingMinuti: number; // es. 120 per 2 ore
  
  // Giorni esclusi dalla prenotazione (0=Domenica, 1=Lunedì, ..., 6=Sabato)
  excludedDays?: number[]; // es. [0] per escludere la domenica
  
  // Prodotti disponibili per questa campagna
  prodottiDisponibili: string[]; // Array di productId

  // Impostazioni pagamento (opzionali nei documenti legacy).
  // Se assenti: approvazione richiesta e nessun acconto.
  richiedeApprovazione?: boolean;
  richiedeAcconto?: boolean;
  accontoImportoCentesimi?: number | null;
  emailRecuperoAcconto?: boolean;
  emailPromemoriaAcconto?: boolean; // Promemoria a 30 e 50 minuti dopo l’approvazione, attivi salvo disattivazione.
  recuperoAccontoAttivatoIl?: Timestamp;
  
  // Immagini personalizzate (opzionali)
  immagineSlider?: string; // URL immagine per slider homepage (opzionale)
  immaginePaginaBooking?: string; // URL immagine hero pagina booking pubblica (per preview WhatsApp/social)
  
  attiva: boolean; // Femminile: "campagna attiva"
  createdAt: Timestamp;
}

// Frontend representation - Date oggetti convertiti da Timestamp
export interface BookingCampaignFE extends Omit<BookingCampaign, 'dataInizio' | 'dataFine' | 'createdAt'> {
  dataInizio: Date;
  dataFine: Date;
  createdAt: Date;
}

/**
 * BOOKINGS - Prenotazioni clienti
 */
export interface BookingDepositPaymentRequest {
  status: 'pending' | 'expired' | 'paid';
  amountCents: number;
  currency: 'EUR';
  requestedAt: Timestamp;
  expiresAt: Timestamp;
  expiredAt?: Timestamp;
  paidAt?: Timestamp;
  approvedBy?: string;
  emailStatus?: 'pending' | 'sending' | 'sent' | 'failed' | 'unknown';
}
export interface BookingDepositPayment {
  provider: 'paypal' | 'in_person';
  status: 'paid' | 'paid_action_required';
  amountCents: number;
  currency: 'EUR';
  paypalOrderId?: string;
  paypalCaptureId?: string;
  receiptId?: string;
  method?: 'contante' | 'carta' | 'bonifico';
  paypalFeeCents?: number;
  netCents?: number;
  paidAt: Timestamp;
}

export interface BookingDepositWaiver {
  reason: 'admin_status_confirmation';
  waivedBy: string;
  waivedAt: Timestamp;
  originalRequest?: BookingDepositPaymentRequest;
}

export interface Booking {
  id: string;
  campaignId: string; // Riferimento a booking_campaigns
  
  // Collegamenti
  clienteId?: string; // NUOVO: Riferimento a collection clienti (opzionale per backward compatibility)
  
  // Dati cliente
  cliente: {
    nome: string;
    cognome: string;
    email: string;
    whatsapp: string;
  };
  
  // Slot prenotato
  dataShootingInizio: Timestamp; // es. 2025-12-15 10:00
  dataShootingFine: Timestamp; // es. 2025-12-15 12:00
  
  // Prodotto scelto (opzionale)
  prodottoId?: string; // null se "da decidere in sede"
  prodottoNome?: string; // Snapshot nome prodotto
  bundleItems?: BundleItemSnapshot[]; // Snapshot dei componenti del bundle scelto
  
  // Note cliente
  note: string;
  
  // Gift card usata per pagare la prenotazione (collegata alla vendita della card)
  giftCard?: { code: string; typeName: string; title: string };
  
  // Note admin (appunti interni dello studio)
  noteAdmin?: string;
  
  // Stato prenotazione
  stato: BookingStato;
  
  // Stato workflow operativo (gestione commesse)
  statoWorkflow?: WorkflowState; // Stato nel workflow operativo
  
  // Tracking email/calendar
  emailRicevutaInviata: boolean; // Email "Prenotazione Ricevuta" (automatica dopo creazione)
  emailConfermataInviata: boolean; // Email "Prenotazione Confermata" (dopo approvazione admin)
  emailAdminInviata?: boolean; // Email notifica admin (automatica dopo creazione)
  reminderEmailSent?: boolean; // Email reminder inviata (es. promemoria 24h prima)
  googleCalendarEventId?: string; // ID evento creato su Google Calendar
  calendarSyncWarning?: 'unlinked' | 'missing' | 'mismatch' | null;
  
  // Tracking visualizzazione admin
  dataVisualizzazione?: Timestamp; // Timestamp prima volta che admin vede prenotazione
  
  // Prenotazione manuale (walk-in)
  isManual?: boolean; // true se creata da admin, false/undefined se da form pubblico
  createdByAdmin?: string; // Email admin che ha creato prenotazione manuale
  
  // Multi-prodotto (per prenotazioni manuali con ordine integrato)
  prodotti?: OrderItem[]; // Array prodotti selezionati (opzionale)
  
  // Pagamento (per prenotazioni manuali con acconto/saldo)
  totale?: number; // Totale ordine in euro
  acconto?: number; // Acconto pagato in euro
  depositPaymentRequest?: BookingDepositPaymentRequest;
  depositPayment?: BookingDepositPayment;
  depositWaiver?: BookingDepositWaiver;
  paymentReviewRequired?: boolean;
  saldo?: number; // Saldo residuo (totale - acconto)
  metodoPagamento?: 'contante' | 'carta' | 'bonifico' | 'paypal' | 'altro'; // Metodo pagamento acconto
  transactions?: Transaction[]; // Storico transazioni (centralizzato con ordini)
  
  createdAt: Timestamp;
  updatedAt: Timestamp;
  confermataDa?: string; // UID admin che ha confermato
  confermatail?: Timestamp;
}

export interface InsertBooking {
  campaignId: string;
  cliente: {
    nome: string;
    cognome: string;
    email: string;
    whatsapp: string;
  };
  dataShootingInizio: Date;
  dataShootingFine: Date;
  prodottoId?: string;
  prodottoNome?: string;
  bundleItems?: BundleItemSnapshot[];
  prodotti?: OrderItem[]; // Multi-prodotto per prenotazioni manuali
  note: string;
  isManual?: boolean; // Flag per prenotazioni manuali (walk-in)
  createdByAdmin?: string; // Email admin per prenotazioni manuali
  // Pagamento (per prenotazioni manuali)
  totale?: number;
  acconto?: number;
  metodoPagamento?: 'contante' | 'carta' | 'bonifico' | 'paypal' | 'altro';
}

/**
 * Bundle Item - Prodotto incluso in un bundle
 */
export interface BundleItemSnapshot {
  prodottoId?: string;
  prodottoNome: string;
  quantita: number;
  numeroFoto: number;
}

/**
 * ORDER ITEM - Singolo prodotto in un ordine
 */
export interface OrderItem {
  prodottoId: string; // Per prodotti custom inizia con "custom_"
  prodottoNome: string; // Snapshot nome al momento ordine
  prodottoPrezzo: number; // Snapshot prezzo al momento ordine
  prodottoNumeroFoto: number; // Snapshot numero foto
  quantita: number; // Default 1
  isCustom?: boolean; // true se prodotto personalizzato (non da catalogo)
  isBundle?: boolean; // true se è un bundle (pacchetto di più prodotti)
  bundleItems?: BundleItemSnapshot[]; // Prodotti inclusi nel bundle con snapshot
  fotoCondivise?: boolean;
  prodottoSorgenteFotoId?: string;
}

/**
 * TRANSACTION - Singola transazione di pagamento (acconto o saldo)
 */
export interface Transaction {
  tipo: 'acconto' | 'saldo';
  importo: number; // Importo pagato in euro
  metodo: 'contante' | 'carta' | 'bonifico' | 'paypal';
  data: Timestamp;
  note?: string; // Note opzionali (es. "Primo acconto", "Bonifico IBAN: IT...")
  emailInviata: boolean; // Flag per tracking notifica email cliente
  providerTransactionId?: string;
  paypalOrderId?: string;
  paypalFeeCents?: number;
  source?: 'booking_paypal_deposit';
  bookingId?: string;
  originalAmountCents?: number;
  cashMovementId?: string;
}

/**
 * ORDERS - Ordini collegati a gallerie
 */
export interface Order {
  id: string;
  
  // Collegamenti
  clienteId?: string; // NUOVO: Riferimento a collection clienti (opzionale per backward compatibility)
  bookingId?: string; // Opzionale - collegamento a prenotazione
  galleryId?: string; // Opzionale - collegamento a galleria (può essere null se ordine standalone)
  
  // Data servizio (per previsioni incasso e financial dashboard)
  dataServizio?: Timestamp; // Data servizio fotografico (copiata da booking.dataShootingInizio)
  
  // Dati cliente (snapshot per email notifications)
  nomeCliente?: string; // Nome completo cliente
  emailCliente?: string; // Email cliente per notifiche
  whatsappCliente?: string; // WhatsApp cliente
  
  // Prodotti (array embedded - supporta multipli prodotti)
  prodotti: OrderItem[];
  
  // Prezzi
  totale: number; // Somma (prodotto.prezzo * quantita) per tutti prodotti - sconto
  sconto?: number; // Sconto in euro applicato all'ordine (opzionale)
  acconto: number; // Somma totale acconti (kept in sync con sum(transactions.filter(t => t.tipo === 'acconto')))
  saldo: number; // Auto-calcolato: totale - acconto
  
  // Storico pagamenti (NEW: supporta acconti multipli + saldo)
  transactions: Transaction[]; // Array di tutte le transazioni (acconti + saldo)
  
  // Legacy fields (mantenuti per backward compatibility - deprecati)
  metodoPagamentoAcconto?: 'contante' | 'carta' | 'bonifico' | 'paypal';
  dataAcconto?: Timestamp;
  metodoPagamentoSaldo?: 'contante' | 'carta' | 'bonifico' | 'paypal';
  dataSaldo?: Timestamp;
  
  // Stato
  stato: 'bozza' | 'in_lavorazione' | 'completato' | 'annullato';
  
  // Stato workflow operativo (gestione commesse) - sincronizzato con booking
  statoWorkflow?: WorkflowState; // Stato nel workflow operativo
  
  // Notifiche
  emailSaldoInviata: boolean;
  
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface InsertOrder {
  bookingId?: string;
  galleryId?: string; // Opzionale
  jobId?: string; // Opzionale - per auto-link ordine a job
  nomeCliente: string;
  emailCliente: string;
  whatsappCliente?: string;
  prodotti: OrderItem[]; // Array di prodotti (almeno 1)
  sconto?: number; // Sconto in euro applicato all'ordine (opzionale)
  acconto: number; // Totale calcolato automaticamente dalla somma prodotti
  note?: string;
  stato?: 'bozza' | 'in_lavorazione' | 'completato' | 'annullato';
  metodoPagamentoAcconto?: 'contante' | 'carta' | 'bonifico' | 'paypal';
}

/**
 * PHOTO SELECTIONS - Foto selezionate da clienti
 */
export interface PhotoSelection {
  id: string;
  
  // Collegamenti
  galleryId: string; // Galleria di appartenenza
  orderId?: string; // Opzionale - collegamento a ordine specifico
  
  // Bundle product assignment (per distribuzione foto nei bundle)
  bundleProductId?: string; // ID del prodotto nel bundle a cui è assegnata la foto
  bundleProductName?: string; // Nome prodotto bundle (per display)
  
  // Foto selezionata
  photoId: string; // ID documento in collection photos
  photoName: string; // Nome file per export Lightroom
  photoUrl: string; // URL per preview admin
  
  // Chi ha selezionato (se tracciato)
  selectedBy?: string; // UID utente o "guest"
  selectedByName?: string;
  
  selectedAt: Timestamp;
}

export interface InsertPhotoSelection {
  galleryId: string;
  orderId?: string;
  bundleProductId?: string; // Per assegnazione a prodotto bundle
  bundleProductName?: string;
  photoId: string;
  photoName: string;
  photoUrl: string;
  selectedBy?: string;
  selectedByName?: string;
}

/**
 * GALLERY - Estensione interfaccia galleria esistente per modalità selezione
 */
export interface GallerySelectionSettings {
  selectionEnabled: boolean; // Modalità selezione attiva
  maxPhotosSelectable: number; // Limite massimo foto selezionabili
  selectionLinkedToOrder?: string; // ID ordine collegato (opzionale)
}
