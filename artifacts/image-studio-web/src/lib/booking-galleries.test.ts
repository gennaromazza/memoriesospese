import { describe, expect, it } from "vitest";
import { bookingGalleries } from "./booking-galleries";

describe("bookingGalleries (pannello prenotazioni)", () => {
  it("tiene le gallerie disattivate, altrimenti il pannello propone di crearne un doppione", () => {
    const list = [{ id: "a", active: false }];
    expect(bookingGalleries(list).map((g) => g.id)).toEqual(["a"]);
  });

  it("esclude quelle archiviate", () => {
    const list = [{ id: "a", active: false, archivedAt: { seconds: 1 } }];
    expect(bookingGalleries(list)).toEqual([]);
  });

  it("tiene una galleria riattivata anche se porta ancora archivedAt", () => {
    const list = [{ id: "a", active: true, archivedAt: { seconds: 1 } }];
    expect(bookingGalleries(list).map((g) => g.id)).toEqual(["a"]);
  });

  it("mette le attive per prime, senza cambiare l'ordine interno", () => {
    const list = [
      { id: "spenta", active: false },
      { id: "nuova", active: true },
      { id: "vecchia" },
    ];
    expect(bookingGalleries(list).map((g) => g.id)).toEqual(["nuova", "vecchia", "spenta"]);
  });
});
