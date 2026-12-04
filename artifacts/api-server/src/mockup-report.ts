import sharp from 'sharp';
import { z } from 'zod';
import { RESPIRO_BAND_LABELS } from '../shared/mockup-catalog.js';
import { mockupConfigurationSchema, type SavedMockup } from '../shared/mockup-types.js';

export const mockupConfirmSchema = z.object({
  revision: z.number().int().min(1),
  configuration: mockupConfigurationSchema,
  previews: z.array(z.object({ label: z.string().max(100), image: z.string().max(2_000_000).regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/) }).strict()).length(8),
}).strict();
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Solo markup prodotto dal server e immagini raster ricodificate, mai HTML dal browser. */
export async function buildMockupReport(saved: SavedMockup, previews: z.infer<typeof mockupConfirmSchema>['previews']): Promise<Buffer> {
  const option = saved.option!;
  const material = option.materials.find(m => m.id === saved.configuration.materialId)!;
  if (saved.configuration.modelId === 'scatola-cornice') return buildBoxReport(saved, material, previews);
  if (saved.configuration.modelId === 'imagebox') return buildImageBoxReport(saved, material, previews);
  if (saved.configuration.modelId === 'respiro') return buildRespiroReport(saved, material, previews);
  const engravedCover = ['plaque', 'split-photo-fabric'].includes(saved.configuration.coverLayout);
  const rows = [
    ['Laboratorio', option.labName], ['Modello', option.name], ['Codice modello fornitore', option.supplierCode || 'Non impostato'],
    ['Rivestimento', material.label], ['Codice rivestimento fornitore', material.supplierCode || 'Non impostato'],
    ['Scritta superiore', 'frameFinish' in saved.configuration && !engravedCover ? 'Non applicata' : saved.configuration.topText],
    ['Scritta inferiore', 'frameFinish' in saved.configuration && !engravedCover ? 'Non applicata' : saved.configuration.bottomText],
    ['Copertina', { full: 'Foto a tutta facciata', oblique: 'Taglio obliquo', plaque: 'Placchetta incisa', 'photo-plaque': 'Foto formato placchetta', 'split-photo-fabric': 'Metà foto e metà tessuto con incisione' }[saved.configuration.coverLayout]],
    ['Versione fotolibro', saved.version], ['Revisione mockup confermata', saved.revision], ['Confermato dallo studio', saved.confirmedAt],
  ];
  if ('frameFinish' in saved.configuration) rows.push(['Finitura struttura', { wood: 'Legno naturale', white: 'Bianco', fabric: `Tessuto · ${material.label}` }[saved.configuration.frameFinish]], ['Dimensioni', 'Formato dichiarato 30 × 80 cm; proporzioni della struttura indicative']);
  if ('backCover' in saved.configuration) {
    if ((saved.configuration.modelId === 'plaza-led' && saved.configuration.assetRevision >= 2) || saved.configuration.assetRevision >= 4) rows.push(['Plexiglass posteriore dello scrigno girevole', saved.configuration.backCover === 'photo' ? 'Foto a tutta superficie; rimane sullo scrigno quando l’album viene estratto' : 'Trasparente, senza stampa'], ['Retro album', 'Tessuto coordinato']);
    else rows.push(['Retro album', saved.configuration.backCover === 'photo' ? 'Foto a tutta superficie su plexiglass' : 'Tessuto coordinato']);
  }
  if ('ledEnabled' in saved.configuration) {
    rows.push(['Illuminazione LED Plaza', saved.configuration.ledEnabled ? 'Accesa · percorso a U sulla doppia cornice' : 'Spenta']);
  }
  const engravingNames = 'engravingNames' in saved.configuration ? saved.configuration.engravingNames : undefined;
  if (saved.configuration.modelId === 'plaza-led' && saved.configuration.assetRevision >= 2) {
    rows.push(['Placchetta laterale superiore in plexiglass', engravingNames?.first || 'Senza nome'], ['Placchetta laterale inferiore in plexiglass', engravingNames?.second || 'Senza nome']);
  }
  if (engravingNames && engravedCover) {
    rows[5] = ['Primo nome inciso', engravingNames.first];
    rows[6] = ['Secondo nome inciso', engravingNames.second];
    rows.push(['Grafica incisione', saved.configuration.modelId === 'plaza-led' && saved.configuration.assetRevision >= 2 && saved.configuration.coverLayout === 'split-photo-fabric' ? 'Nomi incisi sulla placchetta' : 'Monogramma botanico con iniziali automatiche']);
  }
  if (saved.configuration.modelId === 'plaza-led') {
    const innerId = saved.configuration.innerMaterialId || saved.configuration.materialId;
    const inner = option.materials.find(m => m.id === innerId);
    rows.push(['Telaio esterno e album', `${material.label} · ${material.supplierCode}`], ['Telaio interno', `${inner?.label || 'Non disponibile'} · ${inner?.supplierCode || ''}`]);
  }
  return renderReport(option, saved, rows, previews);
}

async function renderReport(option: NonNullable<SavedMockup['option']>, saved: SavedMockup, rows: unknown[][], previews: z.infer<typeof mockupConfirmSchema>['previews']): Promise<Buffer> {
  const images: string[] = [];
  for (const preview of previews) {
    const input = Buffer.from(preview.image.split(',')[1], 'base64');
    const output = await sharp(input, { limitInputPixels: 4_000_000 }).resize(1600, 1200, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    images.push(`<figure><img alt="${escape(preview.label)}" src="data:image/jpeg;base64,${output.toString('base64')}"><figcaption>${escape(preview.label)}</figcaption></figure>`);
  }
  return Buffer.from(`<!doctype html><html lang="it"><meta charset="utf-8"><meta name="robots" content="noindex,nofollow"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mockup ${escape(option.name)} — revisione ${saved.revision}</title><style>body{font:16px system-ui;max-width:1100px;margin:32px auto;padding:16px;color:#26312d}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:10px;text-align:left;overflow-wrap:anywhere}img{width:100%;height:auto}figure{margin:24px 0;break-inside:avoid}small{display:block;margin:20px 0}</style><h1>${escape(option.name)} — mockup confermato</h1><table>${rows.map(([key,value]) => `<tr><th>${escape(key)}</th><td>${escape(value)}</td></tr>`).join('')}</table><small>Riferimento visivo approvato dallo studio. Materiali, colori e proporzioni sono indicativi. Non è un file esecutivo di stampa.</small>${images.join('')}</html>`, 'utf8');
}

async function buildBoxReport(saved: SavedMockup, material: { label: string; supplierCode: string }, previews: z.infer<typeof mockupConfirmSchema>['previews']): Promise<Buffer> {
  const option = saved.option!;
  const cfg = saved.configuration;
  if (cfg.modelId !== 'scatola-cornice') throw new Error('Configurazione non valida');
  const album = option.materials.find(m => m.id === cfg.albumMaterialId);
  const rows: unknown[][] = [
    ['Laboratorio', option.labName], ['Modello', option.name], ['Codice modello fornitore', option.supplierCode || 'Non impostato'],
    ['Formato album (deciso dallo studio)', `${cfg.format.w} × ${cfg.format.h} cm`],
    ['Tessuto scatola, cornice e piedistallo', `${material.label} · ${material.supplierCode || 'codice non impostato'}`],
    ['Tessuto album', `${album?.label || 'Non disponibile'} · ${album?.supplierCode || 'codice non impostato'}`],
    ['Copertina album', cfg.coverLayout === 'graphic' ? 'Grafica preparata dallo studio' : 'Foto scelta dal cliente'],
    ['Foto del fondo (da appendere)', 'Stampata sul fondo della scatola'], ['Foto del tappo (cornice)', 'Nel tappo, appoggiato sul piedistallo'],
    ['Versione fotolibro', saved.version], ['Revisione mockup confermata', saved.revision], ['Confermato dallo studio', saved.confirmedAt],
  ];
  return renderReport(option, saved, rows, previews);
}

type Engraving = { mode: 'text'; text: string; color?: 'white' | 'black' } | { mode: 'graphic'; assetId: string } | null;
const engravingLabel = (e: Engraving, none: string) => !e ? none
  : e.mode === 'graphic' ? 'Grafica caricata dallo studio (allegata nelle viste)'
  : `Scritta: «${e.text.split('\n').join(' / ')}»${e.color ? ` · ${e.color === 'white' ? 'bianca' : 'nera'}` : ''}`;

async function buildImageBoxReport(saved: SavedMockup, material: { label: string; supplierCode: string }, previews: z.infer<typeof mockupConfirmSchema>['previews']): Promise<Buffer> {
  const option = saved.option!;
  const cfg = saved.configuration;
  if (cfg.modelId !== 'imagebox') throw new Error('Configurazione non valida');
  const album = option.materials.find(m => m.id === cfg.albumMaterialId);
  const sameFabric = cfg.albumMaterialId === cfg.materialId;
  const rows: unknown[][] = [
    ['Laboratorio', option.labName], ['Modello', option.name], ['Codice modello fornitore', option.supplierCode || 'Non impostato'],
    ['Formato album (deciso dallo studio)', `${cfg.format.w} × ${cfg.format.h} cm ${cfg.format.w > cfg.format.h ? 'orizzontale' : 'verticale'}`],
    ['Tessuto della scatola (cornici e retro)', `${material.label} · ${material.supplierCode || 'codice non impostato'}`],
    ['Tessuto album (retro e dorso)', sameFabric ? 'Uguale alla scatola' : `${album?.label || 'Non disponibile'} · ${album?.supplierCode || 'codice non impostato'}`],
    ['Copertina album', { full: 'Foto piena', 'photo-plaque': 'Foto piccola al centro, su tessuto album', plaque: 'Placchetta in legno incisa, su tessuto album', 'split-photo-fabric': 'Foto verticale a destra, tessuto della scatola a sinistra' }[cfg.coverLayout]],
  ];
  if (cfg.coverLayout === 'plaque') rows.push(['Incisione placchetta', engravingLabel(cfg.coverEngraving, 'Nessuna')]);
  if (cfg.coverLayout === 'split-photo-fabric') rows.push(['Incisione sul tessuto', engravingLabel(cfg.coverEngraving, 'Nessuna')]);
  rows.push(
    ['Foto sul fondo della scatola', 'Stampata sul fondo, visibile con l’album estratto'],
    ['Plexiglass davanti', engravingLabel(cfg.glassEngraving, 'Trasparente, senza incisione')],
    ['Struttura', 'Plexiglass davanti, sopra, sotto e a sinistra; retro rivestito con il tessuto della scatola'],
    ['Apertura', 'L’album esce dal lato destro; il lato sinistro è chiuso in plexiglass'],
    ['Versione fotolibro', saved.version], ['Revisione mockup confermata', saved.revision], ['Confermato dallo studio', saved.confirmedAt],
  );
  return renderReport(option, saved, rows, previews);
}

async function buildRespiroReport(saved: SavedMockup, material: { label: string; supplierCode: string }, previews: z.infer<typeof mockupConfirmSchema>['previews']): Promise<Buffer> {
  const option = saved.option!;
  const cfg = saved.configuration;
  if (cfg.modelId !== 'respiro') throw new Error('Configurazione non valida');
  const spine = option.materials.find(m => m.id === cfg.spineMaterialId);
  const rows: unknown[][] = [
    ['Laboratorio', option.labName], ['Modello', option.name], ['Codice modello fornitore', option.supplierCode || 'Non impostato'],
    ['Formato album (deciso dallo studio)', `${cfg.format.w} × ${cfg.format.h} cm orizzontale`],
    ['Colore della fascia', RESPIRO_BAND_LABELS[cfg.bandColor]],
    ['Tessuto copertina', `${material.label} · ${material.supplierCode || 'codice non impostato'}`],
    ['Tessuto dorso', `${spine?.label || 'Non disponibile'} · ${spine?.supplierCode || 'codice non impostato'}`],
    ['Foto copertina', 'Nella finestra della copertina, visibile attraverso il vetro'],
    ['Frase sul dorso (corsivo)', `«${cfg.spineText}»`],
    ['Struttura', 'Cornice bianca laccata con vetro davanti, retro chiuso; supporto bianco a sinistra con due lastre in plexiglass'],
    ['Apertura', 'L’album esce dal lato sinistro'],
    ['Versione fotolibro', saved.version], ['Revisione mockup confermata', saved.revision], ['Confermato dallo studio', saved.confirmedAt],
  ];
  return renderReport(option, saved, rows, previews);
}
