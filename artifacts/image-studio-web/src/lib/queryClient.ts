import { QueryClient, QueryFunction } from "@tanstack/react-query";
import { attachFinanceRefresh } from "./finance-refresh";
import { createUrl } from "./config";
import { auth } from "./firebase";

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    let code: string | undefined;
    try {
      const body = JSON.parse(text);
      if (typeof body?.code === "string") code = body.code;
    } catch {
      // Non-JSON failures retain the existing HTTP error message.
    }
    throw Object.assign(new Error(`${res.status}: ${text}`), { code });
  }
}

/**
 * Attende che Firebase abbia ripristinato la sessione prima di chiamare una
 * rotta protetta. Senza questa attesa, al primo caricamento auth.currentUser
 * può essere ancora null e la richiesta parte senza Bearer token.
 */
async function addFirebaseAuthorizationHeader(headers: Record<string, string>): Promise<void> {
  await auth.authStateReady();

  const currentUser = auth.currentUser;
  if (!currentUser) return;

  const token = await currentUser.getIdToken();
  headers['Authorization'] = `Bearer ${token}`;
}

// Helper per ottenere credenziali utente autenticato
export async function getAuthCredentials(): Promise<{ userEmail: string; userName: string } | null> {
  const user = auth.currentUser;
  if (!user) return null;

  return {
    userEmail: user.email || '',
    userName: user.displayName || ''
  };
}

// Helper per includere automaticamente credenziali auth nelle richieste che lo richiedono
async function enhanceRequestWithAuth(url: string, data?: unknown): Promise<unknown> {
  // Aggiungi credenziali solo per endpoint che richiedono autenticazione
  const authRequiredEndpoints = [
    '/likes/',
    '/comments/',
    '/voice-memos',
    '/notify',
    '/check-unlocks'
  ];
  
  const needsAuth = authRequiredEndpoints.some(endpoint => url.includes(endpoint));
  
  if (!needsAuth) {
    return data;
  }

  const credentials = await getAuthCredentials();
  
  if (!credentials || !credentials.userEmail) {
    return data;
  }

  // Se i dati sono un oggetto, aggiungi le credenziali
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return { ...data, ...credentials };
  }
  
  // Se non ci sono dati, restituisci solo le credenziali per endpoint auth
  if (!data) {
    return credentials;
  }
  
  // Per altri tipi di dati, restituisci i dati originali
  return data;
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
  options?: { signal?: AbortSignal },
): Promise<Response> {
  // Se l'app è in sottocartella, anche le API devono avere il base path
  const finalUrl = url.startsWith('/api') ? createUrl(url) : url;
  
  // Includi automaticamente credenziali auth per richieste che lo richiedono
  const enhancedData = await enhanceRequestWithAuth(url, data);
  
  // Prepara headers
  const headers: Record<string, string> = enhancedData ? { "Content-Type": "application/json" } : {};
  
  // Endpoint consultations pubblici (NON richiedono auth) - SOLO GET
  const publicConsultationEndpoints = [
    '/api/consultations/v2/available-slots',
    '/api/consultations/v2/create',
    '/api/consultations/job-types' // Public job types endpoint
  ];
  const urlPath = url.split('?')[0];
  
  // Template endpoints sono pubblici SOLO per GET, PATCH/PUT/DELETE richiedono auth
  const isTemplateEndpoint = url.includes('/api/consultations/templates/');
  const isPublicConsultationEndpoint = publicConsultationEndpoints.some(endpoint => urlPath === endpoint) ||
                                        (isTemplateEndpoint && method === 'GET');
  
  // Aggiungi token Firebase per endpoint che lo richiedono
  const firebaseAuthEndpoints = [
    '/api/import/',
    '/api/email/',
    '/api/quote/',
    '/api/quotes/',
    '/api/booking/',
    '/api/calendar/',
    '/api/consultations/v2/', // All V2 consultation endpoints except public ones
    '/api/orders/', // Order management endpoints requiring auth
    '/api/payment-schedules/', // Payment schedule management endpoints requiring auth
    '/api/collaboratori', // Collaborator management endpoints requiring auth
    '/api/labs', // Lab anagrafica endpoints requiring auth (matches /api/labs, /api/labs/, /api/labs?...)
    '/api/lab-shipments', // Lab shipment endpoints requiring auth
    '/api/admin/', // Admin endpoints requiring auth
    '/api/galleries/', // Gallery-scoped endpoints requiring auth (es. generazione miniature ospiti)
    '/api/bulk-email/', // Bulk email endpoints requiring auth
    '/api/receipts/', // Receipt endpoints requiring auth
    '/api/invoices', // Electronic invoice XML endpoints requiring auth
    '/api/reminders/', // Reminder endpoints requiring auth
    '/api/follow-ups', // Centro follow-up e azioni admin
    '/api/jobs', // Job endpoints requiring auth (matches /api/jobs, /api/jobs/, /api/jobs?...)
    '/api/migrations/', // Migration endpoints requiring auth
    '/api/photobooks', // Photobook endpoints requiring auth (le route pubbliche by-token ignorano l'header)
    '/api/places', // Google Places proxy (autocomplete indirizzi) requiring auth
    '/api/wedding-seo/gallery/', // Editor Real Wedding (la route /public resta pubblica)
    '/api/print-shop', // Shop stampe: checkout cliente e gestione ordini admin
  ];
  
  // Check specifico per consultations: tutti tranne i pubblici
  const isConsultationsEndpoint = url.includes('/api/consultations');
  const needsFirebaseAuth = (isConsultationsEndpoint && !isPublicConsultationEndpoint) || 
                            firebaseAuthEndpoints.some(endpoint => url.includes(endpoint));
  
  if (needsFirebaseAuth) {
    await addFirebaseAuthorizationHeader(headers);
  }
  
  const res = await fetch(finalUrl, {
    method,
    headers,
    body: enhancedData ? JSON.stringify(enhancedData) : undefined,
    credentials: "include",
    signal: options?.signal,
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const url = queryKey[0] as string;
    // Se l'app è in sottocartella, anche le API devono avere il base path
    const finalUrl = url.startsWith('/api') ? createUrl(url) : url;
    
    // Prepara headers con stesso logic di apiRequest
    const headers: Record<string, string> = {};
    
    // Endpoint consultations pubblici (NON richiedono auth) - SOLO V2
    const publicConsultationEndpoints = [
      '/api/consultations/v2/available-slots',
      '/api/consultations/v2/create',
      '/api/consultations/templates/', // Public template endpoints
      '/api/consultations/job-types' // Public job types endpoint
    ];
    const urlPath = url.split('?')[0];
    
    const isPublicConsultationEndpoint = publicConsultationEndpoints.some(endpoint =>
      endpoint.endsWith('/') ? urlPath.startsWith(endpoint) : urlPath === endpoint
    );
    
    // Aggiungi token Firebase per endpoint che lo richiedono
    const firebaseAuthEndpoints = [
      '/api/import/',
      '/api/email/',
      '/api/quote/',
      '/api/quotes/',
      '/api/booking/',
      '/api/calendar/',
      '/api/consultations/v2/', // All V2 consultation endpoints except public ones
      '/api/orders/',
      '/api/payment-schedules/',
      '/api/collaboratori',
      '/api/labs',
      '/api/lab-shipments',
      '/api/admin/',
      '/api/galleries/',
      '/api/bulk-email/',
      '/api/receipts/',
      '/api/reminders/',
      '/api/follow-ups',
      '/api/jobs',
      '/api/migrations/',
      '/api/photobooks',
      '/api/places', // Google Places proxy (autocomplete indirizzi) requiring auth
      '/api/invoices', // Electronic invoice XML endpoints requiring auth
      '/api/wedding-seo/gallery/', // Editor Real Wedding
      '/api/print-shop', // Shop stampe: area cliente e gestione ordini admin
    ];
    
    // Check specifico per consultations: tutti tranne i pubblici
    const isConsultationsEndpoint = url.includes('/api/consultations');
    const needsFirebaseAuth = (isConsultationsEndpoint && !isPublicConsultationEndpoint) || 
                              firebaseAuthEndpoints.some(endpoint => url.includes(endpoint));
    
    if (needsFirebaseAuth) {
      await addFirebaseAuthorizationHeader(headers);
    }
    
    const res = await fetch(finalUrl, {
      headers,
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: 5 * 60 * 1000, // 5 minuti - dati considerati freschi per caching intelligente
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});

attachFinanceRefresh(queryClient);
