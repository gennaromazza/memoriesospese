import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { LabShipment } from "@shared/lab-types";
import { tsToDate } from "@/lib/labShipments";
import { shipmentHasNewFiles, shipmentHasManualDispatch } from "@/lib/lab-shipment-feedback";

export default function LabSendFeedback({
  shipment,
  pending,
  error,
  manualDriveConfirmationRequired = false,
  onConfirmManualDriveFiles,
}: {
  shipment: LabShipment;
  pending: boolean;
  error?: Error | null;
  manualDriveConfirmationRequired?: boolean;
  onConfirmManualDriveFiles?: () => void;
}) {
  const sentAt = tsToDate(shipment.sentAt);
  const isManualDispatch = shipmentHasManualDispatch(shipment);
  return (
    <div className="space-y-2 text-xs" data-testid={`send-feedback-${shipment.id}`}>
      {pending && (
        <p role="status" className="flex items-center gap-2 rounded border border-blue-200 bg-blue-50 p-2 text-blue-800">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          Invio email in corso… Attendi prima di inviare di nuovo.
        </p>
      )}
      {error && !pending && (
        <p role="alert" className="flex items-start gap-2 rounded border border-red-200 bg-red-50 p-2 text-red-800">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Invio non confermato: {error.message}
        </p>
      )}
      {manualDriveConfirmationRequired && (
        <div role="alert" className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3 text-amber-950" data-testid="manual-drive-files-warning">
          <p>
            Il mockup non può essere allegato automaticamente a questa spedizione.
            Apri la cartella Drive e verifica che contenga tutti i file corretti per questo lavoro e per il laboratorio selezionato.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending || !onConfirmManualDriveFiles}
            onClick={onConfirmManualDriveFiles}
            data-testid="button-confirm-manual-drive-files"
          >
            Ho verificato Drive: invia il link
          </Button>
        </div>
      )}
      {isManualDispatch && (
        <p className="flex items-start gap-2 rounded border border-green-200 bg-green-50 p-2 text-green-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          Invio manuale registrato: lo studio ha confermato l’email inviata esternamente al laboratorio.
          Non occorre ripetere l’invio dalla piattaforma.
        </p>
      )}
      {sentAt && !isManualDispatch && (
        <p className="flex items-start gap-2 rounded border border-green-200 bg-green-50 p-2 text-green-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          Ultima email inviata{shipment.labNome ? ` a ${shipment.labNome}` : ""}: {sentAt.toLocaleString("it-IT", { timeZone: "Europe/Rome" })}.
        </p>
      )}
      {shipmentHasNewFiles(shipment) && (
        <p role="status" className="flex items-start gap-2 rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          File aggiunti dopo l’ultima email. Il link Drive è aggiornato; reinvia l’email per avvisare il laboratorio.
        </p>
      )}
    </div>
  );
}
