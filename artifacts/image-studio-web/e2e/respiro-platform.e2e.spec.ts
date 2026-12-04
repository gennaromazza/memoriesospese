import { expect, test, type Page } from "@playwright/test";

// Il cliente personalizza il Respiro assegnato dallo studio, nella pagina vera del fotolibro:
// formato imposto (orizzontale), fascia, foto della finestra dalla galleria, frase sul dorso, salvataggio e riapertura.
// Il visualizzatore 3D è quello vero; le API sono simulate.
const port = process.env.PHOTOBOOK_CLIENT_E2E_PORT ?? "4179";
const localOrigin = `http://127.0.0.1:${port}`;
const token = "e2e-respiro-token";
const city04 = "2f1a14c3-c6a5-59ee-8965-fc5a3e0df076";
const alcantara04 = "ef8dc443-0d09-5102-80f2-9fd66760b22b";
const coverPhoto = "10000000-0000-4000-8000-000000000021";
const option = {
  id: "20000000-0000-4000-8000-000000000003", name: "Respiro", supplierCode: "RSP-01", rendererId: "respiro", active: true,
  materialIds: [city04, alcantara04],
  materials: [{ id: city04, label: "City 04", supplierCode: "PL-C04" }, { id: alcantara04, label: "Alcantara 04", supplierCode: "PL-A04" }],
  labId: "peppelab", labName: "Peppe Lab",
  setup: { format: { w: 35, h: 25 } },
};

async function jpeg(page: Page, color: string) {
  const data = await page.evaluate(async c => {
    const canvas = document.createElement("canvas"); canvas.width = 600; canvas.height = 400;
    const x = canvas.getContext("2d")!; x.fillStyle = c; x.fillRect(0, 0, 600, 400);
    const blob: Blob = await new Promise(r => canvas.toBlob(b => r(b!), "image/jpeg", 0.9));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, color);
  return Buffer.from(data);
}

test("il cliente personalizza il Respiro, salva e lo ritrova riaprendo il link", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/");
  const image = await jpeg(page, "#c36");
  let saveBody: { revision: number; configuration: Record<string, unknown>; selection: unknown; offerRevision: number } | undefined;
  let saved: object | null = null;

  await page.route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== localOrigin) { await route.abort(); return; }
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    const base = `/api/photobooks/by-token/${token}`;
    if (url.pathname === `${base}/gallery-photos`) return json({ photos: [{ id: "g1", name: "foto.jpg", url: `${localOrigin}/x.jpg`, thumbnailUrl: `${localOrigin}/x.jpg` }], chapters: [] });
    if (url.pathname === `${base}/mockup/gallery-photo`) return json({ id: coverPhoto, name: "foto.jpg", source: "gallery", photoId: "g1", width: 600, height: 400 });
    if (url.pathname === `${base}/mockup/photos/${coverPhoto}`) return route.fulfill({ status: 200, contentType: "image/jpeg", body: image });
    if (url.pathname === `${base}/mockup` && request.method() === "PUT") {
      saveBody = request.postDataJSON();
      saved = { revision: saveBody!.revision + 1, version: 1, status: "draft", updatedAt: "2026-12-04T10:00:00.000Z", updatedBy: "client", selection: saveBody!.selection, configuration: saveBody!.configuration, option };
      return json(saved);
    }
    if (url.pathname === `${base}/mockup`) return json({ version: 1, mockupPath: "client", editable: true, enabled: true, approvalRequired: false, saved, offer: { revision: 1, mode: "fixed", options: [option] }, modelMode: "fixed", modelSelection: { labId: "peppelab", modelId: option.id }, offerError: null });
    if (url.pathname === base) return json({ photobook: { id: "e2e-rsp", name: "Fotolibro", galleryId: "g", token, currentVersion: 1, versions: [{ version: 1, pageCount: 0 }], approval: { version: 1 }, mockupPath: "client" }, version: 1, pages: [], requests: [] });
    if (request.method() === "GET" || request.method() === "HEAD") return route.continue();
    return route.abort();
  });

  await page.goto(`/fotolibro/${token}`);
  await page.getByRole("button", { name: "Solo Necessari" }).click({ timeout: 5_000 }).catch(() => undefined);
  await page.getByRole("button", { name: /Personalizza il tuo album|Apri il tuo album|Personalizza album/ }).first().click();

  const viewer = page.frameLocator("iframe").first();
  await expect(viewer.locator("#stepTitle")).toHaveText("Colore della fascia", { timeout: 60_000 });
  // Il formato lo decide lo studio: il cliente non vede la finestra dello studio.
  await expect(viewer.locator("#openStudio")).toBeHidden();
  const rosa = viewer.locator('[data-band="rosa"]');
  await expect(async () => { await rosa.click(); await expect(rosa).toHaveAttribute("aria-pressed", "true", { timeout: 2_000 }); }).toPass({ timeout: 30_000 });
  const next = viewer.locator("#next");
  const advance = (title: string) => expect(async () => { await next.click(); await expect(viewer.locator("#stepTitle")).toHaveText(title, { timeout: 4_000 }); }).toPass({ timeout: 40_000 });

  await advance("I tessuti dell’album");
  await advance("Foto della copertina");
  await viewer.locator('[data-pick="cover:gallery"]').click();
  await page.getByRole("button", { name: /foto\.jpg/ }).first().click();
  await expect(viewer.locator("#coverStatus")).toContainText("Foto scelta", { timeout: 20_000 });
  await advance("Frase sul dorso");
  await viewer.locator("#spineText").fill("Giulia e Marco");
  await advance("Riepilogo");
  await expect(viewer.locator("#configurationSummary")).toContainText("35 × 25 cm");
  await expect(viewer.locator("#configurationSummary")).toContainText("Giulia e Marco");

  await page.getByRole("button", { name: "Salva bozza" }).click();
  await expect.poll(() => saveBody?.revision).toBe(0);
  expect(saveBody?.configuration).toMatchObject({
    modelId: "respiro", format: { w: 35, h: 25 }, bandColor: "rosa",
    coverPhotoAssetId: coverPhoto, spineText: "Giulia e Marco",
  });
  expect([city04, alcantara04]).toContain(saveBody?.configuration.materialId);
  expect([city04, alcantara04]).toContain(saveBody?.configuration.spineMaterialId);
  await expect(page.getByTestId("quadrobook-actions")).toContainText("Bozza salvata");

  // Riaprendo il link, fascia, frase e foto tornano come salvate.
  await page.reload();
  await page.getByRole("button", { name: /Personalizza il tuo album|Apri il tuo album|Personalizza album/ }).first().click();
  const restored = page.frameLocator("iframe").first();
  await expect(restored.locator("#spineText")).toHaveValue("Giulia e Marco", { timeout: 60_000 });
  await expect(restored.locator('[data-band="rosa"]')).toHaveAttribute("aria-pressed", "true");
  await expect(restored.locator("#coverStatus")).toContainText("Foto scelta");

  // Il link di sola lettura riusa la configurazione, senza salvataggio.
  saved = { ...(saved as object), status: "confirmed" };
  await page.goto(`/fotolibro/${token}/mockup?version=1`);
  const readonly = page.frameLocator("iframe").first();
  await expect(readonly.locator("#spineText")).toHaveValue("Giulia e Marco", { timeout: 60_000 });
  await expect(readonly.locator("#spineText")).toBeDisabled();
  await expect(page.getByTestId("quadrobook-actions")).toHaveCount(0);
});

test("l'admin assegna il Respiro scegliendo solo tra i formati orizzontali", async ({ page }) => {
  const modelId = "30000000-0000-4000-8000-000000000003";
  const labs = [{ id: "peppelab", nome: "Peppe Lab", attivo: true, mockupCatalog: {
    revision: 1,
    materials: [{ id: city04, label: "City 04", supplierCode: "PL-C04" }, { id: alcantara04, label: "Alcantara 04", supplierCode: "PL-A04" }],
    models: [{ id: modelId, name: "Respiro", supplierCode: "RSP-01", rendererId: "respiro", active: true, materialIds: [city04, alcantara04] }],
  } }];
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== localOrigin) return route.abort();
    if (url.pathname === "/api/labs") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(labs) });
    if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    return route.continue();
  });
  await page.goto("/admin/__e2e/mockup-offer");
  await page.getByRole("button", { name: "Solo Necessari" }).click({ timeout: 8_000 }).catch(() => undefined);
  await page.getByRole("radio", { name: "Respiro" }).check();
  const setup = page.getByTestId("imagebox-setup");
  await expect(setup).toBeVisible();
  await expect(setup.getByRole("radio")).toHaveCount(3);
  await expect(setup.getByText("verticale")).toHaveCount(0);
  await expect(setup.getByRole("radio", { name: /30 × 20 cm orizzontale/ })).toBeChecked();
  await expect(setup.getByText(/grafiche da incidere/)).toHaveCount(0);
  await setup.getByRole("radio", { name: /40 × 30 cm orizzontale/ }).check();
  await page.getByRole("button", { name: /Salva modell/ }).last().click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __mockupOfferPublished?: unknown }).__mockupOfferPublished)).toMatchObject({
    mode: "fixed",
    selections: [{ labId: "peppelab", modelId, setup: { format: { w: 40, h: 30 } } }],
  });
});
