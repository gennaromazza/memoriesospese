import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { LabShipment } from "@shared/lab-types";

vi.mock("@/lib/labShipments", () => ({
  tsToDate: (value: unknown) => value ? new Date(value as string) : null,
}));

import LabSendFeedback from "./LabSendFeedback";

describe("laboratory send feedback", () => {
  it("shows an external confirmation without fabricating send or expiry dates", () => {
    const shipment = {
      id: "manual",
      status: "inviato",
      files: [],
      manualDispatch: {
        source: "studio_confirmation",
        filesManagedManually: true,
        emailSentManually: true,
        actualSentAt: null,
      },
    } as unknown as LabShipment;
    const html = renderToStaticMarkup(<LabSendFeedback shipment={shipment} pending={false} />);
    expect(html).toContain("Invio manuale registrato");
    expect(html).toContain("Non occorre ripetere");
    expect(html).not.toContain("Ultima email inviata");
    expect(html).not.toContain("Disponibile fino");
  });

  it("preserves feedback for email actually sent by the platform", () => {
    const shipment = { id: "auto", files: [], sentAt: "2026-10-03T10:00:00Z" } as unknown as LabShipment;
    const html = renderToStaticMarkup(<LabSendFeedback shipment={shipment} pending={false} />);
    expect(html).toContain("Ultima email inviata");
    expect(html).not.toContain("Invio manuale registrato");
  });

  it("does not claim delivery for a pending shipment", () => {
    const shipment = { id: "pending", files: [], status: "da_inviare" } as unknown as LabShipment;
    const html = renderToStaticMarkup(<LabSendFeedback shipment={shipment} pending={false} />);
    expect(html).not.toContain("Ultima email inviata");
    expect(html).not.toContain("Invio manuale registrato");
  });

  it("offers a clear Drive check and explicit send action for a manual-file warning", () => {
    const shipment = { id: "manual-drive", files: [], status: "da_inviare" } as unknown as LabShipment;
    const html = renderToStaticMarkup(
      <LabSendFeedback
        shipment={shipment}
        pending={false}
        manualDriveConfirmationRequired
        onConfirmManualDriveFiles={() => undefined}
      />,
    );
    expect(html).toContain("verifica che contenga tutti i file corretti");
    expect(html).toContain("Ho verificato Drive: invia il link");
    expect(html).not.toContain("Invio non confermato");
  });
});
