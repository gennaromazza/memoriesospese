import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowDownToLine, Box, Check, ExternalLink, LoaderCircle, PackagePlus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import QuickMockupDrivePicker, {
  buildQuickMockupApplyPayload,
  type QuickMockupPhotoSlot,
} from "./QuickMockupDrivePicker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { MockupOption } from "@shared/mockup-workflow";
import type { LabShipment } from "@shared/lab-types";

type QuickMockupOption = MockupOption & { rendererPath: string };

interface QuickMockupPanelProps {
  jobId: string;
  options: QuickMockupOption[];
  shipments: LabShipment[];
  attach: (shipmentId: string, file: File) => Promise<void>;
  catalogLoading?: boolean;
  catalogError?: boolean;
}

const CHANNEL = "memorie-mockup-v1";
const READY_TIMEOUT_MS = 20_000;
const EXPORT_TIMEOUT_MS = 45_000;

function fileSafeName(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72) || "mockup";
}

function htmlEscape(value: string) {
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] || character);
}

function safeImageSource(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(trimmed)) return trimmed;
  if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) return trimmed;
  return null;
}

function collectPreviewImages(value: unknown): Array<{ label: string; src: string }> {
  const found: Array<{ label: string; src: string }> = [];
  const seen = new WeakSet<object>();
  const visit = (node: unknown, label: string, depth: number) => {
    if (depth > 5 || found.length >= 12 || node == null) return;
    const direct = safeImageSource(node);
    if (direct) {
      found.push({ label, src: direct });
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `Vista ${index + 1}`, depth + 1));
      return;
    }
    if (typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);
    const record = node as Record<string, unknown>;
    const name = [record.name, record.label, record.title, record.view]
      .find(item => typeof item === "string") as string | undefined;
    const preferredKeys = ["dataUrl", "dataURL", "src", "url", "image", "preview", "base64", "imageData"];
    for (const key of preferredKeys) {
      const src = safeImageSource(record[key]);
      if (src) {
        found.push({ label: name || label, src });
        break;
      }
    }
    Object.entries(record).forEach(([key, child]) => {
      if (preferredKeys.includes(key)) return;
      if (child && typeof child === "object") visit(child, name || key, depth + 1);
    });
  };
  visit(value, "Anteprima", 0);
  return found;
}

export function makePreviewHtml(input: {
  jobId: string;
  option: MockupOption;
  previews: unknown;
  configuration: unknown;
}): string {
  const title = `${input.option.name} · riferimento visivo`;
  const images = collectPreviewImages(input.previews);
  const imageMarkup = images.length
    ? images.map(({ label, src }) => `<figure><img src="${htmlEscape(src)}" alt="${htmlEscape(label)}"><figcaption>${htmlEscape(label)}</figcaption></figure>`).join("\n")
    : `<p class="empty">Il renderer non ha restituito immagini riconoscibili. Il payload disponibile è riportato nei dettagli.</p>`;
  const payload = JSON.stringify({
    jobId: input.jobId,
    option: input.option,
    configuration: input.configuration,
  }, null, 2).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${htmlEscape(title)}</title>
<style>
  :root{color-scheme:light;--ink:#283b3b;--muted:#657574;--line:#d8e0da;--paper:#f5f6ef;--accent:#52746b}
  *{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
  main{max-width:1080px;margin:0 auto;padding:34px 22px 56px}header{border-bottom:1px solid var(--line);padding-bottom:20px;margin-bottom:22px}
  .eyebrow{font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--accent)}
  h1{font-size:clamp(24px,4vw,36px);line-height:1.15;margin:7px 0 5px}header p{margin:0;color:var(--muted)}
  .notice{padding:13px 15px;border:1px solid #d7c48d;border-left:4px solid #b28d45;border-radius:6px;background:#fbf6e7;margin:22px 0}
  .notice strong{display:block;margin-bottom:2px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
  figure{margin:0;background:#fff;border:1px solid var(--line);border-radius:8px;overflow:hidden}img{display:block;width:100%;height:auto;min-height:100px;object-fit:contain;background:#e9ece6}
  figcaption{padding:9px 12px;font-size:13px;color:var(--muted)}.empty{padding:15px;background:#fff;border:1px solid var(--line);border-radius:8px}
  details{margin-top:24px;border-top:1px solid var(--line);padding-top:14px}summary{cursor:pointer;font-weight:650}pre{overflow:auto;padding:14px;border-radius:7px;background:#e9ece6;font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
  footer{margin-top:28px;color:var(--muted);font-size:12px}@media(max-width:520px){main{padding:24px 15px 40px}}
</style>
</head>
<body><main>
<header><div class="eyebrow">Studio · mockup rapido</div><h1>${htmlEscape(title)}</h1><p>Modello: ${htmlEscape(input.option.name)} · Laboratorio: ${htmlEscape(input.option.labName)}</p></header>
<aside class="notice"><strong>Riferimento visivo — non è un file di produzione</strong>Questa anteprima serve solo per consultazione operativa. Non sostituisce i file esecutivi richiesti dal laboratorio.</aside>
<section class="grid" aria-label="Viste del mockup">${imageMarkup}</section>
<details><summary>Dettagli modello e configurazione</summary><pre>${htmlEscape(payload)}</pre></details>
<footer>Job ${htmlEscape(input.jobId)} · Generato ${htmlEscape(new Date().toLocaleString("it-IT"))}</footer>
</main></body></html>`;
}

function createRequestId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function QuickMockupPanel({
  jobId,
  options,
  shipments,
  attach,
  catalogLoading = false,
  catalogError = false,
}: QuickMockupPanelProps) {
  const [selectedKey, setSelectedKey] = useState("");
  const [generation, setGeneration] = useState(0);
  const [ready, setReady] = useState(false);
  const [rendererError, setRendererError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [previewFile, setPreviewFile] = useState<File | null>(null);
  const [selectedShipmentId, setSelectedShipmentId] = useState("");
  const [attaching, setAttaching] = useState(false);
  const [attachMessage, setAttachMessage] = useState("");
  const frameRef = useRef<HTMLIFrameElement>(null);
  const requestRef = useRef<{
    id: string;
    resolve: (value: { previews: unknown; configuration: unknown }) => void;
    reject: (error: Error) => void;
    timeout: number;
  } | null>(null);
  const loadTimerRef = useRef<number | null>(null);

  const selected = options.find(option => `${option.labId}/${option.id}` === selectedKey) || null;
  const shipmentChoices = useMemo(
    () => shipments.filter(
      shipment => shipment.jobId === jobId && !!selected?.labId && shipment.labId === selected.labId,
    ),
    [jobId, selected?.labId, shipments],
  );

  useEffect(() => {
    if (!options.length) {
      setSelectedKey("");
      return;
    }
    if (!options.some(option => `${option.labId}/${option.id}` === selectedKey)) {
      setSelectedKey(`${options[0].labId}/${options[0].id}`);
    }
  }, [options, selectedKey]);

  useEffect(() => {
    if (selectedShipmentId && !shipmentChoices.some(shipment => shipment.id === selectedShipmentId)) {
      setSelectedShipmentId("");
    }
  }, [selectedShipmentId, shipmentChoices]);

  useEffect(() => {
    setReady(false);
    setRendererError("");
    setExportError("");
    setPreviewFile(null);
    setAttachMessage("");
    if (loadTimerRef.current !== null) window.clearTimeout(loadTimerRef.current);
    if (!selected) return;
    loadTimerRef.current = window.setTimeout(() => {
      setRendererError("Il renderer non ha risposto. Ricarica l’anteprima e riprova.");
    }, READY_TIMEOUT_MS);
    return () => {
      if (loadTimerRef.current !== null) window.clearTimeout(loadTimerRef.current);
    };
  }, [selected, generation]);

  const postApply = useCallback(() => {
    if (!selected || !frameRef.current?.contentWindow) return;
    const { rendererPath: _rendererPath, ...option } = selected;
    frameRef.current.contentWindow.postMessage(
      { channel: CHANNEL, type: "apply", option, readOnly: false },
      window.location.origin,
    );
  }, [selected]);

  const applyDriveImage = useCallback((slot: QuickMockupPhotoSlot, blob: Blob, file: { fileId: string; name: string }) => {
    if (!selected || !ready || !frameRef.current?.contentWindow) return;
    const imagePayload = buildQuickMockupApplyPayload(selected.rendererPath, slot, blob, file);
    if (!imagePayload) return;
    frameRef.current.contentWindow.postMessage(
      { channel: CHANNEL, type: "apply", ...imagePayload },
      window.location.origin,
    );
  }, [ready, selected]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin ||
        event.source !== frameRef.current?.contentWindow ||
        event.data?.channel !== CHANNEL
      ) return;

      if (event.data.type === "ready") {
        if (loadTimerRef.current !== null) window.clearTimeout(loadTimerRef.current);
        loadTimerRef.current = null;
        setReady(true);
        setRendererError("");
        postApply();
      }
      if (event.data.type === "fatal-error") {
        setReady(false);
        setRendererError("Il renderer ha interrotto l’anteprima. Ricarica il modello e riprova.");
        const pending = requestRef.current;
        if (pending) {
          window.clearTimeout(pending.timeout);
          pending.reject(new Error("Il renderer ha interrotto l’esportazione."));
          requestRef.current = null;
        }
      }
      if (event.data.type === "change") {
        setPreviewFile(null);
        setAttachMessage("");
      }
      const pending = requestRef.current;
      if (event.data.type === "exported" && pending && event.data.requestId === pending.id) {
        window.clearTimeout(pending.timeout);
        pending.resolve({
          previews: event.data.previews,
          configuration: event.data.configuration,
        });
        requestRef.current = null;
      }
      if (event.data.type === "export-error" && pending && event.data.requestId === pending.id) {
        window.clearTimeout(pending.timeout);
        pending.reject(new Error("Il renderer non è riuscito a esportare le viste."));
        requestRef.current = null;
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [postApply]);

  useEffect(() => () => {
    const pending = requestRef.current;
    if (pending) {
      window.clearTimeout(pending.timeout);
      pending.reject(new Error("Esportazione annullata."));
      requestRef.current = null;
    }
  }, []);

  const handleExport = async () => {
    const target = frameRef.current?.contentWindow;
    if (!selected || !ready || !target || exporting) return;
    setExporting(true);
    setExportError("");
    try {
      const result = await new Promise<{ previews: unknown; configuration: unknown }>((resolve, reject) => {
        const id = createRequestId();
        const timeout = window.setTimeout(() => {
          if (requestRef.current?.id === id) requestRef.current = null;
          reject(new Error("L’esportazione è scaduta. Verifica che il renderer sia pronto e riprova."));
        }, EXPORT_TIMEOUT_MS);
        requestRef.current = { id, resolve, reject, timeout };
        target.postMessage({ channel: CHANNEL, type: "export", requestId: id }, window.location.origin);
      });
      const { rendererPath: _rendererPath, ...option } = selected;
      const html = makePreviewHtml({ jobId, option, ...result });
      setPreviewFile(new File(
        [html],
        `mockup-${fileSafeName(selected.name)}-${fileSafeName(jobId)}.html`,
        { type: "text/html;charset=utf-8" },
      ));
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "Esportazione non riuscita. Riprova.");
    } finally {
      setExporting(false);
    }
  };

  const downloadPreview = () => {
    if (!previewFile) return;
    const url = URL.createObjectURL(previewFile);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = previewFile.name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const attachPreview = async () => {
    if (!previewFile || !selectedShipmentId || attaching) return;
    setAttaching(true);
    setAttachMessage("");
    try {
      await attach(selectedShipmentId, previewFile);
      setAttachMessage("Anteprima allegata alla spedizione selezionata.");
    } catch (error) {
      setAttachMessage(error instanceof Error ? error.message : "Allegato non riuscito. Riprova.");
    } finally {
      setAttaching(false);
    }
  };

  const rendererUrl = selected
    ? `${import.meta.env.BASE_URL}mockups/${selected.rendererPath.replace(/^\/+/, "")}`
    : "";

  return (
    <section className="overflow-hidden rounded-lg border border-[#d8e0da] bg-[#fbfcf8] shadow-sm" aria-labelledby="quick-mockup-title" data-testid="quick-mockup-panel">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#e1e7e1] bg-[#f1f4ed] px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-[#d1ddd2] bg-[#e6eee6] text-[#48675f]">
            <Box className="h-[18px] w-[18px]" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="quick-mockup-title" className="text-base font-semibold leading-5 text-[#283b3b]">Mockup rapido</h2>
                <p className="mt-1 text-xs leading-5 text-[#657574]">Scegli modello, tessuto e colore nel viewer 3D; senza creare un fotolibro.</p>
          </div>
        </div>
        {options.length > 0 && (
          <div className="w-full sm:w-[min(100%,330px)]">
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-[0.08em] text-[#657574]" htmlFor="quick-mockup-option">
              Modello disponibile
            </label>
            <Select
              value={selectedKey}
              onValueChange={value => {
                setSelectedKey(value);
                setGeneration(current => current + 1);
              }}
            >
              <SelectTrigger id="quick-mockup-option" className="h-9 border-[#d2dcd4] bg-white text-sm" data-testid="quick-mockup-option">
                <SelectValue placeholder="Scegli un modello" />
              </SelectTrigger>
              <SelectContent>
                {options.map(option => (
                  <SelectItem key={`${option.labId}/${option.id}`} value={`${option.labId}/${option.id}`}>
                    {option.name} · {option.labName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {!options.length ? (
        <div className="flex items-start gap-3 px-5 py-6 text-sm text-[#657574]" data-testid="quick-mockup-empty">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#8b7957]" aria-hidden="true" />
          <p>
            {catalogLoading
              ? "Caricamento dei modelli disponibili…"
              : catalogError
                ? "Impossibile caricare i cataloghi dei laboratori. Ricarica la pagina e riprova."
                : "Nessun modello disponibile per questo lavoro."}
          </p>
        </div>
      ) : selected ? (
        <div className="grid min-w-0 lg:grid-cols-[minmax(0,1fr)_290px]">
          <div className="min-w-0 border-b border-[#e1e7e1] p-3 sm:p-4 lg:border-b-0 lg:border-r">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-[#283b3b]">{selected.name}</p>
                <p className="truncate text-xs text-[#657574]">{selected.labName} · scegli tessuto e colore direttamente nel viewer</p>
              </div>
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${rendererError ? "bg-[#f9e9e5] text-[#8b4035]" : ready ? "bg-[#e4efe6] text-[#426c53]" : "bg-[#ecefe9] text-[#697673]"}`} role="status" aria-live="polite">
                {rendererError ? <AlertCircle className="h-3.5 w-3.5" /> : ready ? <Check className="h-3.5 w-3.5" /> : <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                {rendererError ? "Renderer non disponibile" : ready ? "Pronto" : "Caricamento renderer…"}
              </span>
            </div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#e0e6df] bg-[#f5f7f2] px-3 py-2">
              <p className="min-w-0 flex-1 text-xs leading-5 text-[#657574]">
                Foto temporanee per valutare l’aspetto del modello. Nessuna immagine viene salvata.
              </p>
              <QuickMockupDrivePicker
                jobId={jobId}
                labId={selected.labId}
                rendererPath={selected.rendererPath}
                shipments={shipments}
                onApply={applyDriveImage}
                disabled={!ready || !!rendererError}
              />
            </div>
            <div className="relative min-h-[300px] overflow-hidden rounded-md border border-[#d9e0da] bg-[#e9ede7] sm:min-h-[390px]">
              {rendererUrl && !rendererError && (
                <iframe
                  key={`${selected.labId}/${selected.id}/${generation}`}
                  ref={frameRef}
                  title={`Anteprima 3D ${selected.name}`}
                  src={rendererUrl}
                  sandbox="allow-scripts allow-same-origin allow-downloads"
                  onError={() => setRendererError("Impossibile caricare il renderer. Controlla il modello e riprova.")}
                  className="absolute inset-0 h-full min-h-[300px] w-full border-0 sm:min-h-[390px]"
                  data-testid="quick-mockup-renderer"
                />
              )}
              {rendererError && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-5 text-center">
                  <AlertCircle className="h-6 w-6 text-[#9b554b]" aria-hidden="true" />
                  <p className="max-w-sm text-sm text-[#75453e]" role="alert">{rendererError}</p>
                  <Button type="button" size="sm" variant="outline" onClick={() => {
                    setRendererError("");
                    setReady(false);
                    setGeneration(current => current + 1);
                  }}>
                    <RefreshCw className="mr-2 h-4 w-4" /> Ricarica renderer
                  </Button>
                </div>
              )}
              {!ready && !rendererError && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#e9ede7]/75">
                  <div className="flex items-center gap-2 rounded-md border border-[#d9e0da] bg-[#fbfcf8] px-3 py-2 text-xs font-medium text-[#586a67] shadow-sm">
                    <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                    Avvio del modello 3D
                  </div>
                </div>
              )}
            </div>
          </div>

          <aside className="min-w-0 space-y-4 p-4 sm:p-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#657574]">Esporta una vista</p>
              <p className="mt-1.5 text-xs leading-5 text-[#657574]">
                Genera un file HTML consultabile o allegalo a una spedizione esistente.
              </p>
            </div>
            <div className="rounded-md border border-[#ddc98e] bg-[#fbf7e9] px-3 py-2.5 text-xs leading-[1.5] text-[#665a3d]">
              <strong className="block text-[#554a31]">Solo riferimento visivo</strong>
              Il file non è un esecutivo di stampa né un file di produzione.
            </div>
            <Button
              type="button"
              className="w-full bg-[#48675f] text-white hover:bg-[#39564f]"
              onClick={handleExport}
              disabled={!ready || !!rendererError || exporting}
              data-testid="quick-mockup-export"
            >
              {exporting ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <ExternalLink className="mr-2 h-4 w-4" />}
              {exporting ? "Generazione anteprima…" : "Genera anteprima HTML"}
            </Button>
            {exportError && (
              <div className="space-y-2 rounded-md border border-[#e6c8c1] bg-[#fcf0ed] p-3 text-xs text-[#80483f]" role="alert">
                <p className="flex gap-2"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{exportError}</p>
                <Button type="button" size="sm" variant="outline" className="h-7 border-[#d9b7af] bg-white text-[#75453e]" onClick={handleExport} disabled={!ready || exporting}>
                  Riprova esportazione
                </Button>
              </div>
            )}
            {previewFile && (
              <div className="space-y-3 rounded-md border border-[#d9e3da] bg-white p-3" data-testid="quick-mockup-generated-file">
                <div className="flex items-start gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#4c795a]" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#354d42]">Anteprima pronta</p>
                    <p className="mt-0.5 break-all text-[11px] text-[#687673]">{previewFile.name}</p>
                  </div>
                </div>
                <Button type="button" size="sm" variant="outline" className="w-full border-[#ccd8cf] text-[#405b51]" onClick={downloadPreview} data-testid="quick-mockup-download">
                  <ArrowDownToLine className="mr-2 h-4 w-4" /> Scarica HTML
                </Button>
                <div className="space-y-2 border-t border-[#edf0eb] pt-3">
                  <label htmlFor="quick-mockup-shipment" className="block text-xs font-medium text-[#4e605d]">Allega a spedizione esistente</label>
                  <Select value={selectedShipmentId} onValueChange={value => {
                    setSelectedShipmentId(value);
                    setAttachMessage("");
                  }}>
                    <SelectTrigger id="quick-mockup-shipment" className="h-9 bg-white text-xs" data-testid="quick-mockup-shipment">
                      <SelectValue placeholder="Seleziona spedizione" />
                    </SelectTrigger>
                    <SelectContent>
                      {shipmentChoices.length ? shipmentChoices.map(shipment => (
                        <SelectItem key={shipment.id} value={shipment.id}>
                          {(shipment.descrizione || "Spedizione")} · {shipment.labNome || "Laboratorio"}
                        </SelectItem>
                      )) : (
                        <SelectItem value="__no_shipments__" disabled>Nessuna spedizione disponibile</SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="w-full border-[#ccd8cf] text-[#405b51]"
                    onClick={attachPreview}
                    disabled={!selectedShipmentId || selectedShipmentId === "__no_shipments__" || attaching}
                    data-testid="quick-mockup-attach"
                  >
                    {attaching ? <LoaderCircle className="mr-2 h-4 w-4 animate-spin" /> : <PackagePlus className="mr-2 h-4 w-4" />}
                    {attaching ? "Allegato in corso…" : "Allega anteprima"}
                  </Button>
                  {attachMessage && <p className="text-xs leading-5 text-[#536a5a]" role="status">{attachMessage}</p>}
                   {shipmentChoices.length === 0 && (
                     <p className="text-[11px] leading-4 text-[#7b8177]">
                       Crea una spedizione diretta per {selected.labName} e seleziona lo stesso laboratorio per allegare questo mockup.
                     </p>
                   )}
                </div>
              </div>
            )}
          </aside>
        </div>
      ) : null}
    </section>
  );
}
