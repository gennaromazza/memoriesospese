import type { LabShipment } from "@shared/lab-types";
import { tsToDate } from "./labShipments";

export function shipmentHasManualDispatch(shipment: LabShipment): boolean {
  return shipment.manualDispatch?.source === "studio_confirmation"
    && shipment.manualDispatch.emailSentManually === true;
}

export function shipmentDispatchLabel(shipment: LabShipment): string {
  if (shipmentHasManualDispatch(shipment)) return "Invio manuale registrato";
  const sentAt = tsToDate(shipment.sentAt);
  return sentAt
    ? `Email ${sentAt.toLocaleDateString("it-IT", { day: "2-digit", month: "short", timeZone: "Europe/Rome" })}`
    : "Da inviare";
}

export function shipmentDispatchCounts(shipments: LabShipment[]) {
  const manual = shipments.filter(shipmentHasManualDispatch).length;
  const email = shipments.filter(shipment => !shipmentHasManualDispatch(shipment) && !!shipment.sentAt).length;
  return { manual, email, pending: shipments.length - manual - email };
}

export function shipmentHasNewFiles(shipment: LabShipment) {
  // The platform's old file inventory is not authoritative after a manual replacement.
  if (shipmentHasManualDispatch(shipment)) return false;
  const sentAt = tsToDate(shipment.sentAt)?.getTime();
  return sentAt != null && (shipment.files || []).some(file =>
    (tsToDate(file.uploadedAt)?.getTime() ?? 0) > sentAt,
  );
}

/** Keep a single shipment open for convenience; show multiple shipments compactly by default. */
export function defaultExpandedShipmentId(shipments: LabShipment[]): string | null {
  return shipments.length === 1 ? shipments[0].id : null;
}

/** A repeatable golden-angle hue keeps shipment accents distinct and stable. */
export function shipmentAccentHue(sequence: number): number {
  return (((Math.max(1, Math.floor(sequence)) - 1) * 137.508) % 360 + 360) % 360;
}

/** Stable creation numbers, with the most recently active shipment first. */
export function shipmentPresentation(shipments: LabShipment[]) {
  const created = [...shipments].sort((a, b) =>
    (tsToDate(a.createdAt)?.getTime() ?? 0) - (tsToDate(b.createdAt)?.getTime() ?? 0)
    || a.id.localeCompare(b.id),
  );
  const numbers = new Map(created.map((shipment, index) => [shipment.id, index + 1]));
  return created.sort((a, b) =>
    (tsToDate(b.sentAt || b.createdAt)?.getTime() ?? 0)
      - (tsToDate(a.sentAt || a.createdAt)?.getTime() ?? 0)
    || b.id.localeCompare(a.id),
  ).map(shipment => ({ shipment, sequence: numbers.get(shipment.id)! }));
}
