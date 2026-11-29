// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Booking, Product } from "@shared/booking-types";
import { UpcomingShootingSummary } from "./UpcomingShootingSummary";

const booking = (details: Partial<Booking> = {}) => ({
  id: "booking-1",
  campaignId: "campaign-1",
  cliente: { nome: "Ada", cognome: "Lovelace", email: "ada@example.test", whatsapp: "" },
  dataShootingInizio: new Date("2026-12-01T10:00:00.000Z") as never,
  dataShootingFine: new Date("2026-12-01T11:00:00.000Z") as never,
  ...details,
});

function renderSummary({
  details,
  orderProducts = [],
  products = [],
}: {
  details?: Partial<Booking>;
  orderProducts?: Parameters<typeof UpcomingShootingSummary>[0]["orderProducts"];
  products?: readonly Product[];
} = {}) {
  return render(
    <UpcomingShootingSummary
      booking={booking(details)}
      orderProducts={orderProducts}
      products={products}
      campaignName="Natale"
      dateLabel="martedì 1 dicembre 2026 alle 10:00"
      timeLabel="10:00–11:00"
      onOpen={vi.fn()}
    />,
  );
}

describe("UpcomingShootingSummary", () => {
  afterEach(cleanup);

  it("renders a bundle with component quantities on the next-shooting card", () => {
    renderSummary({
      details: { prodottoId: "holiday", prodottoNome: "Holy Night" },
      orderProducts: [{
        prodottoId: "holiday",
        prodottoNome: "Holy Night",
        quantita: 2,
        isBundle: true,
        bundleItems: [
          { prodottoNome: "Album", quantita: 1, numeroFoto: 20 },
          { prodottoNome: "Stampe", quantita: 2, numeroFoto: 10 },
        ],
      }],
    });

    const card = screen.getByTestId("next-shooting-summary");
    expect(card.textContent).toContain("Holy Night ×2 — contiene Album ×2, Stampe ×4");
    expect(card.textContent).toContain("PROSSIMO SHOOTING");
  });

  it("keeps a single product concise without bundle details", () => {
    renderSummary({
      details: { prodottoId: "album", prodottoNome: "Album" },
      orderProducts: [{
        prodottoId: "album",
        prodottoNome: "Album",
        quantita: 2,
      }],
      products: [{ id: "album", nome: "Album" } as Product],
    });

    const card = screen.getByTestId("next-shooting-summary");
    expect(card.textContent).toContain("Album ×2");
    expect(card.textContent).not.toContain("contiene");
  });

  it("labels a package choice deferred to the studio", () => {
    renderSummary();

    expect(screen.getByTestId("next-shooting-summary").textContent)
      .toContain("Scelta da definire in studio");
  });
});
