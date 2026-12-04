import { describe, expect, it } from 'vitest';
import { RESPIRO_MOCKUP_MODEL } from '@shared/mockup-catalog';
import { mockupConfigurationSchema } from '@shared/mockup-types';
import type { MockupOption } from '@shared/mockup-workflow';
import { hasSavedMockupPhotos, loadSavedMockupPhotos, replaceMockupPhotoReference } from './mockup-photo-recovery';
import { planMockupRendererRecovery, reuseCompatibleMockupChoices } from './mockup-renderer-recovery';

const [cover, spine] = RESPIRO_MOCKUP_MODEL.variants;
const photo = '22222222-2222-4222-8222-222222222222';
const configuration = mockupConfigurationSchema.parse({
  modelId: 'respiro', assetRevision: 1,
  materialId: cover.id, appearanceRevision: cover.appearanceRevision,
  spineMaterialId: spine.id, spineAppearanceRevision: spine.appearanceRevision,
  bandColor: 'rosa', format: { w: 30, h: 20 }, coverPhotoAssetId: photo, spineText: 'Il nostro giorno',
});
const option = (rendererId: string, format = { w: 30, h: 20 }): MockupOption => ({
  id: '11111111-1111-4111-8111-111111111111', name: 'Nuovo', supplierCode: '', rendererId: rendererId as MockupOption['rendererId'], active: true,
  materialIds: [cover.id, spine.id], labId: 'lab', labName: 'Peppe Lab',
  materials: [{ id: cover.id, label: 'Copertina', supplierCode: '' }, { id: spine.id, label: 'Dorso', supplierCode: '' }],
  setup: { format },
});

describe('Respiro: foto salvate', () => {
  it('ricarica la foto della finestra nello slot copertina', async () => {
    expect(hasSavedMockupPhotos(configuration)).toBe(true);
    const loaded: string[] = [];
    const { boxPhotos } = await loadSavedMockupPhotos(configuration, async id => { loaded.push(id); return new Blob(['x']); });
    expect(loaded).toEqual([photo]);
    expect(boxPhotos?.cover?.id).toBe(photo);
  });
  it('sostituisce solo la foto della copertina', () => {
    expect(replaceMockupPhotoReference(configuration, 'cover', 'nuova')).toEqual({ ...configuration, coverPhotoAssetId: 'nuova' });
    expect(() => replaceMockupPhotoReference(configuration, 'base', 'nuova')).toThrow();
  });
});

describe('Respiro: cambio di modello', () => {
  it('nello stesso modello conserva fascia, tessuto del dorso, frase e foto', () => {
    const target = { modelId: 'respiro', materialId: '', appearanceRevision: 0, spineMaterialId: '', spineAppearanceRevision: 0, bandColor: 'azzurro', spineText: '', coverPhotoAssetId: null, format: { w: 30, h: 20 } };
    const plan = planMockupRendererRecovery(configuration, option('respiro'));
    expect(plan.incompatible).toEqual([]);
    expect(plan.reusablePhotoFields).toEqual(['coverPhotoAssetId']);
    const merged = reuseCompatibleMockupChoices(target, configuration, option('respiro'));
    expect(merged).toMatchObject({ materialId: cover.id, spineMaterialId: spine.id, bandColor: 'rosa', spineText: 'Il nostro giorno', coverPhotoAssetId: photo, format: { w: 30, h: 20 } });
  });
  it('verso ImageBox non sposta foto, fascia né frase in spazi diversi', () => {
    const plan = planMockupRendererRecovery(configuration, option('imagebox'));
    expect(plan.reusablePhotoFields).toEqual([]);
    expect(plan.incompatible.map(i => i.id)).toEqual(expect.arrayContaining(['material', 'photos', 'spine-material', 'band-color', 'spine-text']));
  });
});
