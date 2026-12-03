import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const projectId = "wedding-gallery-397b6";
const authEmulator = "http://127.0.0.1:9091";
const firestoreEmulator = "http://127.0.0.1:8091";
const adminEmail = "gennaro.mazzacane@gmail.com";
const firestoreDocumentsUrl =
  `${firestoreEmulator}/v1/projects/${projectId}/databases/(default)/documents`;

function firestoreValue(value: unknown): Record<string, unknown> {
  if (value === null) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(firestoreValue) } };
  if (typeof value === "object") {
    return {
      mapValue: {
        fields: Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .filter(([, child]) => child !== undefined)
            .map(([key, child]) => [key, firestoreValue(child)]),
        ),
      },
    };
  }
  throw new Error(`Valore fixture Firestore non supportato: ${typeof value}`);
}

async function resetLocalEmulators(): Promise<void> {
  const [authReset, firestoreReset] = await Promise.all([
    fetch(`${authEmulator}/emulator/v1/projects/${projectId}/accounts`, { method: "DELETE" }),
    fetch(
      `${firestoreEmulator}/emulator/v1/projects/${projectId}/databases/(default)/documents`,
      { method: "DELETE" },
    ),
  ]);
  if (!authReset.ok || !firestoreReset.ok) {
    throw new Error(`Reset emulator locale fallito (Auth ${authReset.status}, Firestore ${firestoreReset.status}).`);
  }
}

async function createAuthenticatedAdmin(): Promise<{ password: string; idToken: string }> {
  const password = `E2E-${randomBytes(18).toString("hex")}!`;
  const response = await fetch(
    `${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=quote-signature-recipients-e2e`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: adminEmail, password, returnSecureToken: true }),
    },
  );
  if (!response.ok) {
    throw new Error(`Creazione account admin locale fallita: ${response.status} ${await response.text()}`);
  }
  const { idToken } = (await response.json()) as { idToken: string };
  return { password, idToken };
}

async function writeFirestoreDocument(
  idToken: string,
  path: string,
  data: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(`${firestoreDocumentsUrl}/${path}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      fields: Object.fromEntries(
        Object.entries(data).map(([key, value]) => [key, firestoreValue(value)]),
      ),
    }),
  });
  if (!response.ok) {
    throw new Error(`Seed fixture locale fallito per ${path}: ${response.status} ${await response.text()}`);
  }
}

async function seedTemporaryQuote(): Promise<{
  password: string;
  quoteId: string;
  clientId: string;
  oldSnapshotEmail: string;
}> {
  await resetLocalEmulators();
  const session = await createAuthenticatedAdmin();
  const tag = randomBytes(6).toString("hex");
  const quoteId = `e2e-signature-recipients-${tag}`;
  const clientId = `e2e-signature-client-${tag}`;
  const oldSnapshotEmail = `storica-${tag}@example.test`;

  await Promise.all([
    writeFirestoreDocument(session.idToken, `clienti/${clientId}`, {
      nome: "Mario",
      cognome: "Test Firma",
      email: "",
      indirizzoFiscaleUguale: true,
      tags: [],
      sourceRefs: { bookingIds: [], orderIds: [], galleryIds: [] },
      lifecycle: { status: "cliente_attivo" },
    }),
    writeFirestoreDocument(session.idToken, `quotes/${quoteId}`, {
      clienteId: clientId,
      clientiInfo: [{
        id: clientId,
        nome: "Mario",
        cognome: "Test Firma",
        email: oldSnapshotEmail,
      }],
      jobInfo: { nomeEvento: `Verifica firma ${tag}` },
      status: "inviato",
      type: "fisso",
      products: [],
      totalAfterDiscount: 0,
      publicToken: `e2e-public-${tag}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
  ]);

  return { ...session, quoteId, clientId, oldSnapshotEmail };
}

async function blockExternalRequests(page: Page, localOrigin: string): Promise<void> {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (
      url.origin === localOrigin ||
      url.origin === authEmulator ||
      url.origin === firestoreEmulator
    ) {
      await route.continue();
      return;
    }
    await route.abort();
  });
}

test("corregge il recapito reale e conferma la firma solo al nuovo indirizzo", async ({ page, baseURL }) => {
  const { password, quoteId, oldSnapshotEmail } = await seedTemporaryQuote();
  const localOrigin = new URL(baseURL!).origin;
  let submittedRecipients: unknown;

  await blockExternalRequests(page, localOrigin);
  await page.route(`**/api/quotes/${quoteId}/signature/manual`, async (route) => {
    submittedRecipients = route.request().postDataJSON()?.confirmedRecipientEmails;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        message: "Firma registrata",
        emailStatus: "sent",
        emailMessage: "Conferma intercettata dal test locale",
      }),
    });
  });

  await page.goto("/admin");
  const cookieButton = page.getByRole("button", { name: "Solo Necessari" });
  if (await cookieButton.isVisible().catch(() => false)) await cookieButton.click();
  await page.getByLabel("Email").fill(adminEmail);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Accedi" }).click();
  await expect(page).toHaveURL(/\/admin\/dashboard(?:$|[?#])/);

  await page.goto("/quote-management-demo");
  await page.getByTestId(`button-select-quote-${quoteId}`).click();
  await page.getByTestId("button-manual-signature").click();
  await expect(page.getByText("Email mancante")).toBeVisible();
  await expect(page.getByRole("button", { name: "Inserisci firma senza email" })).toBeVisible();

  await page.getByRole("button", { name: "Apri scheda cliente" }).click();
  const clientDialog = page.getByRole("dialog", { name: "Modifica Cliente" });
  await expect(clientDialog).toBeVisible();
  const newEmail = `firma-${randomBytes(6).toString("hex")}@example.test`;
  await clientDialog.getByTestId("input-email").fill(newEmail);
  await clientDialog.getByTestId("button-submit").click();

  await expect(clientDialog).toBeHidden();
  await expect(page.getByText(newEmail, { exact: true })).toHaveCount(2);
  await expect(page.getByText(oldSnapshotEmail, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Inserisci Firma" })).toBeEnabled();

  await page.getByLabel("Nome Firmante *").fill("Mario Test Firma");
  await page.getByLabel("Data Firma *").fill("2026-12-02");
  await page.getByRole("button", { name: "Inserisci Firma" }).click();

  await expect.poll(() => submittedRecipients).toEqual([newEmail]);
  await expect(page.getByRole("dialog", { name: "Inserimento Firma Manuale" })).toBeHidden();
});

test.afterEach(async () => {
  await resetLocalEmulators();
});
