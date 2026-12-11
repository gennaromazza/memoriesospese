/**
 * Google Drive Integration - Server-side only
 * Gestisce upload backup e consegne laboratorio su Google Drive.
 *
 * Integrazione: connection:conn_google-drive_01KDCREACZ40HAZ64454G0GCCA
 * Tutte le chiamate passano dal proxy dei connettori Replit
 * (@replit/connectors-sdk): il token OAuth non transita mai da questo modulo.
 */

import { Readable } from 'stream';
import { boundedDriveRequest, driveSessionRequest } from './drive-request.js';

export interface DriveConnectionStatus {
  connected: boolean;
  email?: string;
  needsReconnection: boolean;
  error?: string;
}

/**
 * Fetch autenticata verso l'API Google Drive via proxy connettori.
 * Converte gli errori di autorizzazione nel messaggio standard di riconnessione.
 */
async function driveFetch(
  path: string,
  options?: { method?: string; headers?: Record<string, string>; body?: any },
): Promise<Response> {
  // createProxyFetch accepts Fetch bodies, unlike proxy() which also serializes
  // plain objects. Preserve that existing contract for folder/permission calls.
  const body = options?.body;
  const jsonBody = body !== null && typeof body === 'object'
    && (Array.isArray(body) || Object.getPrototypeOf(body) === Object.prototype);
  const normalized = jsonBody ? {
    ...options, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  } : options;
  return boundedDriveRequest(path, normalized, !options?.method || options.method === 'GET');
}

/** Come driveFetch ma lancia anche sugli altri errori HTTP e fa il parse JSON. */
async function driveJson<T = any>(
  path: string,
  options?: { method?: string; headers?: Record<string, string>; body?: any },
): Promise<T> {
  const response = await driveFetch(path, options);
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Google Drive API error: ${response.status} ${text.slice(0, 300)}`);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function getDriveConnectionStatus(): Promise<DriveConnectionStatus> {
  try {
    const data = await driveJson<{ user?: { emailAddress?: string } }>(
      '/drive/v3/about?fields=user',
    );
    return {
      connected: true,
      email: data.user?.emailAddress,
      needsReconnection: false,
    };
  } catch (error: any) {
    return {
      connected: false,
      needsReconnection: true,
      error: error.message,
    };
  }
}

/** Trova (o crea) una cartella per nome nella root del Drive. */
async function findOrCreateFolder(folderName: string): Promise<string> {
  const q = encodeURIComponent(
    `name='${folderName.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
  );
  const search = await driveJson<{ files?: Array<{ id: string; name: string }> }>(
    `/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
  );
  if (search.files && search.files.length > 0) {
    console.log(`📁 Found existing folder "${folderName}": ${search.files[0].id}`);
    return search.files[0].id;
  }

  const created = await driveJson<{ id: string }>('/drive/v3/files?fields=id', {
    method: 'POST',
    body: { name: folderName, mimeType: 'application/vnd.google-apps.folder' },
  });
  console.log(`📁 Created new folder "${folderName}": ${created.id}`);
  return created.id;
}

export async function findOrCreateBackupFolder(): Promise<string> {
  return findOrCreateFolder('Image Studio Backups');
}

/**
 * Upload multipart (metadata + contenuto) in un'unica richiesta.
 * Adatto a file già in memoria (buffer).
 */
async function uploadMultipart(
  metadata: Record<string, any>,
  content: Buffer,
  contentMimeType: string,
  fields: string,
): Promise<any> {
  const boundary = `imgstudio-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\nContent-Type: ${contentMimeType}\r\n\r\n`,
    'utf-8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');
  const body = Buffer.concat([head, content, tail]);

  return driveJson(
    `/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=${encodeURIComponent(fields)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    },
  );
}

export async function uploadBackupToDrive(
  backupData: any,
  filename: string,
): Promise<{ fileId: string; webViewLink?: string }> {
  const folderId = await findOrCreateBackupFolder();
  const buffer = Buffer.from(JSON.stringify(backupData, null, 2), 'utf-8');

  const data = await uploadMultipart(
    { name: filename, mimeType: 'application/json', parents: [folderId] },
    buffer,
    'application/json',
    'id,webViewLink',
  );

  console.log(`✅ Backup uploaded to Google Drive: ${data.id}`);
  return { fileId: data.id, webViewLink: data.webViewLink || undefined };
}

export async function listBackupsFromDrive(): Promise<
  Array<{
    id: string;
    name: string;
    createdTime: string;
    size: string;
    webViewLink?: string;
  }>
> {
  const folderId = await findOrCreateBackupFolder();
  const q = encodeURIComponent(
    `'${folderId}' in parents and mimeType='application/json' and trashed=false`,
  );
  const data = await driveJson<{ files?: any[] }>(
    `/drive/v3/files?q=${q}&fields=${encodeURIComponent('files(id,name,createdTime,size,webViewLink)')}&orderBy=${encodeURIComponent('createdTime desc')}&pageSize=20`,
  );
  return (data.files || []).map((file) => ({
    id: file.id,
    name: file.name,
    createdTime: file.createdTime,
    size: file.size || '0',
    webViewLink: file.webViewLink || undefined,
  }));
}

export async function downloadBackupFromDrive(fileId: string): Promise<any> {
  const response = await driveFetch(`/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Google Drive API error: ${response.status} ${text.slice(0, 300)}`);
  }
  const raw = await response.text();
  try {
    return JSON.parse(raw);
  } catch (e) {
    console.error('Failed to parse backup JSON:', e);
    throw new Error('Invalid backup file format');
  }
}

export async function deleteBackupFromDrive(fileId: string): Promise<void> {
  await driveJson(`/drive/v3/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' });
  console.log(`🗑️ Backup deleted from Google Drive: ${fileId}`);
}

/** Recupera solo una copia identica già caricata; non crea né modifica file. */
export async function findMatchingShipmentFile(folderId: string, fileName: string, expected: Buffer): Promise<{ fileId: string; size: number; webViewLink?: string } | null> {
  const escapeQuery = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const query = `'${escapeQuery(folderId)}' in parents and name='${escapeQuery(fileName)}' and trashed=false`;
  const result = await driveJson<{ files?: { id: string; size?: string; webViewLink?: string }[] }>(
    `/drive/v3/files?q=${encodeURIComponent(query)}&fields=${encodeURIComponent('files(id,size,webViewLink)')}&pageSize=2`,
  );
  if (!result.files?.length) return null;
  if (result.files.length !== 1) throw new Error('Più file con lo stesso nome: verifica manualmente la cartella Drive');
  const file = result.files[0];
  if (Number(file.size) !== expected.length) throw new Error('Il file Drive non corrisponde alla conferma conservata');
  const response = await driveFetch(`/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`);
  if (!response.ok) throw new Error('Impossibile verificare il contenuto del file Drive');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Contenuto Drive non disponibile');
  const chunks: Buffer[] = []; let received = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    received += part.value.byteLength;
    if (received > expected.length) { await reader.cancel(); throw new Error('Il file Drive è cambiato durante la verifica'); }
    chunks.push(Buffer.from(part.value));
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.equals(expected)) throw new Error('Il contenuto Drive è diverso: nessuna conferma registrata');
  return { fileId: file.id, size: bytes.length, ...(file.webViewLink ? { webViewLink: file.webViewLink } : {}) };
}

// ============================================================================
// CONSEGNE LABORATORIO - Upload file di stampa verso laboratori
// Cartella dedicata, separata dai backup. Link "chiunque con il link" (reader).
// File transitori: auto-eliminati dopo la scadenza.
// ============================================================================

const LAB_PARENT_FOLDER_NAME = 'Image Studio - Consegne Laboratorio';

/**
 * Trova o crea la cartella padre dedicata alle consegne laboratorio.
 * Separata dalla cartella backup ('Image Studio Backups').
 */
export async function findOrCreateLabParentFolder(): Promise<string> {
  return findOrCreateFolder(LAB_PARENT_FOLDER_NAME);
}

/**
 * Crea una sottocartella per una spedizione e la rende condivisibile
 * "chiunque con il link" (reader). Ritorna id + link condivisibile.
 */
export async function createShipmentFolder(
  parentId: string,
  name: string,
  metadata?: {
    labShipmentId?: string;
    orderId?: string;
    expiresAt?: string;
    deferPublicAccess?: boolean;
  },
): Promise<{ folderId: string; webViewLink?: string }> {
  const created = await driveJson<{ id: string; webViewLink?: string }>(
    '/drive/v3/files?fields=id,webViewLink',
    {
      method: 'POST',
      body: {
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
        ...(metadata
          ? {
              appProperties: Object.fromEntries(
                Object.entries(metadata).filter(
                  ([key, value]) => key !== 'deferPublicAccess' && Boolean(value),
                ),
              ),
            }
          : {}),
      },
    },
  );
  const folderId = created.id;
  if (metadata?.deferPublicAccess) {
    console.log(`📁 Created private shipment folder: ${folderId}`);
    return { folderId };
  }
  try {
    const webViewLink = await shareShipmentFolder(folderId);

    console.log(`📁 Created shipment folder: ${folderId}`);
    return {
      folderId,
      webViewLink: webViewLink || created.webViewLink || undefined,
    };
  } catch (error) {
    // Se la condivisione fallisce, non lasciare una cartella orfana.
    await deleteDriveFile(folderId).catch(() => undefined);
    throw error;
  }
}

/**
 * Sposta un file fra due cartelle Drive. Il controllo dei parent rende
 * l'operazione ripetibile se la risposta della prima PATCH è andata persa.
 */
export async function moveDriveFile(
  fileId: string,
  fromFolderId: string,
  toFolderId: string,
): Promise<void> {
  const encodedId = encodeURIComponent(fileId);
  const current = await driveJson<{ parents?: string[] }>(
    `/drive/v3/files/${encodedId}?fields=parents&supportsAllDrives=true`,
  );
  const parents = current.parents || [];
  if (parents.includes(toFolderId) && !parents.includes(fromFolderId)) return;

  const params = new URLSearchParams({ addParents: toFolderId, supportsAllDrives: 'true' });
  if (parents.includes(fromFolderId)) params.set('removeParents', fromFolderId);
  await driveJson(
    `/drive/v3/files/${encodedId}?${params.toString()}&fields=id,parents&supportsAllDrives=true`,
    { method: 'PATCH' },
  );
}

/**
 * Apre un file soltanto se Drive lo conferma ancora nella cartella privata attesa.
 * Il contenuto resta in streaming, senza creare una copia pubblica o caricarlo
 * interamente in memoria.
 */
export async function openDriveFileFromFolder(
  fileId: string,
  expectedFolderId: string,
): Promise<{ stream: Readable; mimeType?: string; size?: string } | null> {
  const metadata = await driveJson<{ parents?: string[]; mimeType?: string; size?: string }>(
    `/drive/v3/files/${encodeURIComponent(fileId)}?fields=parents,mimeType,size&supportsAllDrives=true`,
  );
  if (!metadata.parents?.includes(expectedFolderId)) return null;

  const response = await driveFetch(`/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Google Drive API error: ${response.status} ${text.slice(0, 300)}`);
  }
  if (!response.body) throw new Error('Contenuto Drive non disponibile');
  return {
    stream: Readable.fromWeb(response.body as any),
    ...(metadata.mimeType ? { mimeType: metadata.mimeType } : {}),
    ...(metadata.size ? { size: metadata.size } : {}),
  };
}

const QUICK_MOCKUP_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

export interface DriveImageFile {
  fileId: string;
  name: string;
  mimeType: string;
  size?: number;
}

export async function getDriveFolderMetadata(
  folderId: string,
): Promise<{ id: string; name: string; mimeType: string; trashed?: boolean }> {
  return driveJson(
    `/drive/v3/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`,
  );
}

/** Elenca solo immagini raster nella cartella indicata, senza cercare nel Drive globale. */
export async function listDriveImagesInFolder(folderId: string): Promise<DriveImageFile[]> {
  const escapeQueryValue = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const params = new URLSearchParams({
    q: `'${escapeQueryValue(folderId)}' in parents and trashed=false and mimeType contains 'image/'`,
    fields: 'nextPageToken,files(id,name,mimeType,size)',
    pageSize: '100',
    orderBy: 'name_natural',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const files: DriveImageFile[] = [];
  let pageToken: string | undefined;
  do {
    if (pageToken) params.set('pageToken', pageToken);
    const result = await driveJson<{
      nextPageToken?: string;
      files?: Array<{ id: string; name?: string; mimeType?: string; size?: string }>;
    }>(`/drive/v3/files?${params.toString()}`);
    for (const file of result.files || []) {
      if (!file.id || !file.name || !file.mimeType || !QUICK_MOCKUP_IMAGE_MIME_TYPES.has(file.mimeType)) continue;
      const size = file.size ? Number(file.size) : undefined;
      if (size !== undefined && (!Number.isFinite(size) || size > 50_000_000)) continue;
      files.push({
        fileId: file.id,
        name: file.name,
        mimeType: file.mimeType,
        ...(size !== undefined ? { size } : {}),
      });
      if (files.length >= 200) return files;
    }
    pageToken = result.nextPageToken;
  } while (pageToken);
  return files;
}

/** Legge un'immagine solo se appartiene ancora alla cartella collegata. */
export async function openDriveImageFromFolder(
  fileId: string,
  expectedFolderId: string,
): Promise<{ stream: Readable; name: string; mimeType: string; size?: string } | null> {
  const metadata = await driveJson<{
    parents?: string[];
    name?: string;
    mimeType?: string;
    size?: string;
  }>(
    `/drive/v3/files/${encodeURIComponent(fileId)}?fields=parents,name,mimeType,size&supportsAllDrives=true`,
  );
  if (!metadata.parents?.includes(expectedFolderId) || !metadata.name || !metadata.mimeType
    || !QUICK_MOCKUP_IMAGE_MIME_TYPES.has(metadata.mimeType)) return null;
  if (metadata.size && Number(metadata.size) > 50_000_000) return null;

  const response = await driveFetch(`/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`);
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Google Drive API error: ${response.status} ${text.slice(0, 300)}`);
  }
  if (!response.body) throw new Error('Contenuto Drive non disponibile');
  return {
    stream: Readable.fromWeb(response.body as any),
    name: metadata.name,
    mimeType: metadata.mimeType,
    ...(metadata.size ? { size: metadata.size } : {}),
  };
}

/** Rende pubblica-by-link una cartella già persistita con scadenza nel gestionale. */
export async function shareShipmentFolder(folderId: string): Promise<string | undefined> {
  const existing = await driveJson<{
    permissions?: Array<{ id?: string; type?: string; role?: string }>;
  }>(`/drive/v3/files/${encodeURIComponent(folderId)}/permissions?fields=permissions(id,type,role)`);
  if (!existing.permissions?.some(permission =>
    permission.type === 'anyone' && permission.role === 'reader')) {
    await driveJson(`/drive/v3/files/${encodeURIComponent(folderId)}/permissions`, {
      method: 'POST',
      body: { role: 'reader', type: 'anyone', allowFileDiscovery: false },
    });
  }
  const got = await driveJson<{ webViewLink?: string }>(
    `/drive/v3/files/${encodeURIComponent(folderId)}?fields=webViewLink`,
  );
  return got.webViewLink || undefined;
}

/**
 * Condivide una cartella shop solo con l'account Google del laboratorio.
 * Eventuali vecchi permessi `anyone` vengono revocati prima di restituire il link.
 */
export async function shareShipmentFolderWithUser(
  folderId: string,
  emailAddress: string,
): Promise<{ webViewLink?: string; permissionId: string }> {
  const normalizedEmail = emailAddress.trim().toLowerCase();
  const permissions = await driveJson<{
    permissions?: Array<{
      id?: string;
      type?: string;
      role?: string;
      emailAddress?: string;
    }>;
  }>(`/drive/v3/files/${encodeURIComponent(folderId)}/permissions?fields=${encodeURIComponent('permissions(id,type,role,emailAddress)')}`);
  for (const permission of permissions.permissions || []) {
    const isStaleReader =
      permission.type === 'user' &&
      permission.role === 'reader' &&
      permission.emailAddress?.trim().toLowerCase() !== normalizedEmail;
    if ((permission.type === 'anyone' || isStaleReader) && permission.id) {
      await revokeShipmentFolderPermission(folderId, permission.id);
    }
  }
  let permissionId = permissions.permissions?.find(permission =>
    permission.type === 'user' &&
    permission.role === 'reader' &&
    permission.emailAddress?.trim().toLowerCase() === normalizedEmail,
  )?.id;
  if (!permissionId) {
    const created = await driveJson<{ id: string }>(
      `/drive/v3/files/${encodeURIComponent(folderId)}/permissions?sendNotificationEmail=false&fields=id`,
      {
        method: 'POST',
        body: {
          role: 'reader',
          type: 'user',
          emailAddress: normalizedEmail,
        },
      },
    );
    permissionId = created.id;
  }
  const got = await driveJson<{ webViewLink?: string }>(
    `/drive/v3/files/${encodeURIComponent(folderId)}?fields=webViewLink`,
  );
  return { permissionId, webViewLink: got.webViewLink || undefined };
}

export async function revokeShipmentFolderPermission(
  folderId: string,
  permissionId: string,
): Promise<void> {
  await driveJson(
    `/drive/v3/files/${encodeURIComponent(folderId)}/permissions/${encodeURIComponent(permissionId)}`,
    { method: 'DELETE' },
  );
}

/** Recupera una cartella shop creata prima di un crash tra Drive e Firestore. */
export async function findShipmentFolderByShipmentId(
  labShipmentId: string,
): Promise<{ folderId: string; webViewLink?: string } | null> {
  const safeId = labShipmentId.replace(/['\\]/g, '');
  const query = `appProperties has { key='labShipmentId' and value='${safeId}' } and trashed=false`;
  const result = await driveJson<{
    files?: Array<{ id: string; webViewLink?: string }>;
  }>(`/drive/v3/files?q=${encodeURIComponent(query)}&fields=${encodeURIComponent('files(id,webViewLink)')}&pageSize=1`);
  const file = result.files?.[0];
  return file ? { folderId: file.id, webViewLink: file.webViewLink } : null;
}

/**
 * Conia una sessione di upload resumable per il browser.
 * L'init passa dal proxy connettori (nessun token esce da questo modulo);
 * la session URI restituita da Google è già autorizzata e viene usata dal
 * browser per i PUT dei chunk. NON loggare né persistere la session URI.
 * CORS: includendo l'header Origin nella richiesta di inizializzazione,
 * Google abilita le risposte CORS sull'URI di sessione restituito, così il
 * browser può caricare i chunk direttamente (PUT cross-origin) senza essere
 * bloccato dalla policy CORS. Senza Origin l'upload dal browser fallisce.
 */
export async function createResumableUploadSession(
  folderId: string,
  fileName: string,
  mimeType: string,
  fileSize: number,
  origin?: string,
): Promise<string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=UTF-8',
    'X-Upload-Content-Type': mimeType,
    'X-Upload-Content-Length': String(fileSize),
  };
  if (origin) headers['Origin'] = origin;

  const response = await driveFetch(
    '/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: fileName, parents: [folderId] }),
    },
  );

  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(`Google Drive resumable session error: ${response.status} ${errorText}`);
  }

  const location = response.headers.get('location');
  if (!location) {
    throw new Error('Google Drive resumable session: header Location mancante');
  }

  // NON loggare la session URI (contiene credenziali di upload)
  console.log(`✅ Resumable upload session creata per "${fileName}"`);
  return location;
}

/**
 * Carica su Drive (cartella indicata) uno stream di byte SENZA alcuna
 * ricompressione (copia byte-per-byte). Usato per il trasferimento
 * server-side delle pagine fotolibro da Firebase Storage.
 * Implementato come resumable upload: init via proxy, PUT unico sulla
 * session URI di Google (già autorizzata, nessun token esposto).
 */
export async function uploadStreamToDriveFolder(
  folderId: string,
  fileName: string,
  mimeType: string,
  body: Readable,
): Promise<{ fileId: string; webViewLink?: string; size: number }> {
  // Raccogli lo stream in buffer: serve la lunghezza esatta per il PUT unico
  // (le pagine fotolibro sono file singoli gestiti in sequenza).
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const buffer = Buffer.concat(chunks);

  const sessionUri = await createResumableUploadSession(
    folderId,
    fileName,
    mimeType || 'application/octet-stream',
    buffer.length,
  );

  const put = await driveSessionRequest(sessionUri, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType || 'application/octet-stream',
      'Content-Length': String(buffer.length),
    },
    body: buffer,
  });
  if (!put.ok) {
    const text = await put.text().catch(() => '');
    throw new Error(`Google Drive upload error: ${put.status} ${text.slice(0, 300)}`);
  }
  const data: any = await put.json();

  return {
    fileId: data.id,
    webViewLink: data.webViewLink || undefined,
    size: data.size ? parseInt(data.size, 10) : buffer.length,
  };
}

/** Trova i file con nome esatto in una cartella Drive, incluse le unità condivise. */
export async function findDriveFilesInFolder(
  folderId: string,
  fileName: string,
): Promise<Array<{ fileId: string; webViewLink?: string; size?: number }>> {
  const escapeQueryValue = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const params = new URLSearchParams({
    q: `name='${escapeQueryValue(fileName)}' and '${escapeQueryValue(folderId)}' in parents and trashed=false`,
    fields: 'nextPageToken,files(id,webViewLink,size)',
    pageSize: '1000',
    orderBy: 'createdTime',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const matches: Array<{ fileId: string; webViewLink?: string; size?: number }> = [];
  let pageToken: string | undefined;
  do {
    if (pageToken) params.set('pageToken', pageToken);
    const result = await driveJson<{
      nextPageToken?: string;
      files?: Array<{ id: string; webViewLink?: string; size?: string }>;
    }>(`/drive/v3/files?${params.toString()}`);
    matches.push(...(result.files || []).map(file => ({
      fileId: file.id,
      ...(file.webViewLink ? { webViewLink: file.webViewLink } : {}),
      ...(file.size ? { size: Number(file.size) } : {}),
    })));
    pageToken = result.nextPageToken;
  } while (pageToken);
  return matches;
}

/** Aggiorna il contenuto di un file Drive esistente senza cambiarne ID o nome. */
export async function updateDriveFileContent(
  fileId: string,
  mimeType: string,
  body: Readable,
): Promise<{ fileId: string; webViewLink?: string; size: number }> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const buffer = Buffer.concat(chunks);
  const response = await driveFetch(
    `/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&supportsAllDrives=true&fields=${encodeURIComponent('id,webViewLink,size')}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': mimeType || 'application/octet-stream',
        'Content-Length': String(buffer.length),
      },
      body: buffer,
    },
  );
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Google Drive update error: ${response.status} ${text.slice(0, 300)}`);
  }
  const data: any = await response.json();
  return {
    fileId: data.id || fileId,
    webViewLink: data.webViewLink || undefined,
    size: data.size ? parseInt(data.size, 10) : buffer.length,
  };
}

/**
 * Elimina un file o cartella da Drive.
 * Per le cartelle Drive elimina ricorsivamente anche i contenuti.
 */
export async function deleteDriveFile(fileId: string): Promise<void> {
  await driveJson(`/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, {
    method: 'DELETE',
  });
  console.log(`🗑️ Drive file/folder deleted: ${fileId}`);
}

/**
 * Diagnostica opzionale: info quota storage dell'account Drive connesso.
 */
export async function getDriveStorageInfo(): Promise<{
  limit?: string;
  usage?: string;
  email?: string;
}> {
  const data = await driveJson<{
    storageQuota?: { limit?: string; usage?: string };
    user?: { emailAddress?: string };
  }>(`/drive/v3/about?fields=${encodeURIComponent('storageQuota,user')}`);

  return {
    limit: data.storageQuota?.limit || undefined,
    usage: data.storageQuota?.usage || undefined,
    email: data.user?.emailAddress || undefined,
  };
}
