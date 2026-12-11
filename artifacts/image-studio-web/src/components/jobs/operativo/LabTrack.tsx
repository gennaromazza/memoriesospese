import { useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { Printer, Plus, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import LabShipmentItem from "./LabShipmentItem";
import QuickMockupPanel from "./QuickMockupPanel";
import { getJobShipments, createShipment, uploadFileToShipment } from "@/lib/labShipments";
import { getAllLabs } from "@/lib/labs";
import { listPhotobookOperationsForJob } from "@/lib/photobooks";
import { defaultExpandedShipmentId, shipmentPresentation, shipmentDispatchCounts } from "@/lib/lab-shipment-feedback";
import { buildQuickMockupOptions } from "@/lib/quick-mockup-options";
import {
  LAB_SHIPMENT_DEFAULT_EXPIRY_DAYS,
  type LabShipment,
  type Lab,
} from "@shared/lab-types";

interface LabTrackProps {
  jobId: string;
}

/**
 * Traccia operativa "Laboratorio di stampa": spedizioni file verso i laboratori.
 */
export default function LabTrack({ jobId }: LabTrackProps) {
  const { toast } = useToast();
  const queryKey = ["/api/lab-shipments/job", jobId];

  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedShipmentId, setSelectedShipmentId] = useState<string | null | undefined>(
    undefined,
  );
  const [descrizione, setDescrizione] = useState("");
  const [labId, setLabId] = useState("");
  const [expiryDays, setExpiryDays] = useState(
    String(LAB_SHIPMENT_DEFAULT_EXPIRY_DAYS),
  );

  const shipmentsQuery = useQuery<LabShipment[]>({
    queryKey,
    queryFn: () => getJobShipments(jobId),
    refetchInterval: query => query.state.data?.some(shipment =>
      shipment.pageTransfer?.status === 'running' || shipment.mockupDispatching) ? 2500 : false,
  });
  const booksQuery = useQuery({
    queryKey: ['/api/photobooks', 'mockup-jobs', jobId],
    queryFn: () => listPhotobookOperationsForJob(jobId),
    staleTime: 0,
  });

  const labsQuery = useQuery<Lab[]>({
    queryKey: ["/api/labs", { attiviOnly: true }],
    queryFn: () => getAllLabs(true),
  });

  const createMut = useMutation({
    mutationFn: () =>
      createShipment({
        jobId,
        descrizione: descrizione.trim() || undefined,
        labId: labId || undefined,
        expiryDays: parseInt(expiryDays, 10) || LAB_SHIPMENT_DEFAULT_EXPIRY_DAYS,
      }),
    onSuccess: () => {
      toast({
        title: "Spedizione creata",
        description: "Ora puoi caricare i file e inviare il link.",
      });
      setDialogOpen(false);
      setDescrizione("");
      setLabId("");
      setExpiryDays(String(LAB_SHIPMENT_DEFAULT_EXPIRY_DAYS));
      queryClient.invalidateQueries({ queryKey });
    },
    onError: (e: any) =>
      toast({
        title: "Errore",
        description: e.message,
        variant: "destructive",
      }),
  });

  const representedIds = new Set((booksQuery.data || [])
    .flatMap(book => book.associatedShipmentIds || (book.labShipmentId ? [book.labShipmentId] : [])));
  const shipments = (shipmentsQuery.data || []).filter(shipment => !representedIds.has(shipment.id));
  const labs = labsQuery.data || [];
  const quickMockupOptions = useMemo(() => buildQuickMockupOptions(labs), [labs]);
  const shipmentCards = useMemo(() => shipmentPresentation(shipments), [shipments]);
  const defaultShipmentId = defaultExpandedShipmentId(
    shipmentCards.map(({ shipment }) => shipment),
  );
  const expandedShipmentId =
    selectedShipmentId === undefined
      ? defaultShipmentId
      : selectedShipmentId !== null &&
          shipmentCards.some(({ shipment }) => shipment.id === selectedShipmentId)
        ? selectedShipmentId
        : selectedShipmentId === null
          ? null
          : defaultShipmentId;
  const dispatchCounts = shipmentDispatchCounts(shipments);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold text-gray-900">
          <Printer className="h-5 w-5 text-[#8b5a3c]" />
          Invii diretti al laboratorio
        </h3>
        <Button
          size="sm"
          onClick={() => setDialogOpen(true)}
          className="bg-[#8b5a3c] hover:bg-[#6b4a2c] text-white"
          data-testid="button-new-shipment"
        >
          <Plus className="h-4 w-4 mr-1" />
          Nuovo invio diretto
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">Carica e invia i file direttamente: il mockup rapido è facoltativo. Non serve creare un fotolibro né avviare una revisione cliente. Gli invii collegati a un fotolibro si gestiscono nella sua scheda.</p>
      <QuickMockupPanel
        jobId={jobId}
        options={quickMockupOptions}
        shipments={shipments.filter(shipment => shipment.sourceType !== "photobook" && !shipment.photobookId)}
        catalogLoading={labsQuery.isLoading}
        catalogError={labsQuery.isError}
        attach={async (shipmentId, file) => {
          await uploadFileToShipment(shipmentId, file, undefined, "other");
          await queryClient.invalidateQueries({ queryKey });
          toast({
            title: "Anteprima mockup allegata",
            description: "Il file è stato aggiunto alla spedizione. L’invio al laboratorio resta manuale.",
          });
        }}
      />
      {shipments.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground" data-testid="shipment-summary" aria-live="polite">
          <span className="font-medium text-foreground">{shipments.length} spedizioni</span>
          <span aria-hidden="true">·</span>
          <span>{dispatchCounts.email} con email inviata dalla piattaforma</span>
          {dispatchCounts.manual > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>{dispatchCounts.manual} con invio manuale registrato</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{dispatchCounts.pending} da inviare</span>
        </div>
      )}

      {shipmentsQuery.isLoading ? (
        <div className="flex items-center gap-2 text-sm text-gray-500 py-4">
          <Loader2 className="h-4 w-4 animate-spin" />
          Caricamento spedizioni...
        </div>
      ) : shipments.length === 0 ? (
        <p className="text-sm text-gray-400 italic py-2">
          Nessuna spedizione. Crea una spedizione per inviare i file di stampa al
          laboratorio.
        </p>
      ) : (
        <div className="space-y-2">
          {shipmentCards.map(({ shipment, sequence }) => (
            shipment.sourceType === 'photobook' || shipment.photobookId ? (
              <div key={shipment.id} role="alert" className="rounded border border-amber-400 p-3 text-sm">
                <p>{shipment.descrizione || 'Spedizione fotolibro'} · Collegamento da verificare nella sezione Fotolibri. Nessun nuovo invio necessario.</p>
                <a className="underline" href="/admin?tab=photobooks">Apri Fotolibri</a>
              </div>
            ) : <LabShipmentItem
              key={shipment.id}
              shipment={shipment}
              labs={labs}
              jobId={jobId}
              sequence={sequence}
              expanded={expandedShipmentId === shipment.id}
              onToggle={() =>
                setSelectedShipmentId(
                  expandedShipmentId === shipment.id ? null : shipment.id,
                )
              }
            />
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nuova spedizione laboratorio</DialogTitle>
            <DialogDescription>
              Crea una spedizione per inviare i file di stampa a un laboratorio.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="ship-desc">Descrizione (opzionale)</Label>
              <Input
                id="ship-desc"
                value={descrizione}
                onChange={(e) => setDescrizione(e.target.value)}
                placeholder="Es. Album 30x40, stampe fine art..."
                data-testid="input-shipment-desc"
              />
            </div>
            <div>
              <Label>Laboratorio</Label>
              <Select value={labId} onValueChange={setLabId}>
                <SelectTrigger data-testid="select-new-shipment-lab">
                  <SelectValue placeholder="Seleziona laboratorio (opzionale)" />
                </SelectTrigger>
                <SelectContent>
                  {labs.length === 0 ? (
                    <SelectItem value="__none__" disabled>
                      Nessun laboratorio attivo in anagrafica
                    </SelectItem>
                  ) : (
                    labs.map((lab) => (
                      <SelectItem key={lab.id} value={lab.id}>
                        {lab.nome}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="ship-expiry">
                Giorni prima dell'eliminazione automatica
              </Label>
              <Input
                id="ship-expiry"
                type="number"
                min="1"
                value={expiryDays}
                onChange={(e) => setExpiryDays(e.target.value)}
                data-testid="input-shipment-expiry"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              Annulla
            </Button>
            <Button
              onClick={() => createMut.mutate()}
              disabled={createMut.isPending}
              className="bg-[#8b5a3c] hover:bg-[#6b4a2c] text-white"
              data-testid="button-create-shipment"
            >
              {createMut.isPending ? (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              ) : null}
              Crea spedizione
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
