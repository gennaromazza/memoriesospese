import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { MOCKUP_RENDERERS, RESPIRO_MOCKUP_MODEL } from '../shared/mockup-catalog.js';
import { mockupAssetIds, mockupConfigurationSchema, type SavedMockup } from '../shared/mockup-types.js';
import { materialFitsRenderer, mockupRespiroSetupSchema, mockupSelectionSchema, optionAllowsBoxSetup, optionAllowsMaterials, rendererNeedsSetup, setupFitsRenderer, type MockupOption } from '../shared/mockup-workflow.js';
import { mockupPrintMaterials } from '../../../lib/shared-src/mockup-print-materials.js';
import { buildMockupReport } from './mockup-report.js';

const [cover, spine, other] = RESPIRO_MOCKUP_MODEL.variants;
const uuid = '11111111-1111-4111-8111-111111111111';
const photo = '22222222-2222-4222-8222-222222222222';
const respiro = (extra: Record<string, unknown> = {}) => ({
  modelId: 'respiro', assetRevision: 1,
  materialId: cover.id, appearanceRevision: cover.appearanceRevision,
  spineMaterialId: spine.id, spineAppearanceRevision: spine.appearanceRevision,
  bandColor: 'tortora', format: { w: 35, h: 25 }, coverPhotoAssetId: photo, spineText: 'Giulia e Marco', ...extra,
});
const option = (setup?: unknown, materials: ReadonlyArray<{ id: string }> = [cover, spine]): MockupOption => ({
  id: uuid, name: 'Respiro', supplierCode: 'RSP', rendererId: 'respiro', active: true, materialIds: materials.map(m => m.id),
  labId: 'lab', labName: 'Peppe Lab', materials: materials.map((m, i) => ({ id: m.id, label: `Tessuto ${i + 1}`, supplierCode: `PL-${i + 1}` })),
  setup: setup as MockupOption['setup'],
});

describe('Respiro: formato dello studio, solo orizzontale', () => {
  it('accetta solo 30×20, 35×25 e 40×30', () => {
    for (const [w, h] of [[30, 20], [35, 25], [40, 30]]) expect(mockupRespiroSetupSchema.safeParse({ format: { w, h } }).success).toBe(true);
    for (const [w, h] of [[20, 30], [25, 35], [30, 40], [25, 30]]) expect(mockupRespiroSetupSchema.safeParse({ format: { w, h } }).success).toBe(false);
    expect(rendererNeedsSetup('respiro')).toBe(true);
    expect(setupFitsRenderer('respiro', { format: { w: 30, h: 20 } })).toBe(true);
    expect(setupFitsRenderer('respiro', undefined)).toBe(false);
    expect(setupFitsRenderer('respiro', { format: { w: 30, h: 20 }, cover: { mode: 'photo' } })).toBe(false);
    expect(mockupSelectionSchema.safeParse({ labId: 'lab', modelId: uuid, setup: { format: { w: 40, h: 30 } } }).success).toBe(true);
  });
  it('il cliente non può cambiare il formato deciso dallo studio', () => {
    const fixed = option({ format: { w: 35, h: 25 } });
    expect(optionAllowsBoxSetup(fixed, { format: { w: 35, h: 25 } })).toBe(true);
    expect(optionAllowsBoxSetup(fixed, { format: { w: 40, h: 30 } })).toBe(false);
    expect(optionAllowsBoxSetup(option(), { format: { w: 35, h: 25 } })).toBe(false);
  });
});

describe('Respiro: configurazione del cliente', () => {
  it('valida fascia, tessuti, foto e frase', () => {
    expect(mockupConfigurationSchema.safeParse(respiro()).success).toBe(true);
    for (const bandColor of ['azzurro', 'rosa', 'tortora']) expect(mockupConfigurationSchema.safeParse(respiro({ bandColor })).success).toBe(true);
    expect(mockupConfigurationSchema.safeParse(respiro({ bandColor: 'verde' })).success).toBe(false);
    expect(mockupConfigurationSchema.safeParse(respiro({ coverPhotoAssetId: null })).success).toBe(false);
    expect(mockupConfigurationSchema.safeParse(respiro({ spineText: '   ' })).success).toBe(false);
    expect(mockupConfigurationSchema.safeParse(respiro({ spineText: 'x'.repeat(41) })).success).toBe(false);
    expect(mockupConfigurationSchema.safeParse(respiro({ format: { w: 25, h: 35 } })).success).toBe(false);
    expect(mockupConfigurationSchema.safeParse(respiro({ spineAppearanceRevision: -1 })).success).toBe(false);
    expect(mockupConfigurationSchema.safeParse(respiro({ coverLayout: 'full' })).success).toBe(false);
  });
  it('la frase del dorso viene pulita dagli spazi', () => {
    const parsed = mockupConfigurationSchema.parse(respiro({ spineText: '  Giulia e Marco  ' }));
    expect(parsed.modelId === 'respiro' && parsed.spineText).toBe('Giulia e Marco');
  });
  it('entrambi i tessuti devono essere nella proposta del laboratorio', () => {
    const cfg = mockupConfigurationSchema.parse(respiro());
    expect(optionAllowsMaterials(option(undefined, [cover, spine]), cfg)).toBe(true);
    expect(optionAllowsMaterials(option(undefined, [cover, other]), cfg)).toBe(false);
    expect(materialFitsRenderer('respiro', cover.id)).toBe(true);
  });
  it('la foto della finestra è tra le foto del fotolibro e del file di stampa', () => {
    const cfg = mockupConfigurationSchema.parse(respiro());
    expect(mockupAssetIds(cfg)).toEqual([photo]);
    expect(mockupPrintMaterials(cfg)).toEqual([{ id: photo, label: 'Foto finestra copertina', kind: 'photo' }]);
  });
  it('il catalogo ha il visualizzatore e un esempio di copertina', () => {
    const renderer = MOCKUP_RENDERERS.find(r => r.id === 'respiro');
    expect(renderer?.path).toBe('respiro-v1/index.html');
    expect(renderer?.coverExamples.map(e => e.layout)).toEqual(['window']);
  });
});

describe('Respiro: report di conferma per il laboratorio', () => {
  it('riporta formato, fascia, tessuti e frase, con il testo protetto', async () => {
    const configuration = mockupConfigurationSchema.parse(respiro({ spineText: '<b>Noi</b>' }));
    const saved: SavedMockup = { configuration, version: 1, revision: 3, updatedAt: '2026-12-04T10:00:00Z', confirmedAt: '2026-12-04T10:00:00Z', option: option({ format: { w: 35, h: 25 } }) };
    const jpg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#eee' } }).jpeg().toBuffer();
    const previews = Array.from({ length: 8 }, (_, i) => ({ label: `Vista ${i + 1}`, image: `data:image/jpeg;base64,${jpg.toString('base64')}` }));
    const report = (await buildMockupReport(saved, previews)).toString();
    expect(report).toContain('35 × 25 cm orizzontale');
    expect(report).toContain('Tortora');
    expect(report).toContain('Tessuto 1 · PL-1');
    expect(report).toContain('Tessuto 2 · PL-2');
    expect(report).toContain('«&lt;b&gt;Noi&lt;/b&gt;»');
    expect(report).not.toContain('<b>Noi');
  });
});
