import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { LabShipment, LabShipmentStatus } from '@shared/lab-types';
import { LAB_SHIPMENT_STATUS_LABELS } from '@shared/lab-types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { queryClient } from '@/lib/queryClient';
import { setShipmentCost, updateShipment } from '@/lib/labShipments';
import { refreshPhotobookOperations } from '@/lib/photobook-operations';

const statuses: LabShipmentStatus[] = ['da_inviare', 'inviato', 'in_stampa', 'ricevuto'];

/** Accounting and operational progression remain available even after an external send. */
export default function PhotobookShipmentOperations({ shipment }: { shipment: LabShipment }) {
  const [amount, setAmount] = useState(shipment.costoImporto == null ? '' : String(shipment.costoImporto));
  useEffect(() => {
    setAmount(shipment.costoImporto == null ? '' : String(shipment.costoImporto));
  }, [shipment.id, shipment.costoImporto]);
  const refresh = async (updated: LabShipment) => {
    queryClient.setQueryData(['/api/lab-shipments', shipment.id], updated);
    await refreshPhotobookOperations();
    if (shipment.jobId) {
      void queryClient.invalidateQueries({ queryKey: ['jobs', shipment.jobId] });
      void queryClient.invalidateQueries({ queryKey: ['/api/jobs', shipment.jobId] });
    }
    void queryClient.invalidateQueries({ queryKey: ['/api/labs/costs-report'] });
  };
  const statusMutation = useMutation({
    mutationFn: (status: LabShipmentStatus) => updateShipment(shipment.id, { status }),
    onSuccess: refresh,
  });
  const costMutation = useMutation({
    mutationFn: () => {
      const value = Number(amount.trim().replace(',', '.'));
      if (!amount.trim() || !Number.isFinite(value) || value < 0) throw new Error('Inserisci un costo valido, maggiore o uguale a zero.');
      return setShipmentCost(shipment.id, value);
    },
    onSuccess: refresh,
  });
  const blocked = !!shipment.mockupDispatching
    || ['uploading', 'needs_review'].includes(shipment.mockupTransfer?.status || '');
  const busy = statusMutation.isPending || costMutation.isPending;
  return <section className="rounded border p-3 space-y-3 text-sm" aria-label="Stato e costo laboratorio">
    <label className="block space-y-1">
      <span>Stato spedizione</span>
      <select className="block w-full rounded border p-2" value={shipment.status}
        aria-label="Stato spedizione" disabled={blocked || busy || shipment.status === 'scaduto'}
        onChange={event => statusMutation.mutate(event.target.value as LabShipmentStatus)}>
        {statuses.map(status => <option key={status} value={status}>{LAB_SHIPMENT_STATUS_LABELS[status]}</option>)}
        {shipment.status === 'scaduto' && <option value="scaduto">Scaduto</option>}
      </select>
    </label>
    <p className="text-xs text-muted-foreground">Cambiare stato non invia email e non registra automaticamente un nuovo invio al laboratorio.</p>
    {shipment.jobId ? <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 space-y-1">
        <span>Costo fornitore (€)</span>
        <Input aria-label="Costo fornitore (€)" inputMode="decimal" value={amount}
          disabled={blocked || busy} onChange={event => { setAmount(event.target.value); costMutation.reset(); }} />
      </label>
      <Button size="sm" variant="outline" disabled={blocked || busy || !amount.trim()}
        onClick={() => costMutation.mutate()}>Salva costo laboratorio</Button>
    </div> : <p className="text-xs text-muted-foreground">Il costo sul lavoro richiede una spedizione collegata a un lavoro. Nessun lavoro fittizio verrà creato.</p>}
    {costMutation.isSuccess && <p role="status">Costo laboratorio salvato sul lavoro.</p>}
    {statusMutation.isSuccess && <p role="status">Stato spedizione aggiornato.</p>}
    {(statusMutation.isError || costMutation.isError) && <p role="alert" className="text-destructive">
      {statusMutation.error?.message || costMutation.error?.message}
    </p>}
  </section>;
}
