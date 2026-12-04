import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const projectId = "wedding-gallery-397b6";
const authEmulator = "http://127.0.0.1:9091";
const firestoreEmulator = "http://127.0.0.1:8091";
const adminEmail = "gennaro.mazzacane@gmail.com";
const firestoreDocumentsUrl =
  `${firestoreEmulator}/v1/projects/${projectId}/databases/(default)/documents`;

function firestoreValue(value: unknown): Record<string, unknown> {
  if (value instanceof Date) return { timestampValue: value.toISOString() };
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
    `${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=booking-notification-scroll-e2e`,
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
  path: string,
  data: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(`${firestoreDocumentsUrl}/${path}`, {
    method: "PATCH",
    headers: {
      // Il token owner è riservato alle fixture dell’emulatore e aggira le regole.
      Authorization: "Bearer owner",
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

async function seedAdminDashboard(): Promise<{
  password: string;
  idToken: string;
  bookingId: string;
}> {
  await resetLocalEmulators();
  const session = await createAuthenticatedAdmin();
  const tag = randomBytes(6).toString("hex");
  const activeCampaignId = `e2e-scroll-active-${tag}`;
  const archivedCampaignId = `e2e-scroll-archived-${tag}`;
  const bookingId = `e2e-notification-target-${tag}`;
  const now = new Date();

  await Promise.all([
    writeFirestoreDocument(`booking_campaigns/${activeCampaignId}`, {
      nome: `Campagna attiva ${tag}`,
      attiva: true,
      dataInizio: new Date(now.getTime() - 7 * 86400000),
      dataFine: new Date(now.getTime() + 90 * 86400000),
      richiedeApprovazione: true,
      richiedeAcconto: false,
    }),
    writeFirestoreDocument(`booking_campaigns/${archivedCampaignId}`, {
      nome: `Campagna archiviata ${tag}`,
      attiva: false,
      dataInizio: new Date(now.getTime() - 30 * 86400000),
      dataFine: new Date(now.getTime() + 90 * 86400000),
      richiedeApprovazione: true,
      richiedeAcconto: false,
    }),
    ...Array.from({ length: 5 }, (_, index) => {
      const bookingDate = new Date();
      bookingDate.setHours(12, 0, 0, 0);
      bookingDate.setDate(bookingDate.getDate() + index + 1);
      return writeFirestoreDocument(`bookings/e2e-scroll-filler-${tag}-${index}`, {
        campaignId: activeCampaignId,
        cliente: {
          nome: `Cliente ${index + 1}`,
          cognome: "Test",
          email: `filler-${index}-${tag}@example.test`,
          whatsapp: "+393331234567",
        },
        dataShootingInizio: bookingDate,
        dataShootingFine: new Date(bookingDate.getTime() + 60 * 60 * 1000),
        note: "",
        stato: "confermata",
        dataVisualizzazione: now,
        emailRicevutaInviata: true,
        emailConfermataInviata: true,
        createdAt: now,
        updatedAt: now,
      });
    }),
    (() => {
      const bookingDate = new Date();
      bookingDate.setHours(12, 0, 0, 0);
      bookingDate.setDate(bookingDate.getDate() + 6);
      return writeFirestoreDocument(`bookings/${bookingId}`, {
        campaignId: archivedCampaignId,
        cliente: {
          nome: "Prenotazione",
          cognome: "Da Raggiungere",
          email: `target-${tag}@example.test`,
          whatsapp: "+393331234567",
        },
        dataShootingInizio: bookingDate,
        dataShootingFine: new Date(bookingDate.getTime() + 60 * 60 * 1000),
        note: "",
        stato: "in_attesa",
        emailRicevutaInviata: true,
        emailConfermataInviata: false,
        createdAt: now,
        updatedAt: now,
      });
    })(),
  ]);

  return { ...session, bookingId };
}

async function signInAsAdmin(page: Page, password: string): Promise<void> {
  await page.goto("/admin");
  const cookieButton = page.getByRole("button", { name: "Solo Necessari" });
  if (await cookieButton.isVisible().catch(() => false)) await cookieButton.click();
  await page.getByLabel("Email").fill(adminEmail);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Accedi" }).click();
  await expect(page).toHaveURL(/\/admin\/dashboard(?:$|[?#])/);
}

async function allowLocalRequestsOnly(page: Page, localOrigin: string): Promise<void> {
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

test("il banner apre e raggiunge la prenotazione anche fuori dall’elenco iniziale", async ({
  page,
  baseURL,
}) => {
  const { password, idToken, bookingId } = await seedAdminDashboard();
  const localOrigin = new URL(baseURL!).origin;

  await allowLocalRequestsOnly(page, localOrigin);
  const notificationResponse = await page.request.get(`${localOrigin}/api/jobs/notifications`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  expect(notificationResponse.ok()).toBeTruthy();
  const notificationPayload = await notificationResponse.json();
  expect(notificationPayload.notifications.some(
    (notification: { resourceId?: string }) => notification.resourceId === bookingId,
  )).toBeTruthy();

  await signInAsAdmin(page, password);

  await expect(page.getByText("Hai 1 nuova prenotazione da approvare!")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("button-go-to-pending-booking").click();

  const targetCard = page.getByTestId(`booking-card-${bookingId}`);
  await expect(targetCard).toBeInViewport();
  await expect(targetCard).toHaveClass(/ring-4 ring-blue-500/);
});

test.afterEach(async () => {
  await resetLocalEmulators();
});
