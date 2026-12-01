/** Read-only association resolution. Names never establish ownership. */
export function resolvePhotobookLinks(book: any, gallery: any, shipments: any[]) {
  const warnings: string[] = [];
  const jobIds = new Set<string>();
  if (book.jobId) jobIds.add(book.jobId);
  const override = book.associationOverride;
  const galleryOverride = override?.jobId === book.jobId && override?.galleryId === book.galleryId
    && override?.galleryJobId === gallery?.jobId;
  if (gallery?.jobId && !galleryOverride) jobIds.add(gallery.jobId);
  const related = shipments.filter(s => s.photobookId === book.id || s.id === book.labShipmentId);
  for (const shipment of related) {
    if (shipment.jobId) jobIds.add(shipment.jobId);
    if (shipment.photobookId && shipment.photobookId !== book.id) {
      warnings.push('La spedizione indicata appartiene a un altro fotolibro.');
    }
  }
  if (book.galleryId && !gallery) warnings.push('La galleria associata non è più disponibile.');
  if (book.labShipmentId && !related.some(s => s.id === book.labShipmentId)) {
    warnings.push('La spedizione collegata non è più disponibile.');
  }
  if (related.length > 1) warnings.push('Più spedizioni collegate: verifica quale utilizzare, senza creare un nuovo invio.');
  if (jobIds.size > 1) warnings.push('Lavoro, galleria e spedizione hanno collegamenti discordanti.');
  const shipment = related.find(s => s.id === book.labShipmentId) || (related.length === 1 ? related[0] : null);
  if (shipment && !shipment.photobookId) warnings.push('La spedizione non conferma il collegamento al fotolibro: verifica i dati storici.');
  return {
    operationalJobId: jobIds.size === 1 ? [...jobIds][0] : null,
    associationJobIds: [...jobIds],
    associationWarnings: warnings,
    associatedShipmentIds: related.map(s => s.id),
    operationalShipmentId: warnings.length ? null : shipment?.id || null,
  };
}

export async function readPhotobookOperations(db: any) {
  const [books, shipments] = await Promise.all([
    db.collection('photobooks').get(),
    db.collection('labShipments').get(),
  ]);
  const entries = books.docs.map((d: any) => ({ id: d.id, ...d.data() }));
  const galleryIds = [...new Set<string>(entries.map((b: any) => b.galleryId).filter(Boolean))];
  const linkedShipmentIds = [...new Set<string>(entries.map((b: any) => b.labShipmentId).filter(Boolean))];
  const shipmentMap = new Map<string, any>(shipments.docs.map((d: any) => [d.id, { id: d.id, ...d.data() }]));
  const [galleries, extraShipments] = await Promise.all([
    Promise.all(galleryIds.map(id => db.collection('galleries').doc(id).get())),
    Promise.all(linkedShipmentIds.filter(id => !shipmentMap.has(id)).map(id => db.collection('labShipments').doc(id).get())),
  ]);
  for (const d of extraShipments) if (d.exists) shipmentMap.set(d.id, { id: d.id, ...d.data() });
  const galleryMap = new Map(galleries.filter(d => d.exists).map(d => [d.id, d.data()]));
  return entries.map((book: any) => ({
    ...book,
    ...resolvePhotobookLinks(book, galleryMap.get(book.galleryId), [...shipmentMap.values()]),
  }));
}
