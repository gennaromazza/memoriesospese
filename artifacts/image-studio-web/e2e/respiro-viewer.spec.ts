import { readFileSync } from "node:fs";
import { expect, test, type Frame, type Locator, type Page } from "@playwright/test";

// Respiro (Peppe Lab): visualizzatore 3D autonomo, non ancora collegato alla piattaforma.
// 1) da solo, come lo apre lo studio per provarlo; 2) dentro una pagina che fa la parte della piattaforma,
// con lo stesso canale `memorie-mockup-v1` del componente PhotobookMockup; 3) sul telefono.
// Le foto e i controlli sono veri; nessuna API: la piattaforma è simulata dalla pagina host.

const catalog = JSON.parse(readFileSync(new URL("../public/mockups/custodia-v1/peppe-lab-catalog.json", import.meta.url), "utf8")) as {
  variants: { id: string; legacyId: string; label: string; appearanceRevision: number }[];
};
const fabric = (legacyId: string) => {
  const variant = catalog.variants.find(v => v.legacyId === legacyId);
  if (!variant) throw new Error(`Tessuto ${legacyId} assente dal catalogo`);
  return variant;
};
const photoId = "10000000-0000-4000-8000-0000000000aa";
const saved = {
  modelId: "respiro", assetRevision: 1,
  materialId: fabric("city-04").id, appearanceRevision: fabric("city-04").appearanceRevision,
  spineMaterialId: fabric("alcantara-04").id, spineAppearanceRevision: fabric("alcantara-04").appearanceRevision,
  bandColor: "tortora", format: { w: 35, h: 25 }, coverPhotoAssetId: photoId, spineText: "Giulia e Marco",
};
const allowed = ["city-04", "alcantara-04", "mist-08"].map(id => ({ id: fabric(id).id }));

type Color = "red" | "blue";
/** Quota di pixel di un colore puro nell'immagine: serve a dire se la foto caricata si vede davvero. */
async function colorShare(page: Page, image: Buffer | string, color: Color): Promise<number> {
  const src = typeof image === "string" ? image : `data:image/png;base64,${image.toString("base64")}`;
  return page.evaluate(async ({ src, color }) => {
    const bitmap = await createImageBitmap(await (await fetch(src)).blob());
    const c = document.createElement("canvas"); c.width = bitmap.width; c.height = bitmap.height;
    const x = c.getContext("2d")!; x.drawImage(bitmap, 0, 0);
    const px = x.getImageData(0, 0, c.width, c.height).data;
    let hits = 0;
    for (let i = 0; i < px.length; i += 4) {
      const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
      if (color === "red" ? r > 160 && g < 80 && b < 80 : b > 160 && r < 60 && g < 120) hits++;
    }
    return hits / (px.length / 4);
  }, { src, color });
}
const viewportShare = async (page: Page, canvas: Locator, color: Color) => colorShare(page, await canvas.screenshot(), color);

/** Immagine di prova a tinta unita, creata nel browser. */
async function pngOf(page: Page, color: string): Promise<Buffer> {
  const bytes = await page.evaluate(async color => {
    const c = document.createElement("canvas"); c.width = 600; c.height = 900;
    const x = c.getContext("2d")!; x.fillStyle = color; x.fillRect(0, 0, 600, 900);
    const blob: Blob = await new Promise(r => c.toBlob(b => r(b!), "image/png"));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, color);
  return Buffer.from(bytes);
}

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  return errors;
}

test("da solo: fascia, tessuti, foto della copertina, frase sul dorso e formati solo orizzontali", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/mockups/respiro-v1/index.html#studio");
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 60_000 });
  const summary = page.locator("#configurationSummary");
  const canvas = page.locator("#viewport");

  // Passo 1: la fascia esiste solo in azzurro, rosa e tortora.
  await expect(page.locator("#stepTitle")).toHaveText("Colore della fascia");
  await expect(page.locator("[data-band]")).toHaveText(["Azzurro", "Rosa", "Tortora"]);
  await expect(page.locator('[data-band="rosa"]')).toHaveAttribute("aria-pressed", "true");
  await page.locator('[data-band="tortora"]').click();
  await expect(page.locator('[data-band="tortora"]')).toHaveAttribute("aria-pressed", "true");
  await expect(summary).toContainText("Fascia: tortora");

  // Strumenti studio: solo formati orizzontali; il formato cambia le misure.
  await page.locator("#openStudio").click();
  await expect(page.locator("[data-format]")).toHaveText(["30 × 20 orizzontale", "35 × 25 orizzontale", "40 × 30 orizzontale"]);
  await page.locator('[data-format="40x30"]').click();
  await expect(summary).toContainText("Formato album: 40 × 30 cm (orizzontale)");
  await page.keyboard.press("Escape");

  // Passo 2: tessuto della copertina e del dorso, scelti con un clic; con cambi rapidi vince l'ultimo.
  await page.locator("#next").click();
  await expect(page.locator("#stepTitle")).toHaveText("I tessuti dell’album");
  const swatch = (target: string, legacyId: string) => page.locator(`[data-target="${target}"][data-finish="${fabric(legacyId).id}"]`);
  await expect(page.locator('[data-target="cover"]')).toHaveCount(catalog.variants.length);
  /** Come il cliente: apre la famiglia del tessuto se è chiusa, poi sceglie il campione. */
  const pick = async (target: string, legacyId: string) => {
    const button = swatch(target, legacyId), family = button.locator("xpath=ancestor::details[1]");
    if (!(await family.evaluate(d => (d as HTMLDetailsElement).open))) await family.locator("summary").click();
    await button.click();
  };
  await pick("cover", "mist-02");
  await pick("cover", "city-06");
  await pick("spine", "mist-08");
  await expect(swatch("cover", "city-06")).toHaveAttribute("aria-pressed", "true");
  await expect(swatch("spine", "mist-08")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-target="cover"][aria-pressed="true"]')).toHaveCount(1);
  await expect(summary).toContainText(`Tessuto della copertina: ${fabric("city-06").label}`);
  await expect(summary).toContainText(`Tessuto del dorso: ${fabric("mist-08").label}`);

  // Passo 3: foto della copertina dal dispositivo, con i file da rifiutare.
  await page.locator("#next").click();
  await expect(page.locator("#stepTitle")).toHaveText("Foto della copertina");
  const upload = page.locator("#coverUpload");
  await upload.setInputFiles({ name: "nota.txt", mimeType: "text/plain", buffer: Buffer.from("ciao") });
  await expect(page.locator("#coverStatus")).toHaveText("Formato non supportato: usa JPG, PNG o WebP.");
  await upload.setInputFiles({ name: "rotta.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(200) });
  await expect(page.locator("#coverStatus")).toHaveText("Impossibile leggere questo file.");
  await upload.setInputFiles({ name: "enorme.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(21 * 1024 * 1024) });
  await expect(page.locator("#coverStatus")).toHaveText("Il file supera i 20 MB.");
  expect(await viewportShare(page, canvas, "red")).toBeLessThan(.005);
  await upload.setInputFiles({ name: "rossa.png", mimeType: "image/png", buffer: await pngOf(page, "#d10000") });
  await expect(page.locator("#coverStatus")).toHaveText("Caricata: rossa.png");
  await expect(summary).toContainText("Foto nella finestra: rossa.png");
  // La foto si vede davvero nella finestra della cornice.
  await expect.poll(() => viewportShare(page, canvas, "red"), { timeout: 15_000 }).toBeGreaterThan(.02);

  // Passo 4: la frase sul dorso, al massimo 40 caratteri, spazi in più tolti.
  await page.locator("#next").click();
  await expect(page.locator("#stepTitle")).toHaveText("Frase sul dorso");
  await expect(page.locator('[data-mode="side"]')).toHaveAttribute("aria-pressed", "true");
  const text = page.locator("#spineText");
  await text.fill("x".repeat(60));
  await expect(text).toHaveValue("x".repeat(40));
  await expect(page.locator("#spineTextCount")).toHaveText("40 / 40");
  await text.fill("  La mia   Prima Comunione ");
  await expect(summary).toContainText("Frase sul dorso: «La mia Prima Comunione»");

  // Passo 5: riepilogo con tutte le scelte.
  await page.locator("#next").click();
  await expect(page.locator("#stepTitle")).toHaveText("Riepilogo");
  await expect(summary).toContainText("Fascia: tortora");
  await expect(summary).toContainText("Formato album: 40 × 30 cm");

  // Le viste: l'album si sfila e torna dentro.
  for (const mode of ["open", "back", "closed"]) {
    await page.locator(`[data-mode="${mode}"]`).click();
    await expect(page.locator(`[data-mode="${mode}"]`)).toHaveAttribute("aria-pressed", "true");
  }
  // L'unico errore atteso è la foto rovinata caricata apposta, che il visualizzatore scrive in console.
  expect(errors.filter(e => !/EncodingError|decod/i.test(e))).toEqual([]);
  expect(errors.length).toBeLessThanOrEqual(1);
});

async function openHost(page: Page, query = "") {
  await page.goto(`/harness/host.html${query}`);
  await expect.poll(() => page.evaluate(() => (window as unknown as { messages: { type: string }[] }).messages.some(m => m.type === "ready")), { timeout: 60_000 }).toBe(true);
  const frame = page.frame({ url: /respiro-v1\/index\.html/ });
  if (!frame) throw new Error("Visualizzatore non trovato");
  return frame;
}
type Message = { type: string; configuration?: typeof saved; previews?: { label: string; image: string }[]; slot?: string; source?: string; photoId?: string };
const messages = (page: Page) => page.evaluate(() => (window as unknown as { messages: Message[] }).messages);
const lastOf = async (page: Page, type: string) => (await messages(page)).filter(m => m.type === type).at(-1);
/** Manda un messaggio al visualizzatore e aspetta la risposta `until` arrivata dopo l'invio. */
async function sendAndWait(page: Page, data: Record<string, unknown>, until: string, withPhoto?: string) {
  const before = (await messages(page)).length;
  await page.evaluate(async ({ data, withPhoto }) => {
    const w = window as unknown as { sendToViewer: (d: unknown) => void };
    if (withPhoto) {
      const c = document.createElement("canvas"); c.width = 800; c.height = 600;
      const x = c.getContext("2d")!; x.fillStyle = withPhoto; x.fillRect(0, 0, 800, 600);
      const blob: Blob = await new Promise(r => c.toBlob(b => r(b!), "image/jpeg", .92));
      (data as { photos: unknown }).photos = { cover: { id: (data as { photoId: string }).photoId, blob, name: "galleria-01.jpg" } };
    }
    w.sendToViewer(data);
  }, { data, withPhoto });
  await expect.poll(async () => (await messages(page)).slice(before).some(m => m.type === until || m.type === "fatal-error"), { timeout: 30_000 }).toBe(true);
  const fresh = (await messages(page)).slice(before);
  expect(fresh.map(m => m.type)).not.toContain("fatal-error");
  return fresh;
}

test("nella piattaforma: riapertura, foto dalla galleria, tessuti ammessi, dati sbagliati, sola lettura ed esportazione", async ({ page }) => {
  const errors = watchErrors(page);
  const viewer: Frame = await openHost(page);

  // Riapertura di una configurazione salvata, con la foto scelta dalla galleria e i soli tessuti del laboratorio.
  await sendAndWait(page, { type: "apply", photoId, option: { setup: { format: { w: 35, h: 25 } }, materials: allowed }, configuration: saved }, "applied", "#0050d0");
  expect((await lastOf(page, "change"))?.configuration).toEqual(saved);
  await expect(viewer.locator("#coverStatus")).toHaveText("Foto scelta: galleria-01.jpg");
  await expect(viewer.locator("#spineText")).toHaveValue("Giulia e Marco");
  await expect(viewer.locator('[data-band="tortora"]')).toHaveAttribute("aria-pressed", "true");
  await expect(viewer.locator('[data-target="cover"]')).toHaveCount(allowed.length);
  await expect(viewer.locator('[data-target="spine"]')).toHaveCount(allowed.length);

  // Un formato verticale non esiste per Respiro: resta quello di prima.
  await sendAndWait(page, { type: "apply", option: { setup: { format: { w: 20, h: 30 } } }, configuration: saved }, "applied");
  expect((await lastOf(page, "change"))?.configuration?.format).toEqual({ w: 35, h: 25 });

  // Tessuto inesistente e colore della fascia non previsto: si tengono le scelte valide e si avvisa.
  // Il visualizzatore lo scrive anche in console: è l'unico errore atteso in questo test.
  await sendAndWait(page, { type: "apply", option: {}, configuration: { ...saved, materialId: "00000000-0000-4000-8000-000000000000", bandColor: "verde", spineText: "a".repeat(80) } }, "applied");
  await expect(viewer.locator("#status")).toHaveText("Impossibile caricare questo rivestimento. Riprova.");
  const afterBad = (await lastOf(page, "change"))?.configuration;
  expect(afterBad?.materialId).toBe(saved.materialId);
  expect(afterBad?.bandColor).toBe("tortora");
  expect(afterBad?.spineText).toHaveLength(40);
  await sendAndWait(page, { type: "apply", option: {}, configuration: saved }, "applied");
  await expect(viewer.locator("#status")).toHaveText("");

  // Pulsanti di scelta della foto (passo 3) e galleria del telefono: la scelta va alla piattaforma.
  await viewer.locator("#next").click();
  await viewer.locator("#next").click();
  await expect(viewer.locator("#stepTitle")).toHaveText("Foto della copertina");
  let before = (await messages(page)).length;
  await viewer.locator('[data-pick="cover:gallery"]').click();
  await viewer.locator('[data-pick="cover:upload"]').click();
  await expect.poll(async () => (await messages(page)).slice(before).filter(m => m.type === "pick-photo").map(m => `${m.slot}:${m.source}`)).toEqual(["cover:gallery", "cover:upload"]);
  const pixel = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
  await page.evaluate(pixel => (window as unknown as { sendToViewer: (d: unknown) => void }).sendToViewer({
    type: "gallery", photos: [{ id: "p1", name: "uno", url: pixel, chapterId: "c1" }, { id: "p2", name: "due", url: pixel, chapterId: "c2" }],
    chapters: [{ id: "c1", titolo: "Chiesa" }, { id: "c2", titolo: "Festa" }],
  }), pixel);
  const gallery = viewer.locator('[data-gallery="cover"]');
  await expect(gallery.locator(".mq-thumbs button")).toHaveCount(2);
  await gallery.locator(".mq-chips button", { hasText: "Festa" }).dispatchEvent("click");
  await expect(gallery.locator(".mq-thumbs button")).toHaveCount(1);
  before = (await messages(page)).length;
  await gallery.locator(".mq-thumbs button").dispatchEvent("click");
  await expect.poll(async () => (await messages(page)).slice(before).find(m => m.type === "pick-gallery")?.photoId).toBe("p2");

  // Sola lettura: tutti i comandi bloccati, nessuna modifica; poi di nuovo modificabile.
  await page.evaluate(() => (window as unknown as { sendToViewer: (d: unknown) => void }).sendToViewer({ type: "lock", readOnly: true }));
  const controls = viewer.locator(".panel-content button, .panel-content input");
  await expect(viewer.locator("body")).toHaveClass(/locked/);
  const total = await controls.count();
  for (let i = 0; i < total; i++) await expect(controls.nth(i)).toBeDisabled();
  await page.evaluate(() => (window as unknown as { sendToViewer: (d: unknown) => void }).sendToViewer({ type: "lock", readOnly: false }));
  await expect(viewer.locator("body")).not.toHaveClass(/locked/);
  await expect(viewer.locator('[data-band="azzurro"]')).toBeEnabled();

  // Esportazione per il report: otto viste, con la foto blu davvero nella finestra.
  const exported = (await sendAndWait(page, { type: "export", requestId: "e2e" }, "exported")).find(m => m.type === "exported")!;
  expect(exported.configuration).toEqual(saved);
  expect(exported.previews?.map(p => p.label)).toEqual([
    "Vista frontale", "Tre quarti", "Foto nella finestra", "Fascia", "Frase sul dorso", "Album fuori", "Copertina dell’album", "Retro chiuso",
  ]);
  const photoView = exported.previews!.find(p => p.label === "Foto nella finestra")!;
  expect(await colorShare(page, photoView.image, "blue")).toBeGreaterThan(.1);
  expect(errors.filter(e => !e.includes("Rivestimento non consentito per questo modello"))).toEqual([]);
  expect(errors).toHaveLength(1);
});

test("sul telefono: passi a schermo pieno, 3D in miniatura e invio allo studio", async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 390, height: 780 });
  const viewer = await openHost(page, "?w=375&h=760");
  await page.evaluate(() => (window as unknown as { sendToViewer: (d: unknown) => void }).sendToViewer({ type: "layout", phone: true, startIn3d: false }));
  await sendAndWait(page, { type: "apply", option: { setup: { format: { w: 30, h: 20 } } }, configuration: null }, "applied");
  await expect(viewer.locator("body")).toHaveClass(/mq-phone/);
  await expect(viewer.locator("#closeHost")).toBeVisible();
  await viewer.locator("#pipOpen").click();
  await expect(viewer.locator("body")).toHaveClass(/mq-3d/);
  await viewer.locator("#pipClose").click();
  await expect(viewer.locator("body")).not.toHaveClass(/mq-3d/);
  for (let i = 0; i < 4; i++) await viewer.locator("#next").click();
  await expect(viewer.locator("#stepTitle")).toHaveText("Ecco il tuo Respiro");
  await page.evaluate(() => (window as unknown as { sendToViewer: (d: unknown) => void }).sendToViewer({ type: "status", text: "Pronto da inviare", canSubmit: true, submitLabel: "Invia allo studio" }));
  const before = (await messages(page)).length;
  await viewer.locator("#submitHost").click();
  await viewer.locator("#closeHost").click();
  await expect.poll(async () => (await messages(page)).slice(before).map(m => m.type).filter(t => t === "submit" || t === "close")).toEqual(["submit", "close"]);
  expect(errors).toEqual([]);
});
