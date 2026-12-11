import { apiRequest } from "@/lib/queryClient";

export type QuickMockupDriveSource = "job" | "shipment";

export interface QuickMockupDriveFolder {
  name: string;
}

export interface QuickMockupDriveFile {
  fileId: string;
  name: string;
  mimeType: string;
  size?: number;
}

export interface QuickMockupDriveList {
  source: QuickMockupDriveSource;
  folderName: string;
  files: QuickMockupDriveFile[];
}

async function readError(response: Response, fallback: string): Promise<string> {
  const data = await response.json().catch(() => ({}));
  return typeof data.error === "string" ? data.error : fallback;
}

export async function getQuickMockupDriveFolder(jobId: string): Promise<QuickMockupDriveFolder | null> {
  const response = await apiRequest("GET", `/api/jobs/${encodeURIComponent(jobId)}/mockup-drive-folder`);
  if (!response.ok) throw new Error(await readError(response, "Non riesco a leggere la cartella Drive del lavoro."));
  const data = await response.json();
  return data.folder || null;
}

export async function saveQuickMockupDriveFolder(jobId: string, folderUrl: string): Promise<QuickMockupDriveFolder> {
  const response = await apiRequest("PUT", `/api/jobs/${encodeURIComponent(jobId)}/mockup-drive-folder`, { folderUrl });
  if (!response.ok) throw new Error(await readError(response, "Non riesco a collegare la cartella Drive."));
  const data = await response.json();
  return data.folder as QuickMockupDriveFolder;
}

export async function clearQuickMockupDriveFolder(jobId: string): Promise<void> {
  const response = await apiRequest("DELETE", `/api/jobs/${encodeURIComponent(jobId)}/mockup-drive-folder`);
  if (!response.ok) throw new Error(await readError(response, "Non riesco a scollegare la cartella Drive."));
}

export async function listQuickMockupDriveFiles(input: {
  jobId: string;
  source: QuickMockupDriveSource;
  shipmentId?: string;
  labId?: string;
}): Promise<QuickMockupDriveList> {
  const params = new URLSearchParams({ source: input.source });
  if (input.shipmentId) params.set("shipmentId", input.shipmentId);
  if (input.labId) params.set("labId", input.labId);
  const response = await apiRequest(
    "GET",
    `/api/jobs/${encodeURIComponent(input.jobId)}/mockup-drive-files?${params.toString()}`,
  );
  if (!response.ok) throw new Error(await readError(response, "Non riesco a caricare le immagini da Drive."));
  return response.json();
}

export async function downloadQuickMockupDriveImage(input: {
  jobId: string;
  fileId: string;
  source: QuickMockupDriveSource;
  shipmentId?: string;
  labId?: string;
}): Promise<Blob> {
  const params = new URLSearchParams({ source: input.source });
  if (input.shipmentId) params.set("shipmentId", input.shipmentId);
  if (input.labId) params.set("labId", input.labId);
  const response = await apiRequest(
    "GET",
    `/api/jobs/${encodeURIComponent(input.jobId)}/mockup-drive-files/${encodeURIComponent(input.fileId)}/content?${params.toString()}`,
  );
  if (!response.ok) throw new Error(await readError(response, "Non riesco a leggere l’immagine da Drive."));
  return response.blob();
}
