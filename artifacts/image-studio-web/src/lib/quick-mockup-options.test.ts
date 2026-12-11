import { describe, expect, it } from "vitest";
import { BOX_MOCKUP_MODEL, IMAGEBOX_MOCKUP_MODEL, MOCKUP_MODEL } from "@shared/mockup-catalog";
import type { Lab } from "@shared/lab-types";
import { buildQuickMockupOptions } from "./quick-mockup-options";

const fabric = {
  id: MOCKUP_MODEL.variants[0].id,
  label: "Lino naturale",
  supplierCode: "LN-01",
};

function lab(overrides: Partial<Lab> = {}): Lab {
  return {
    id: "lab-one",
    nome: "Laboratorio uno",
    email: "lab@example.test",
    attivo: true,
    createdAt: {} as Lab["createdAt"],
    updatedAt: {} as Lab["updatedAt"],
    mockupCatalog: {
      revision: 1,
      materials: [fabric],
      models: [{
        id: "4f653824-f75e-4c54-988c-8bf1640f50a9",
        name: "Custodia test",
        supplierCode: "CU-01",
        rendererId: MOCKUP_MODEL.id,
        active: true,
        materialIds: [fabric.id],
      }],
    },
    ...overrides,
  };
}

describe("buildQuickMockupOptions", () => {
  it("uses active lab catalog models without creating photobook data", () => {
    const options = buildQuickMockupOptions([
      lab(),
      lab({
        id: "lab-two",
        nome: "Laboratorio inattivo",
        attivo: false,
      }),
    ]);

    expect(options).toHaveLength(1);
    expect(options[0]).toMatchObject({
      id: "4f653824-f75e-4c54-988c-8bf1640f50a9",
      labId: "lab-one",
      labName: "Laboratorio uno",
      rendererPath: "custodia-v1/index.html",
      materials: [fabric],
    });
    expect(options[0]).not.toHaveProperty("photobookId");
    expect(options[0]).not.toHaveProperty("offerId");
  });

  it("provides valid standalone defaults for renderers that require setup", () => {
    const options = buildQuickMockupOptions([
      lab({
        mockupCatalog: {
          revision: 1,
          materials: [fabric],
          models: [
            {
              id: "4f653824-f75e-4c54-988c-8bf1640f50a9",
              name: "Quadrobook",
              supplierCode: "QB-01",
              rendererId: BOX_MOCKUP_MODEL.id,
              active: true,
              materialIds: [fabric.id],
            },
            {
              id: "44db9452-4288-4f57-9b87-8e72dd376b1a",
              name: "ImageBox",
              supplierCode: "IB-01",
              rendererId: IMAGEBOX_MOCKUP_MODEL.id,
              active: true,
              materialIds: [fabric.id],
            },
          ],
        },
      }),
    ]);

    expect(options).toHaveLength(2);
    expect(options[0].setup).toEqual({ format: { w: 30, h: 30 }, cover: { mode: "photo" } });
    expect(options[1].setup).toEqual({ format: { w: 20, h: 30 } });
  });

  it("does not expose models without a valid lab catalog", () => {
    expect(buildQuickMockupOptions([
      lab({ mockupCatalog: undefined }),
      lab({
        mockupCatalog: {
          revision: 1,
          materials: [],
          models: [],
        },
      }),
    ])).toEqual([]);
  });
});
