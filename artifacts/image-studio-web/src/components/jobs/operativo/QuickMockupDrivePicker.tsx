import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, Cloud, FolderOpen, Image as ImageIcon, LoaderCircle, RefreshCw, Unlink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  clearQuickMockupDriveFolder,
  downloadQuickMockupDriveImage,
  getQuickMockupDriveFolder,
  listQuickMockupDriveFiles,
  saveQuickMockupDriveFolder,
  type QuickMockupDriveFile,
  type QuickMockupDriveSource,
} from "@/lib/quickMockupDrive";
import type { LabShipment } from "@shared/lab-types";

export type QuickMockupPhotoSlot = "front" | "back" | "cover" | "base" | "lid";

const PHOTO_SLOTS: Record<string, Array<{ id: QuickMockupPhotoSlot; label: string }>> = {
  "girevole-v4": [
    { id: "front", label: "Copertina album" },
    { id: "back", label: "Plexiglass posteriore" },
  ],
  "plaza-v2": [
    { id: "front", label: "Cornice frontale" },
    { id: "back", label: "Plexiglass posteriore" },
  ],
  "custodia-v1": [{ id: "cover", label: "Foto di copertina" }],
  "respiro-v1": [{ id: "cover", label: "Foto di copertina" }],
  "scatola-v1": [
    { id: "base", label: "Fondo della scatola" },
    { id: "lid", label: "Tappo / cornice" },
    { id: "cover", label: "Copertina album" },
  ],
  "imagebox-v1": [
    { id: "base", label: "Foto sul fondo" },
    { id: "cover", label: "Foto di copertina" },
  ],
};

export function quickMockupPhotoSlots(rendererPath: string): Array<{ id: QuickMockupPhotoSlot; label: string }> {
  const renderer = rendererPath.split("/")[0];
  return PHOTO_SLOTS[renderer] || [];
}

export function buildQuickMockupApplyPayload(
  rendererPath: string,
  slot: QuickMockupPhotoSlot,
  image: Blob,
  file: Pick<QuickMockupDriveFile, "fileId" | "name">,
): Record<string, unknown> | null {
  const photo = { id: file.fileId, name: file.name, source: "saved", blob: image };
  if (rendererPath.startsWith("girevole-v") || rendererPath.startsWith("plaza-v")) {
    if (slot === "front") return { photo };
    if (slot === "back") return { backPhoto: photo };
    return null;
  }
  if (rendererPath.startsWith("custodia-v")) {
    return slot === "cover" ? { photo } : null;
  }
  return quickMockupPhotoSlots(rendererPath).some(item => item.id === slot)
    ? { photos: { [slot]: photo } }
    : null;
}

export interface QuickMockupDrivePickerProps {
  jobId: string;
  labId: string;
  rendererPath: string;
  shipments: LabShipment[];
  onApply: (slot: QuickMockupPhotoSlot, image: Blob, file: QuickMockupDriveFile) => void;
  disabled?: boolean;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function isGoogleDriveFolderLink(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname === "drive.google.com" &&
      /\/folders\/[^/]+/.test(url.pathname);
  } catch {
    return false;
  }
}

function displaySize(size?: number) {
  if (!size || size <= 0) return "Dimensione non disponibile";
  return size >= 1024 * 1024
    ? `${(size / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(size / 1024))} KB`;
}

export default function QuickMockupDrivePicker({
  jobId,
  labId,
  rendererPath,
  shipments,
  onApply,
  disabled = false,
}: QuickMockupDrivePickerProps) {
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState<{ name: string } | null>(null);
  const [folderLoading, setFolderLoading] = useState(false);
  const [folderError, setFolderError] = useState("");
  const [folderUrl, setFolderUrl] = useState("");
  const [folderSaving, setFolderSaving] = useState(false);
  const [source, setSource] = useState<QuickMockupDriveSource>("job");
  const [shipmentId, setShipmentId] = useState("");
  const [files, setFiles] = useState<QuickMockupDriveFile[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [listAttempt, setListAttempt] = useState(0);
  const [selectedFile, setSelectedFile] = useState<QuickMockupDriveFile | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [imageBlob, setImageBlob] = useState<Blob | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState("");
  const [slot, setSlot] = useState<QuickMockupPhotoSlot | "">("");
  const [applyMessage, setApplyMessage] = useState("");
  const objectUrlRef = useRef("");
  const listRequestRef = useRef(0);
  const imageRequestRef = useRef(0);
  const slots = useMemo(() => quickMockupPhotoSlots(rendererPath), [rendererPath]);
  const shipmentChoices = useMemo(
    () => shipments.filter(item =>
      item.jobId === jobId &&
      item.labId === labId &&
      !!item.driveFolderId &&
      item.sourceType !== "photobook" &&
      !item.photobookId,
    ),
    [jobId, labId, shipments],
  );
  const selectedShipment = shipmentChoices.find(item => item.id === shipmentId) || null;
  const sourceAvailable = source === "job" ? !!folder : !!selectedShipment;

  const clearPreview = useCallback(() => {
    imageRequestRef.current += 1;
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = "";
    setPreviewUrl("");
    setImageBlob(null);
    setSelectedFile(null);
    setImageLoading(false);
    setImageError("");
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setFolder(null);
    setFolderLoading(true);
    setFolderError("");
    getQuickMockupDriveFolder(jobId)
      .then(value => { if (active) setFolder(value); })
      .catch(error => { if (active) setFolderError(errorMessage(error, "Impossibile leggere la cartella collegata.")); })
      .finally(() => { if (active) setFolderLoading(false); });
    return () => { active = false; };
  }, [jobId, open]);

  useEffect(() => {
    setSlot("");
    setApplyMessage("");
  }, [rendererPath]);

  useEffect(() => {
    if (!open) return;
    if (source === "shipment" && !shipmentChoices.some(item => item.id === shipmentId)) {
      setShipmentId(shipmentChoices[0]?.id || "");
    }
  }, [open, shipmentChoices, shipmentId, source]);

  useEffect(() => {
    if (!open || !sourceAvailable) {
      setFiles([]);
      setListError("");
      return;
    }
    const requestId = ++listRequestRef.current;
    let active = true;
    setListLoading(true);
    setListError("");
    setFiles([]);
    clearPreview();
    const input = {
      jobId,
      source,
      ...(source === "shipment" ? { shipmentId, labId } : {}),
    };
    listQuickMockupDriveFiles(input)
      .then(result => {
        if (active && requestId === listRequestRef.current) {
          setFiles(result.files.filter(file => /^image\/(jpeg|png|webp|gif|avif)$/i.test(file.mimeType)));
        }
      })
      .catch(error => {
        if (active && requestId === listRequestRef.current) {
          setListError(errorMessage(error, "Impossibile caricare le immagini da Drive."));
        }
      })
      .finally(() => {
        if (active && requestId === listRequestRef.current) setListLoading(false);
      });
    return () => { active = false; };
  }, [clearPreview, jobId, labId, listAttempt, open, shipmentId, source, sourceAvailable]);

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
  }, []);

  const closePicker = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      clearPreview();
      setApplyMessage("");
      setSlot("");
    }
  };

  const connectFolder = async () => {
    const value = folderUrl.trim();
    if (!isGoogleDriveFolderLink(value)) {
      setFolderError("Incolla un link HTTPS a una cartella di Google Drive.");
      return;
    }
    setFolderSaving(true);
    setFolderError("");
    try {
      const saved = await saveQuickMockupDriveFolder(jobId, value);
      setFolder(saved);
      setFolderUrl("");
      setSource("job");
    } catch (error) {
      setFolderError(errorMessage(error, "Collegamento della cartella non riuscito."));
    } finally {
      setFolderSaving(false);
    }
  };

  const disconnectFolder = async () => {
    setFolderSaving(true);
    setFolderError("");
    try {
      await clearQuickMockupDriveFolder(jobId);
      setFolder(null);
      setFiles([]);
      clearPreview();
    } catch (error) {
      setFolderError(errorMessage(error, "Disconnessione della cartella non riuscita."));
    } finally {
      setFolderSaving(false);
    }
  };

  const chooseFile = async (file: QuickMockupDriveFile) => {
    clearPreview();
    setSelectedFile(file);
    if (file.size && file.size > 20 * 1024 * 1024) {
      setImageError("Questa immagine supera il limite di 20 MB del visualizzatore.");
      return;
    }
    const requestId = ++imageRequestRef.current;
    setImageLoading(true);
    setImageError("");
    setApplyMessage("");
    try {
      const blob = await downloadQuickMockupDriveImage({
        jobId,
        fileId: file.fileId,
        source,
        ...(source === "shipment" ? { shipmentId, labId } : {}),
      });
      if (requestId !== imageRequestRef.current) return;
      if (blob.size > 20 * 1024 * 1024) throw new Error("Questa immagine supera il limite di 20 MB del visualizzatore.");
      const image = blob.type.startsWith("image/") ? blob : new Blob([blob], { type: file.mimeType });
      const url = URL.createObjectURL(image);
      objectUrlRef.current = url;
      setPreviewUrl(url);
      setImageBlob(image);
    } catch (error) {
      if (requestId !== imageRequestRef.current) return;
      setSelectedFile(null);
      setImageError(errorMessage(error, "Impossibile aprire questa immagine."));
    } finally {
      if (requestId === imageRequestRef.current) setImageLoading(false);
    }
  };

  const applyImage = () => {
    if (!slot || !imageBlob || !selectedFile) return;
    onApply(slot, imageBlob, selectedFile);
    setApplyMessage(`Immagine applicata a ${slots.find(item => item.id === slot)?.label || "slot selezionato"}.`);
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-9 border-[#ccd8cf] bg-white text-[#405b51] hover:bg-[#f1f5ef]"
        onClick={() => setOpen(true)}
        disabled={!slots.length || disabled}
        aria-haspopup="dialog"
        data-testid="quick-mockup-drive-open"
      >
        <FolderOpen className="h-4 w-4" aria-hidden="true" />
        Scegli foto da Drive
      </Button>
      <Dialog open={open} onOpenChange={closePicker}>
        <DialogContent className="max-w-4xl gap-0 overflow-hidden border-[#d8e0da] bg-[#fbfcf8] p-0">
          <DialogHeader className="border-b border-[#e1e7e1] bg-[#f1f4ed] px-4 py-4 pr-12 sm:px-6">
            <DialogTitle className="flex items-center gap-2 text-[#283b3b]">
              <Cloud className="h-5 w-5 text-[#48675f]" aria-hidden="true" />
              Immagini per il mockup
            </DialogTitle>
            <DialogDescription className="text-[#657574]">
              Seleziona un’immagine alla volta. La foto resta in memoria e viene inviata solo al visualizzatore attivo.
            </DialogDescription>
          </DialogHeader>

          <div className="grid min-w-0 md:grid-cols-[minmax(0,1fr)_260px]">
            <div className="min-w-0 space-y-4 p-4 sm:p-5">
              <section className="rounded-md border border-[#dce4dc] bg-white p-3 sm:p-4" aria-labelledby="quick-drive-job-folder">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 id="quick-drive-job-folder" className="text-sm font-semibold text-[#354d42]">Cartella del lavoro</h3>
                    <p className="mt-1 text-xs leading-5 text-[#687673]">Collegamento salvato su questo lavoro per riutilizzarlo nei mockup.</p>
                  </div>
                  {folder && (
                    <Button type="button" size="sm" variant="outline" onClick={disconnectFolder} disabled={folderSaving} className="h-8 shrink-0 border-[#e1d0ca] text-[#805146]">
                      {folderSaving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Unlink className="h-4 w-4" />}
                      Scollega
                    </Button>
                  )}
                </div>
                {folderLoading ? (
                  <div className="mt-3 h-9 animate-pulse rounded bg-[#eef1eb]" aria-label="Caricamento cartella" />
                ) : folder ? (
                  <p className="mt-3 flex min-w-0 items-center gap-2 rounded bg-[#f1f5ef] px-3 py-2 text-xs text-[#426c53]" role="status">
                    <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{folder.name}</span>
                  </p>
                ) : (
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <label className="sr-only" htmlFor="quick-drive-folder-url">Link cartella Google Drive</label>
                    <Input
                      id="quick-drive-folder-url"
                      value={folderUrl}
                      onChange={event => setFolderUrl(event.target.value)}
                      placeholder="https://drive.google.com/drive/folders/…"
                      autoComplete="url"
                      inputMode="url"
                      className="h-9 min-w-0 border-[#d2dcd4] text-sm"
                      aria-describedby={folderError ? "quick-drive-folder-error" : undefined}
                    />
                    <Button type="button" size="sm" onClick={connectFolder} disabled={folderSaving || !folderUrl.trim()} className="h-9 shrink-0 bg-[#48675f] text-white hover:bg-[#39564f]">
                      {folderSaving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Cloud className="h-4 w-4" />}
                      Collega
                    </Button>
                  </div>
                )}
                {folderError && <p id="quick-drive-folder-error" className="mt-2 flex items-start gap-2 text-xs text-[#80483f]" role="alert"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{folderError}</p>}
              </section>

              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div>
                  <label htmlFor="quick-drive-source" className="mb-1 block text-xs font-semibold text-[#52625e]">Cartella da consultare</label>
                  <Select value={source} onValueChange={value => { setSource(value as QuickMockupDriveSource); setApplyMessage(""); }}>
                    <SelectTrigger id="quick-drive-source" className="h-9 border-[#d2dcd4] bg-white text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="job" disabled={!folder}>Cartella del lavoro</SelectItem>
                      <SelectItem value="shipment" disabled={!shipmentChoices.length}>Cartella spedizione diretta</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {source === "shipment" && (
                  <div>
                    <label htmlFor="quick-drive-shipment" className="mb-1 block text-xs font-semibold text-[#52625e]">Spedizione del laboratorio selezionato</label>
                    <Select value={shipmentId} onValueChange={value => { setShipmentId(value); setApplyMessage(""); }}>
                      <SelectTrigger id="quick-drive-shipment" className="h-9 border-[#d2dcd4] bg-white text-xs">
                        <SelectValue placeholder="Seleziona una spedizione" />
                      </SelectTrigger>
                      <SelectContent>
                        {shipmentChoices.map(item => <SelectItem key={item.id} value={item.id}>{item.descrizione || "Spedizione diretta"}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              {!sourceAvailable ? (
                <div className="rounded-md border border-dashed border-[#d6dfd6] bg-[#f5f7f2] px-4 py-6 text-center">
                  <FolderOpen className="mx-auto h-6 w-6 text-[#83918a]" aria-hidden="true" />
                  <p className="mt-2 text-sm font-medium text-[#52625e]">{source === "job" ? "Collega una cartella Drive per iniziare" : "Nessuna cartella di spedizione disponibile"}</p>
                  <p className="mt-1 text-xs leading-5 text-[#74807b]">{source === "shipment" ? "Scegli una spedizione diretta dello stesso laboratorio con una cartella Drive collegata." : "Puoi anche scegliere la cartella di una spedizione diretta dello stesso laboratorio."}</p>
                </div>
              ) : listLoading ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label="Caricamento immagini" aria-busy="true">
                  {Array.from({ length: 6 }, (_, index) => <div key={index} className="aspect-[4/3] animate-pulse rounded-md bg-[#e9ede7]" />)}
                </div>
              ) : listError ? (
                <div className="flex flex-col items-start gap-3 rounded-md border border-[#e6c8c1] bg-[#fcf0ed] p-4 text-sm text-[#80483f]" role="alert">
                  <p className="flex items-start gap-2"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{listError}</p>
                  <Button type="button" size="sm" variant="outline" onClick={() => setListAttempt(value => value + 1)} className="border-[#d9b7af] bg-white">Riprova a caricare</Button>
                </div>
              ) : files.length === 0 ? (
                <div className="rounded-md border border-dashed border-[#d6dfd6] px-4 py-8 text-center">
                  <ImageIcon className="mx-auto h-6 w-6 text-[#83918a]" aria-hidden="true" />
                  <p className="mt-2 text-sm font-medium text-[#52625e]">Nessuna immagine trovata</p>
                  <p className="mt-1 text-xs text-[#74807b]">La cartella non contiene file immagine compatibili.</p>
                </div>
              ) : (
                <div className="grid max-h-[40vh] grid-cols-2 gap-2 overflow-y-auto pr-1 sm:grid-cols-3" role="group" aria-label="Immagini disponibili">
                  {files.map(file => (
                    <button
                      type="button"
                      key={file.fileId}
                      onClick={() => void chooseFile(file)}
                      aria-pressed={selectedFile?.fileId === file.fileId}
                      className={`group min-w-0 rounded-md border p-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#48675f] focus-visible:ring-offset-2 ${selectedFile?.fileId === file.fileId ? "border-[#48675f] bg-[#f1f5ef] ring-1 ring-[#48675f]" : "border-[#dce4dc] bg-white hover:border-[#9aafa0]"}`}
                    >
                      <span className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded bg-[#edf0eb]">
                        {selectedFile?.fileId === file.fileId && imageLoading ? <LoaderCircle className="h-5 w-5 animate-spin text-[#48675f]" aria-label="Caricamento anteprima" /> : <ImageIcon className="h-6 w-6 text-[#9aa69f]" aria-hidden="true" />}
                      </span>
                      <span className="mt-2 block truncate text-xs font-medium text-[#354d42]">{file.name}</span>
                      <span className="mt-0.5 block text-[10px] text-[#7a8580]">{displaySize(file.size)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <aside className="min-w-0 border-t border-[#e1e7e1] bg-[#f6f7f2] p-4 md:border-l md:border-t-0 sm:p-5">
              <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-[#657574]">Anteprima e applicazione</h3>
              <div className="mt-3 flex aspect-[4/3] items-center justify-center overflow-hidden rounded-md border border-[#d9e0da] bg-[#e9ede7]">
                {imageLoading ? <LoaderCircle className="h-6 w-6 animate-spin text-[#48675f]" aria-label="Caricamento immagine" /> : previewUrl ? <img src={previewUrl} alt={selectedFile?.name || "Anteprima immagine selezionata"} className="h-full w-full object-contain" /> : <ImageIcon className="h-8 w-8 text-[#a0aaa3]" aria-hidden="true" />}
              </div>
              <p className="mt-2 break-words text-xs font-medium text-[#354d42]">{selectedFile?.name || "Seleziona una foto"}</p>
              {imageError && <p className="mt-2 text-xs text-[#80483f]" role="alert">{imageError}</p>}
              <label htmlFor="quick-drive-slot" className="mb-1 mt-4 block text-xs font-semibold text-[#52625e]">Posizione nel modello</label>
              <Select value={slot} onValueChange={value => setSlot(value as QuickMockupPhotoSlot)}>
                <SelectTrigger id="quick-drive-slot" className="h-9 border-[#d2dcd4] bg-white text-xs">
                  <SelectValue placeholder="Scegli uno slot" />
                </SelectTrigger>
                <SelectContent>
                  {slots.map(item => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button type="button" onClick={applyImage} disabled={!imageBlob || !slot || imageLoading} className="mt-3 w-full bg-[#48675f] text-white hover:bg-[#39564f]">
                <Check className="h-4 w-4" aria-hidden="true" /> Applica al visualizzatore
              </Button>
              {applyMessage && <p className="mt-2 text-xs leading-5 text-[#426c53]" role="status">{applyMessage}</p>}
              <p className="mt-3 text-[11px] leading-4 text-[#78827d]">Uso temporaneo per il mockup: non viene salvata sul lavoro o sul fotolibro.</p>
              {listError && <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)} className="mt-3 text-[#657574]"><RefreshCw className="h-3.5 w-3.5" /> Chiudi e riapri</Button>}
            </aside>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
