import {
  BOX_MOCKUP_MODEL,
  IMAGEBOX_FORMATS,
  IMAGEBOX_MOCKUP_MODEL,
  MOCKUP_RENDERERS,
  RESPIRO_FORMATS,
  RESPIRO_MOCKUP_MODEL,
} from "@shared/mockup-catalog";
import {
  labMockupCatalogSchema,
  type MockupOption,
  type MockupModelSetup,
} from "@shared/mockup-workflow";
import type { Lab } from "@shared/lab-types";

export type QuickMockupOption = MockupOption & { rendererPath: string };

function defaultSetup(rendererId: string): MockupModelSetup | undefined {
  if (rendererId === BOX_MOCKUP_MODEL.id) {
    return { format: { w: 30, h: 30 }, cover: { mode: "photo" } };
  }
  if (rendererId === IMAGEBOX_MOCKUP_MODEL.id) {
    return { format: IMAGEBOX_FORMATS[0] };
  }
  if (rendererId === RESPIRO_MOCKUP_MODEL.id) {
    return { format: RESPIRO_FORMATS[0] };
  }
  return undefined;
}

/**
 * Builds standalone mockup choices from each active lab's saved catalog.
 * This does not create or persist a photobook offer.
 */
export function buildQuickMockupOptions(labs: Lab[]): QuickMockupOption[] {
  const result: QuickMockupOption[] = [];

  for (const lab of labs) {
    if (lab.attivo === false) continue;
    const catalog = labMockupCatalogSchema.safeParse(lab.mockupCatalog);
    if (!catalog.success) continue;

    for (const model of catalog.data.models) {
      if (!model.active || !model.rendererId) continue;
      const renderer = MOCKUP_RENDERERS.find(item => item.id === model.rendererId);
      if (!renderer) continue;
      const materials = catalog.data.materials.filter(material => model.materialIds.includes(material.id));
      if (!materials.length) continue;

      const setup = defaultSetup(model.rendererId);
      result.push({
        ...model,
        labId: lab.id,
        labName: lab.nome,
        materials,
        ...(setup ? { setup } : {}),
        rendererPath: renderer.path,
      });
    }
  }

  return result;
}
