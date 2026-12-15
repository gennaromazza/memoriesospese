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
});
