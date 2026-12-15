import { describe, expect, it } from "vitest";
import {
  getNewGalleryPrefillKey,
  getNewGalleryProductsKey,
} from "./new-gallery-prefill";

describe("new gallery prefill keys", () => {
  it("keeps the form initialization key stable when a parent recreates equivalent props", () => {
    const first = {
      name: "Natale 2026",
      specialPin: "2468",
      bookingId: "booking-1",
      availableProducts: [{ prodottoNome: "Album" }],
    };
    const recreated = {
      ...first,
      availableProducts: [...first.availableProducts],
    };

    expect(getNewGalleryPrefillKey(first)).toBe(getNewGalleryPrefillKey(recreated));
  });

  it("changes the initialization key when an actual prefilled PIN changes", () => {
    expect(getNewGalleryPrefillKey({ specialPin: "2468" }))
      .not.toBe(getNewGalleryPrefillKey({ specialPin: "1357" }));
  });

  it("treats an absent prefill, an empty object, and empty or undefined fields equally", () => {
    expect(getNewGalleryPrefillKey(undefined)).toBe(getNewGalleryPrefillKey({}));
    expect(getNewGalleryPrefillKey({ name: "" }))
      .toBe(getNewGalleryPrefillKey({ name: undefined }));
    expect(getNewGalleryPrefillKey({ name: "" })).toBe(getNewGalleryPrefillKey());
  });

  it("automatically includes newly added prefill fields and ignores object key order", () => {
    expect(getNewGalleryPrefillKey({ clienteTelefono: "3331234567" }))
      .not.toBe(getNewGalleryPrefillKey({ clienteTelefono: "3337654321" }));
    expect(getNewGalleryPrefillKey({ name: "Natale", specialPin: "2468" }))
      .toBe(getNewGalleryPrefillKey({ specialPin: "2468", name: "Natale" }));
  });

  it("leaves product-array changes to the dedicated product-selection key", () => {
    expect(getNewGalleryPrefillKey({
      name: "Natale",
      availableProducts: [{ prodottoNome: "Album" }],
    })).toBe(getNewGalleryPrefillKey({
      name: "Natale",
      availableProducts: [{ prodottoNome: "Stampe" }],
    }));
  });

  it("serializes dates by their value and treats invalid dates as absent", () => {
    expect(getNewGalleryPrefillKey({ date: new Date("2026-01-01T00:00:00.000Z") }))
      .not.toBe(getNewGalleryPrefillKey({ date: new Date("2026-06-01T00:00:00.000Z") }));
    expect(getNewGalleryPrefillKey({ date: new Date(Number.NaN) }))
      .toBe(getNewGalleryPrefillKey({}));
  });

  it("collapses empty nested objects and non-finite values", () => {
    expect(getNewGalleryPrefillKey({ extra: {} }))
      .toBe(getNewGalleryPrefillKey({}));
    expect(getNewGalleryPrefillKey({ count: Number.NaN }))
      .toBe(getNewGalleryPrefillKey({}));
    expect(getNewGalleryPrefillKey({ count: Number.POSITIVE_INFINITY }))
      .toBe(getNewGalleryPrefillKey({}));
  });

  it("fails clearly for circular data without rejecting shared non-circular objects", () => {
    const shared = { label: "value" };
    expect(() => getNewGalleryPrefillKey({ first: shared, second: shared })).not.toThrow();

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => getNewGalleryPrefillKey(circular))
      .toThrowError("I dati precompilati della galleria non possono contenere riferimenti circolari.");
  });

  it("keeps the product-selection key stable for equivalent recreated product arrays", () => {
    const products = [
      { prodottoId: "album", prodottoNome: "Album", prodottoNumeroFoto: 20 },
      { prodottoNome: "Stampe", prodottoNumeroFoto: 5, isFromBundle: true },
    ];

    expect(getNewGalleryProductsKey(products))
      .toBe(getNewGalleryProductsKey(products.map((product) => ({ ...product }))));
  });

  it("changes the product-selection key when a product or bundle membership changes", () => {
    const product = { prodottoNome: "Album", prodottoNumeroFoto: 20 };

    expect(getNewGalleryProductsKey([product]))
      .not.toBe(getNewGalleryProductsKey([{ ...product, prodottoNome: "Album grande" }]));
    expect(getNewGalleryProductsKey([product]))
      .not.toBe(getNewGalleryProductsKey([{ ...product, isFromBundle: true }]));
  });

  it("normalizes missing optional product values to the same key as empty values", () => {
    expect(getNewGalleryProductsKey([{ prodottoId: "", prodottoNome: "Album", bundleParentName: "" }]))
      .toBe(getNewGalleryProductsKey([{ prodottoNome: "Album" }]));
    expect(getNewGalleryProductsKey([{ prodottoNome: "Album", prodottoNumeroFoto: Number.NaN }]))
      .toBe(getNewGalleryProductsKey([{ prodottoNome: "Album" }]));
  });

  it("keeps product ordering significant because selection uses product indexes", () => {
    const first = { prodottoNome: "Album" };
    const second = { prodottoNome: "Stampe" };
    expect(getNewGalleryProductsKey([first, second]))
      .not.toBe(getNewGalleryProductsKey([second, first]));
  });
});
