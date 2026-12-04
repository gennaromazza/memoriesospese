import { z } from 'zod';
import { BOX_MOCKUP_MODEL, IMAGEBOX_MOCKUP_MODEL, MOCKUP_MODEL, PLAZA_MOCKUP_MODEL, RESPIRO_BAND_COLORS, RESPIRO_FORMATS, RESPIRO_MOCKUP_MODEL, RESPIRO_SPINE_TEXT_MAX, ROTATING_MOCKUP_MODEL } from './mockup-catalog';
import type { MockupOffer, MockupOfferMode, MockupOption, MockupSelection, MockupStatus } from './mockup-workflow';

const isCatalogMaterial = (variants: readonly { readonly id: string; readonly appearanceRevision: number }[], materialId: string, appearanceRevision: number) =>
  variants.some(v => v.id === materialId && v.appearanceRevision === appearanceRevision);

const custodiaConfigurationSchema = z.object({
  modelId: z.literal(MOCKUP_MODEL.id),
  assetRevision: z.literal(MOCKUP_MODEL.assetRevision),
  materialId: z.string().refine(id => MOCKUP_MODEL.variants.some(v => v.id === id), 'Rivestimento non disponibile'),
  appearanceRevision: z.number().int(),
  coverLayout: z.enum(['oblique', 'full']),
  topText: z.string().max(50),
  bottomText: z.string().max(50),
  photoAssetId: z.string().uuid(),
  crop: z.object({ zoom: z.number().min(1).max(3), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict(),
}).strict().refine(c => isCatalogMaterial(MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del rivestimento non disponibile');

const rotatingConfigurationBase = z.object({
  modelId: z.literal(ROTATING_MOCKUP_MODEL.id), assetRevision: z.literal(1),
  materialId: z.string(), appearanceRevision: z.number().int(),
  coverLayout: z.enum(['full', 'plaque', 'photo-plaque', 'split-photo-fabric']),
  frameFinish: z.enum(['wood', 'white', 'fabric']),
  topText: z.string().max(50), bottomText: z.string().max(50),
  photoAssetId: z.string().uuid().nullable(),
  crop: z.object({ zoom: z.number().min(1).max(3), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict(),
}).strict();
const rotatingConfigurationSchema = rotatingConfigurationBase.refine(c => isCatalogMaterial(ROTATING_MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del rivestimento non disponibile')
  .refine(c => c.coverLayout === 'plaque' || !!c.photoAssetId, 'Seleziona una foto per questa copertina');
const rotatingPlexConfigurationBase = rotatingConfigurationBase.extend({
  assetRevision: z.literal(2),
  backCover: z.enum(['fabric', 'photo']),
  backPhotoAssetId: z.string().uuid().nullable(),
  backCrop: z.object({ zoom: z.number().min(1).max(3), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict(),
}).strict();
const rotatingPlexConfigurationSchema = rotatingPlexConfigurationBase.refine(c => isCatalogMaterial(ROTATING_MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del rivestimento non disponibile')
  .refine(c => c.coverLayout === 'plaque' || !!c.photoAssetId, 'Seleziona una foto per questa copertina')
  .refine(c => c.backCover === 'fabric' || !!c.backPhotoAssetId, 'Seleziona una foto per il retro in plexiglass');
const rotatingMonogramConfigurationSchema = rotatingPlexConfigurationBase.extend({
  assetRevision: z.literal(3),
  engravingNames: z.object({ first: z.string().trim().max(50), second: z.string().trim().max(50) }).strict(),
}).strict().refine(c => isCatalogMaterial(ROTATING_MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del rivestimento non disponibile')
  .refine(c => c.coverLayout === 'plaque' || !!c.photoAssetId, 'Seleziona una foto per questa copertina')
  .refine(c => c.backCover === 'fabric' || !!c.backPhotoAssetId, 'Seleziona una foto per il retro in plexiglass');
// Revisione 4: la foto è stampata sul plexiglass dello scrigno rotante, non sul libro.
// Il valore storico `fabric` indica la lastra trasparente, con il tessuto dell'album visibile.
// Le due forme conservano anche le incisioni a righe precedenti senza inventare nomi.
const engravingNamesSchema = z.object({ first: z.string().trim().max(50), second: z.string().trim().max(50) }).strict();
const rotatingBoxConfigurationBase = rotatingPlexConfigurationBase.extend({
  assetRevision: z.literal(4),
  engravingNames: engravingNamesSchema.optional(),
}).strict();
const rotatingBoxConfigurationSchema = rotatingBoxConfigurationBase.refine(c => isCatalogMaterial(ROTATING_MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del rivestimento non disponibile')
  .refine(c => c.coverLayout === 'plaque' || !!c.photoAssetId, 'Seleziona una foto per questa copertina')
  .refine(c => c.backCover === 'fabric' || !!c.backPhotoAssetId, 'Seleziona una foto per il plexiglass dello scrigno');
const plazaConfigurationObject = z.object({
  modelId: z.literal(PLAZA_MOCKUP_MODEL.id), assetRevision: z.union([z.literal(1), z.literal(2)]),
  materialId: z.string(), appearanceRevision: z.number().int(),
  innerMaterialId: z.string().uuid().optional(), innerAppearanceRevision: z.number().int().optional(),
  coverLayout: z.enum(['full', 'plaque', 'photo-plaque', 'split-photo-fabric']),
  // Old Plaza choices are normalized when reopening or saving: this product only has matching fabric.
  frameFinish: z.enum(['wood', 'white', 'fabric']).transform(() => 'fabric' as const),
  topText: z.string().max(50), bottomText: z.string().max(50),
  photoAssetId: z.string().uuid().nullable(),
  crop: z.object({ zoom: z.number().min(1).max(3), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict(),
  backCover: z.enum(['fabric', 'photo']),
  backPhotoAssetId: z.string().uuid().nullable(),
  backCrop: z.object({ zoom: z.number().min(1).max(3), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict(),
  engravingNames: engravingNamesSchema.optional(),
  ledEnabled: z.boolean(),
}).strict();
const plazaConfigurationSchema = plazaConfigurationObject
  .refine(c => c.innerMaterialId === undefined ? c.innerAppearanceRevision === undefined : isCatalogMaterial(PLAZA_MOCKUP_MODEL.variants, c.innerMaterialId, c.innerAppearanceRevision ?? -1), 'Rivestimento interno non disponibile')
  .refine(c => isCatalogMaterial(PLAZA_MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del rivestimento non disponibile')
  .refine(c => c.coverLayout === 'plaque' || !!c.photoAssetId, 'Seleziona una foto per questa copertina')
  .refine(c => c.backCover === 'fabric' || !!c.backPhotoAssetId, 'Seleziona una foto per il plexiglass dello scrigno');
// Quadrobook: `photoAssetId` è la foto del fondo (appeso), `lidPhotoAssetId` quella del tappo/cornice.
// `coverLayout` è il tipo di copertina scelto (foto del cliente o grafica dello studio). Il formato è copiato dalla
// proposta dello studio e viene ricontrollato dal server: il cliente non può cambiarlo.
const boxCm = z.number().finite().min(15).max(50);
const boxConfigurationSchema = z.object({
  modelId: z.literal(BOX_MOCKUP_MODEL.id), assetRevision: z.literal(1),
  materialId: z.string(), appearanceRevision: z.number().int(),
  albumMaterialId: z.string(), albumAppearanceRevision: z.number().int(),
  coverLayout: z.enum(['photo', 'graphic']),
  format: z.object({ w: boxCm, h: boxCm }).strict(),
  photoAssetId: z.string().uuid(),
  lidPhotoAssetId: z.string().uuid(),
  coverPhotoAssetId: z.string().uuid().nullable(),
}).strict()
  .refine(c => isCatalogMaterial(BOX_MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del rivestimento non disponibile')
  .refine(c => isCatalogMaterial(BOX_MOCKUP_MODEL.variants, c.albumMaterialId, c.albumAppearanceRevision), 'Revisione del tessuto album non disponibile')
  .refine(c => c.coverLayout === 'graphic' || !!c.coverPhotoAssetId, 'Seleziona una foto per la copertina');
// ImageBox: `photoAssetId` è la foto sul fondo della scatola (obbligatoria). Il tessuto della scatola
// (`materialId`) riveste le cornici, il retro e la metà in tessuto della copertina divisa; quello dell'album
// (`albumMaterialId`, uguale se il cliente sceglie un solo tessuto) riveste retro, dorso e copertine in tessuto.
// Le incisioni sono un testo oppure una grafica caricata dallo studio (vedi mockupGraphicAssetIds).
const engravingTextSchema = z.string().trim().min(1).max(120).refine(t => t.split('\n').length <= 3, 'Al massimo tre righe');
const engravingGraphicSchema = z.object({ mode: z.literal('graphic'), assetId: z.string().uuid() }).strict();
const coverEngravingSchema = z.union([z.object({ mode: z.literal('text'), text: engravingTextSchema }).strict(), engravingGraphicSchema]);
const glassEngravingSchema = z.union([z.object({ mode: z.literal('text'), text: engravingTextSchema, color: z.enum(['white', 'black']) }).strict(), engravingGraphicSchema]);
const imageBoxConfigurationSchema = z.object({
  modelId: z.literal(IMAGEBOX_MOCKUP_MODEL.id), assetRevision: z.literal(1),
  materialId: z.string(), appearanceRevision: z.number().int(),
  albumMaterialId: z.string(), albumAppearanceRevision: z.number().int(),
  coverLayout: z.enum(['full', 'photo-plaque', 'plaque', 'split-photo-fabric']),
  format: z.object({ w: boxCm, h: boxCm }).strict(),
  photoAssetId: z.string().uuid(),
  coverPhotoAssetId: z.string().uuid().nullable(),
  coverEngraving: coverEngravingSchema.nullable(),
  glassEngraving: glassEngravingSchema.nullable(),
}).strict()
  .refine(c => isCatalogMaterial(IMAGEBOX_MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del rivestimento non disponibile')
  .refine(c => isCatalogMaterial(IMAGEBOX_MOCKUP_MODEL.variants, c.albumMaterialId, c.albumAppearanceRevision), 'Revisione del tessuto album non disponibile')
  .refine(c => c.coverLayout === 'plaque' || !!c.coverPhotoAssetId, 'Seleziona una foto per la copertina')
  .refine(c => c.coverLayout !== 'plaque' || !!c.coverEngraving, 'Scrivi il testo da incidere sulla placchetta')
  .refine(c => ['plaque', 'split-photo-fabric'].includes(c.coverLayout) || !c.coverEngraving, 'Questa copertina non prevede incisioni');
// Respiro: `coverPhotoAssetId` è la foto nella finestra della copertina (obbligatoria); `materialId` il tessuto
// della copertina, `spineMaterialId` quello del dorso con la frase `spineText` (una riga, in corsivo).
// Cornice e supporto sono sempre bianchi; la fascia ha solo tre colori. Il formato lo decide lo studio.
const respiroConfigurationSchema = z.object({
  modelId: z.literal(RESPIRO_MOCKUP_MODEL.id), assetRevision: z.literal(1),
  materialId: z.string(), appearanceRevision: z.number().int(),
  spineMaterialId: z.string(), spineAppearanceRevision: z.number().int(),
  bandColor: z.enum(RESPIRO_BAND_COLORS),
  format: z.object({ w: z.number(), h: z.number() }).strict()
    .refine(f => RESPIRO_FORMATS.some(x => x.w === f.w && x.h === f.h), 'Formato Respiro non disponibile'),
  coverPhotoAssetId: z.string({ required_error: 'Seleziona la foto della copertina', invalid_type_error: 'Seleziona la foto della copertina' }).uuid(),
  spineText: z.string().trim().min(1, 'Scrivi la frase del dorso').max(RESPIRO_SPINE_TEXT_MAX).refine(t => !t.includes('\n'), 'La frase del dorso sta su una riga'),
}).strict()
  .refine(c => isCatalogMaterial(RESPIRO_MOCKUP_MODEL.variants, c.materialId, c.appearanceRevision), 'Revisione del tessuto della copertina non disponibile')
  .refine(c => isCatalogMaterial(RESPIRO_MOCKUP_MODEL.variants, c.spineMaterialId, c.spineAppearanceRevision), 'Revisione del tessuto del dorso non disponibile');
export const mockupConfigurationSchema = z.union([custodiaConfigurationSchema, rotatingConfigurationSchema, rotatingPlexConfigurationSchema, rotatingMonogramConfigurationSchema, rotatingBoxConfigurationSchema, plazaConfigurationSchema, boxConfigurationSchema, imageBoxConfigurationSchema, respiroConfigurationSchema]);

export type MockupConfiguration = z.infer<typeof mockupConfigurationSchema>;

/** Grafiche caricate dallo studio a cui la configurazione fa riferimento (solo ImageBox). */
export function mockupGraphicAssetIds(configuration: MockupConfiguration): string[] {
  if (configuration.modelId !== IMAGEBOX_MOCKUP_MODEL.id) return [];
  return [configuration.coverEngraving, configuration.glassEngraving].flatMap(e => e?.mode === 'graphic' ? [e.assetId] : []);
}
/** Tutte le foto e le grafiche del fotolibro usate dalla configurazione. */
export function mockupAssetIds(configuration: MockupConfiguration): string[] {
  const ids: (string | null | undefined)[] = ['photoAssetId' in configuration ? configuration.photoAssetId : null];
  if ('backPhotoAssetId' in configuration) ids.push(configuration.backPhotoAssetId);
  if ('lidPhotoAssetId' in configuration) ids.push(configuration.lidPhotoAssetId);
  if ('coverPhotoAssetId' in configuration) ids.push(configuration.coverPhotoAssetId);
  return [...new Set([...ids, ...mockupGraphicAssetIds(configuration)].filter((id): id is string => !!id))];
}
export interface MockupPhoto { id: string; name: string; source: 'upload' | 'gallery'; photoId?: string; width: number; height: number }
export const mockupPhotoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  source: z.enum(['upload', 'gallery']),
  photoId: z.string().optional(),
  width: z.number().finite(),
  height: z.number().finite(),
}).strict();
export interface SavedMockup {
  revision: number; version: number; configuration: MockupConfiguration; updatedAt: string;
  status?: MockupStatus; updatedBy?: 'studio' | 'client'; selection?: MockupSelection;
  option?: MockupOption; note?: string; confirmedAt?: string; reportPath?: string;
  clientApproval?: { revision: number; approvedAt: string };
}
export interface MockupPayload {
  version: number;
  /** Admin-only recovery: confirm the saved copy without unlocking a sent book. */
  deliveryRecoveryAvailable?: boolean;
  deliveryRecoveryAfterDispatch?: boolean;
  /** Admin-only: file preparation, never proof that the laboratory was emailed. */
  labAttachment?: { status: 'pending' | 'uploading' | 'attached' | 'needs_review'; message?: string };
  mockupPath?: 'client' | 'studio';
  notificationState?: string;
  editable: boolean;
  enabled: boolean;
  approvalRequired?: boolean;
  clientApprovalAllowed?: boolean;
  saved: SavedMockup | null;
  offer?: MockupOffer | null;
  modelMode?: MockupOfferMode;
  modelSelection?: MockupSelection | null;
  offerInherited?: boolean;
  offerError?: string | null;
}

export function mockupEditable(book: { locked?: boolean; currentVersion: number; approval?: { version: number } | null }, version: number): boolean {
  return !book.locked && version === book.currentVersion;
}
