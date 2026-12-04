import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./firebase", () => ({
  auth: { authStateReady: async () => {}, currentUser: null },
}));
vi.mock("./config", () => ({ createUrl: (url: string) => url }));
vi.mock("./finance-refresh", () => ({ attachFinanceRefresh: vi.fn() }));

import { sendShipment } from "./labShipments";

afterEach(() => vi.unstubAllGlobals());

describe("sendShipment manual Drive warning", () => {
  it("preserves the warning code through the actual HTTP request helper", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
      code: "MANUAL_DRIVE_FILES_CONFIRMATION_REQUIRED",
      error: "Verifica i file su Drive",
    }), { status: 409 })));
    await expect(sendShipment("shipment", "lab")).rejects.toMatchObject({
      code: "MANUAL_DRIVE_FILES_CONFIRMATION_REQUIRED",
    });
  });

  it("sends explicit confirmation only when the operator requests it", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ id: "shipment" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await sendShipment("shipment", "lab");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ labId: "lab" });
    await sendShipment("shipment", "lab", true);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ labId: "lab", allowManualDriveFiles: true });
  });
});
