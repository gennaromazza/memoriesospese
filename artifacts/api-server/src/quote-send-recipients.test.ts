import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

const h = vi.hoisted(() => ({
  docs: {} as Record<string, Record<string, any>>,
  sendGmailEmail: vi.fn(async (..._args: any[]) => ({ success: true })),
  authEmail: "gennaro.mazzacane@gmail.com",
  transactionTail: Promise.resolve(),
}));

vi.mock("./firebase-admin.js", () => ({
  db: {
    collection: (name: string) => ({
      doc: (id: string) => ({
        collectionName: name,
        id,
        get: async () => ({
          id,
          exists: !!h.docs[name]?.[id],
          data: () => h.docs[name]?.[id],
        }),
        update: async (patch: Record<string, unknown>) => {
          if (!h.docs[name]?.[id]) throw new Error(`Document missing: ${name}/${id}`);
          Object.assign(h.docs[name][id], patch);
        },
        set: async (patch: Record<string, unknown>) => {
          h.docs[name] ??= {};
          h.docs[name][id] = { ...h.docs[name][id], ...patch };
        },
      }),
      add: async () => ({ id: "audit-event" }),
    }),
    runTransaction: async (callback: (transaction: any) => Promise<any>) => {
      const previous = h.transactionTail;
      let release!: () => void;
      h.transactionTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await callback({
          get: (reference: any) => reference.get(),
          update: (reference: any, patch: Record<string, unknown>) => reference.update(patch),
        });
      } finally {
        release();
      }
    },
  },
  FieldValue: {},
}));

vi.mock("firebase-admin/auth", () => ({
  getAuth: vi.fn(() => ({
    verifyIdToken: vi.fn(async (token: string) => {
      if (token === "invalid-token") throw new Error("Invalid token");
      return { email: h.authEmail, uid: "test-user" };
    }),
  })),
}));
vi.mock("./admin-security/admin-guard.js", () => ({ adminPasskeyGate: vi.fn(async () => null) }));
vi.mock("./job-aggregates.js", () => ({ recomputeJobQuoteStatus: vi.fn(async () => {}) }));
vi.mock("./follow-up-routes.js", () => ({ recordFollowUpEvent: vi.fn(async () => {}) }));
vi.mock("./job-routes.js", () => ({ ensureJobCalendarEvent: vi.fn(async () => {}) }));
vi.mock("./email-routes.js", () => ({
  sendGmailEmail: h.sendGmailEmail,
  authenticateFirebase: (_req: any, _res: any, next: () => void) => next(),
  getStudioContactInfo: async () => ({ name: "Studio Test", email: "studio@example.test", phone: "" }),
  createQuoteSignedEmailHTML: () => "",
  createPaymentReminderEmailHTML: () => "",
  createQuoteSentEmailHTML: () => "<p>Preventivo</p>",
  createAdminQuoteSignedNotificationHTML: () => "",
}));

import quoteRoutes from "./quote-routes.js";

let server: Server;
let baseUrl = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/quotes", quoteRoutes);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => server?.close());

beforeEach(() => {
  h.docs = { quotes: {}, clienti: {}, jobs: {}, paymentSchedules: {} };
  h.sendGmailEmail.mockReset();
  h.sendGmailEmail.mockResolvedValue({ success: true });
  h.authEmail = "gennaro.mazzacane@gmail.com";
  h.transactionTail = Promise.resolve();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function sendQuote(quote: Record<string, any>) {
  h.docs.quotes.quote1 = quote;
  const response = await fetch(`${baseUrl}/api/quotes/send-quote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quoteId: "quote1" }),
  });
  return { status: response.status, body: await response.json() as any };
}

async function sendSignedNotification(quote: Record<string, any>) {
  h.docs.quotes.quote1 = quote;
  const response = await fetch(`${baseUrl}/api/quotes/quote-signed-notification`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quoteId: "quote1" }),
  });
  return { status: response.status, body: await response.json() as any };
}

async function sendPaymentReminder(
  quoteData: Record<string, any>,
  overrides: Record<string, any> = {},
  options: { headers?: Record<string, string> } = {},
) {
  h.docs.quotes.quote1 = quoteData;
  h.docs.paymentSchedules.schedule1 ??= {
    quoteId: "quote1",
    payments: [{
      id: "payment1",
      stato: "atteso",
      dataScadenza: { toDate: () => new Date("2027-01-15T12:00:00Z") },
      importo: 100,
      descrizione: "Acconto",
    }],
    ...overrides,
  };
  const response = await fetch(`${baseUrl}/api/quotes/payment-reminder`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer admin-token",
      ...options.headers,
    },
    body: JSON.stringify({ paymentScheduleId: "schedule1", paymentIndex: 0 }),
  });
  return { status: response.status, body: await response.json() as any };
}

async function previewManualSignatureRecipients(quoteData: Record<string, any>) {
  h.docs.quotes.quote1 = quoteData;
  const response = await fetch(`${baseUrl}/api/quotes/quote1/signature/recipients`, {
    headers: { Authorization: "Bearer admin-token" },
  });
  return { status: response.status, body: await response.json() as any };
}

async function recordManualSignature(
  quoteData: Record<string, any>,
  recipients?: string[],
) {
  h.docs.quotes.quote1 = quoteData;
  const confirmedRecipientEmails = recipients
    ?? (await previewManualSignatureRecipients(quoteData)).body.recipientEmails;
  const response = await fetch(`${baseUrl}/api/quotes/quote1/signature/manual`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer admin-token",
    },
    body: JSON.stringify({
      clientName: "Mario Rossi",
      signedAt: "2026-11-20T12:00:00.000Z",
      confirmedRecipientEmails,
    }),
  });
  return { status: response.status, body: await response.json() as any };
}

function quote(overrides: Record<string, any> = {}) {
  return {
    jobId: "job1",
    clienteId: "client1",
    type: "fisso",
    status: "bozza",
    publicToken: "public-token",
    totalAfterDiscount: 500,
    clientiInfo: [{
      id: "client1",
      nome: "Mario",
      cognome: "Rossi",
      email: "nomail@placeholder.invalid",
    }],
    ...overrides,
  };
}

function signedQuote(overrides: Record<string, any> = {}) {
  return quote({
    status: "firmato",
    signature: {
      clientName: "Mario Rossi",
      signedAt: { toDate: () => new Date("2026-11-20T12:00:00Z") },
    },
    ...overrides,
  });
}

describe("POST /api/quotes/send-quote — recipient resolution", () => {
  it("uses the current email after the customer record was updated", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1"] };
    h.docs.clienti.client1 = { email: "Nuovo.Indirizzo@example.test" };
    const { status, body } = await sendQuote(quote());

    expect(status).toBe(200);
    expect(h.sendGmailEmail).toHaveBeenCalledWith(
      ["nuovo.indirizzo@example.test"],
      expect.any(String),
      expect.any(String),
    );
    expect(body.recipientEmails).toEqual(["nuovo.indirizzo@example.test"]);
    expect(h.docs.quotes.quote1.sentTo).toBe("nuovo.indirizzo@example.test");
  });

  it("sends to every current client on a multi-client job, once each", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2", "client1"] };
    h.docs.clienti.client1 = { email: "uno@example.test" };
    h.docs.clienti.client2 = { email: "DUE@example.test" };
    const { status, body } = await sendQuote(quote({
      clientiInfo: [
        { id: "client1", email: "old-one@example.test", nome: "Uno" },
        { id: "client2", email: "old-two@example.test", nome: "Due" },
      ],
    }));

    expect(status).toBe(200);
    expect(h.sendGmailEmail.mock.calls[0][0]).toEqual(["uno@example.test", "due@example.test"]);
    expect(body.recipientEmails).toEqual(["uno@example.test", "due@example.test"]);
    expect(h.docs.quotes.quote1.sentTo).toBe("uno@example.test, due@example.test");
  });

  it("refuses invalid current emails without falling back to stale snapshots or sending", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2"] };
    h.docs.clienti.client1 = { email: "nomail@placeholder.invalid" };
    h.docs.clienti.client2 = { email: "not-an-email" };
    const { status, body } = await sendQuote(quote({
      sentTo: "previously-used@example.test",
      clientiInfo: [
        { id: "client1", email: "nomail@placeholder.invalid" },
        { id: "client2", email: "old-valid-but-stale@example.test" },
      ],
    }));

    expect(status).toBe(400);
    expect(body.message).toMatch(/Nessun indirizzo email valido/);
    expect(h.sendGmailEmail).not.toHaveBeenCalled();
    expect(h.docs.quotes.quote1.sentTo).toBe("previously-used@example.test");
  });

  it("keeps a validated snapshot fallback for legacy quotes with no client record", async () => {
    const { status, body } = await sendQuote(quote({
      clienteId: undefined,
      jobId: undefined,
      clientiInfo: [
        { id: "", email: "legacy@example.test", nome: "Cliente" },
        { id: "", email: "nomail@placeholder.invalid", nome: "No email" },
      ],
      sentTo: "second@example.test, legacy@example.test",
    }));

    expect(status).toBe(200);
    expect(h.sendGmailEmail.mock.calls[0][0]).toEqual(["legacy@example.test", "second@example.test"]);
    expect(body.recipientEmails).toEqual(["legacy@example.test", "second@example.test"]);
    expect(h.docs.quotes.quote1.sentTo).toBe("legacy@example.test, second@example.test");
  });
});

describe("POST /api/quotes/quote-signed-notification — recipient resolution", () => {
  it("sends the confirmation to the client's current email, not the old snapshot", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1"] };
    h.docs.clienti.client1 = { email: "Nuovo.Indirizzo@example.test" };

    const { status, body } = await sendSignedNotification(signedQuote());

    expect(status).toBe(200);
    expect(h.sendGmailEmail).toHaveBeenCalledWith(
      ["nuovo.indirizzo@example.test"],
      expect.any(String),
      expect.any(String),
    );
    expect(body.recipientEmails).toEqual(["nuovo.indirizzo@example.test"]);
  });

  it("sends once to each current client on a multi-client quote", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2", "client1"] };
    h.docs.clienti.client1 = { email: "uno@example.test" };
    h.docs.clienti.client2 = { email: "DUE@example.test" };

    const { status, body } = await sendSignedNotification(signedQuote({
      clientiInfo: [
        { id: "client1", email: "old-one@example.test", nome: "Uno" },
        { id: "client2", email: "old-two@example.test", nome: "Due" },
      ],
    }));

    expect(status).toBe(200);
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
    expect(h.sendGmailEmail.mock.calls[0][0]).toEqual(["uno@example.test", "due@example.test"]);
    expect(body.recipientEmails).toEqual(["uno@example.test", "due@example.test"]);
  });

  it("does not send or use stale addresses if recoverable clients have no valid email", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2"] };
    h.docs.clienti.client1 = { email: "nomail@placeholder.invalid" };
    h.docs.clienti.client2 = { email: "not-an-email" };

    const { status, body } = await sendSignedNotification(signedQuote({
      sentTo: "previously-used@example.test",
      clientiInfo: [
        { id: "client1", email: "nomail@placeholder.invalid" },
        { id: "client2", email: "old-valid-but-stale@example.test" },
      ],
    }));

    expect(status).toBe(400);
    expect(body.error).toBe("Email destinatario mancante");
    expect(h.sendGmailEmail).not.toHaveBeenCalled();
  });

  it("uses validated historical addresses only when no client record is recoverable", async () => {
    const { status, body } = await sendSignedNotification(signedQuote({
      clienteId: undefined,
      jobId: undefined,
      clientiInfo: [
        { id: "", email: "legacy@example.test" },
        { id: "", email: "nomail@placeholder.invalid" },
      ],
      sentTo: "second@example.test, legacy@example.test",
    }));

    expect(status).toBe(200);
    expect(h.sendGmailEmail).toHaveBeenCalledWith(
      ["legacy@example.test", "second@example.test"],
      expect.any(String),
      expect.any(String),
    );
    expect(body.recipientEmails).toEqual(["legacy@example.test", "second@example.test"]);
  });
});

describe("POST /api/quotes/payment-reminder — recipient resolution", () => {
  it("does not prepare or send a reminder for an installment already marked as paid", async () => {
    const { status, body } = await sendPaymentReminder(quote(), {
      payments: [{
        stato: "pagato",
        dataScadenza: { toDate: () => new Date("2027-01-15T12:00:00Z") },
        importo: 100,
        importoPagato: 100,
        descrizione: "Acconto",
      }],
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      skipped: true,
      reason: "payment_already_paid",
    });
    expect(h.sendGmailEmail).not.toHaveBeenCalled();
  });

  it("keeps sending reminders for installments that are still unpaid", async () => {
    h.docs.clienti.client1 = { email: "unpaid@example.test" };

    const { status, body } = await sendPaymentReminder(quote(), {
      payments: [{
        stato: "atteso",
        dataScadenza: { toDate: () => new Date("2027-01-15T12:00:00Z") },
        importo: 100,
        descrizione: "Acconto",
      }],
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
    expect(h.sendGmailEmail.mock.calls[0][0]).toEqual(["unpaid@example.test"]);
  });

  it("does not resend a scheduler reminder that already completed", async () => {
    vi.stubEnv("PAYMENT_REMINDER_SCHEDULER_TOKEN", "scheduled-job-secret");
    h.docs.clienti.client1 = { email: "scheduler@example.test" };
    const schedulerOptions = {
      headers: {
        Authorization: "",
        "x-payment-reminder-scheduler-token": "scheduled-job-secret",
      },
    };

    const first = await sendPaymentReminder(quote(), {}, schedulerOptions);
    const retry = await sendPaymentReminder(quote(), {}, schedulerOptions);

    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({
      success: true,
      skipped: true,
      reason: "reminder_already_sent",
    });
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
    expect(h.docs.paymentSchedules.schedule1.payments[0].reminderSentAt).toBeTruthy();
  });

  it("allows the next scheduled reminder after the weekly cooldown", async () => {
    vi.stubEnv("PAYMENT_REMINDER_SCHEDULER_TOKEN", "scheduled-job-secret");
    h.docs.clienti.client1 = { email: "scheduler@example.test" };
    h.docs.paymentSchedules.schedule1 = {
      quoteId: "quote1",
      payments: [{
        id: "payment1",
        stato: "atteso",
        dataScadenza: { toDate: () => new Date("2027-01-15T12:00:00Z") },
        importo: 100,
        descrizione: "Acconto",
        reminderSentAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      }],
    };

    const { status, body } = await sendPaymentReminder(quote(), {}, {
      headers: {
        Authorization: "",
        "x-payment-reminder-scheduler-token": "scheduled-job-secret",
      },
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
  });

  it("releases the scheduler marker after a failed send so a retry can deliver", async () => {
    vi.stubEnv("PAYMENT_REMINDER_SCHEDULER_TOKEN", "scheduled-job-secret");
    h.docs.clienti.client1 = { email: "scheduler@example.test" };
    h.sendGmailEmail.mockRejectedValueOnce(new Error("Temporary provider failure"));
    const schedulerOptions = {
      headers: {
        Authorization: "",
        "x-payment-reminder-scheduler-token": "scheduled-job-secret",
      },
    };

    const failed = await sendPaymentReminder(quote(), {}, schedulerOptions);
    expect(failed.status).toBe(500);
    expect(h.docs.paymentSchedules.schedule1.payments[0]).not.toHaveProperty("reminderSentAt");

    const retry = await sendPaymentReminder(quote(), {}, schedulerOptions);

    expect(retry.status).toBe(200);
    expect(retry.body.success).toBe(true);
    expect(h.sendGmailEmail).toHaveBeenCalledTimes(2);
    expect(h.docs.paymentSchedules.schedule1.payments[0].reminderSentAt).toBeTruthy();
  });

  it("allows only one concurrent scheduler retry to claim and send", async () => {
    vi.stubEnv("PAYMENT_REMINDER_SCHEDULER_TOKEN", "scheduled-job-secret");
    h.docs.clienti.client1 = { email: "scheduler@example.test" };
    let releaseEmail!: () => void;
    const emailInFlight = new Promise<void>((resolve) => {
      releaseEmail = resolve;
    });
    h.sendGmailEmail.mockImplementation(async () => {
      await emailInFlight;
      return { success: true };
    });
    const schedulerOptions = {
      headers: {
        Authorization: "",
        "x-payment-reminder-scheduler-token": "scheduled-job-secret",
      },
    };

    const firstRequest = sendPaymentReminder(quote(), {}, schedulerOptions);
    const concurrentRetry = sendPaymentReminder(quote(), {}, schedulerOptions);
    await vi.waitFor(() => expect(h.sendGmailEmail).toHaveBeenCalledOnce());
    releaseEmail();
    const responses = await Promise.all([firstRequest, concurrentRetry]);

    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(responses.filter((response) => response.body.skipped)).toHaveLength(1);
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
  });

  it("rejects unauthenticated callers without sending email", async () => {
    const { status } = await sendPaymentReminder(quote(), {}, { headers: { Authorization: "" } });

    expect(status).toBe(401);
    expect(h.sendGmailEmail).not.toHaveBeenCalled();
  });

  it("rejects authenticated non-admin callers without sending email", async () => {
    h.authEmail = "customer@example.test";
    const { status } = await sendPaymentReminder(quote());

    expect(status).toBe(403);
    expect(h.sendGmailEmail).not.toHaveBeenCalled();
  });

  it("allows the trusted scheduler token without Firebase user authentication", async () => {
    vi.stubEnv("PAYMENT_REMINDER_SCHEDULER_TOKEN", "scheduled-job-secret");
    h.docs.clienti.client1 = { email: "scheduler@example.test" };
    const { status } = await sendPaymentReminder(quote(), {}, {
      headers: {
        Authorization: "",
        "x-payment-reminder-scheduler-token": "scheduled-job-secret",
      },
    });

    expect(status).toBe(200);
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
  });

  it("rejects an incorrect scheduler token without sending email", async () => {
    vi.stubEnv("PAYMENT_REMINDER_SCHEDULER_TOKEN", "scheduled-job-secret");
    const { status } = await sendPaymentReminder(quote(), {}, {
      headers: {
        Authorization: "",
        "x-payment-reminder-scheduler-token": "incorrect-secret",
      },
    });

    expect(status).toBe(401);
    expect(h.sendGmailEmail).not.toHaveBeenCalled();
  });

  it("sends to the client's current email instead of the old quote snapshot", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1"] };
    h.docs.clienti.client1 = { email: "Nuovo.Indirizzo@example.test" };

    const { status, body } = await sendPaymentReminder(quote({
      sentTo: "previous@example.test",
    }));

    expect(status).toBe(200);
    expect(h.sendGmailEmail).toHaveBeenCalledWith(
      ["nuovo.indirizzo@example.test"],
      expect.any(String),
      expect.any(String),
    );
    expect(body.recipientEmails).toEqual(["nuovo.indirizzo@example.test"]);
  });

  it("sends once to each current client on a multi-client job", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2", "client1"] };
    h.docs.clienti.client1 = { email: "uno@example.test" };
    h.docs.clienti.client2 = { email: "DUE@example.test" };

    const { status, body } = await sendPaymentReminder(quote({
      clientiInfo: [
        { id: "client1", email: "old-one@example.test" },
        { id: "client2", email: "old-two@example.test" },
      ],
    }));

    expect(status).toBe(200);
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
    expect(h.sendGmailEmail.mock.calls[0][0]).toEqual(["uno@example.test", "due@example.test"]);
    expect(body.recipientEmails).toEqual(["uno@example.test", "due@example.test"]);
  });

  it("rejects placeholder and invalid current addresses without using stale emails", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2"] };
    h.docs.clienti.client1 = { email: "nomail@placeholder.invalid" };
    h.docs.clienti.client2 = { email: "not-an-email" };

    const { status, body } = await sendPaymentReminder(quote({
      sentTo: "previous@example.test",
      clientiInfo: [
        { id: "client1", email: "nomail@placeholder.invalid" },
        { id: "client2", email: "old-valid-but-stale@example.test" },
      ],
    }));

    expect(status).toBe(400);
    expect(body.error).toBe("Email destinatario mancante");
    expect(h.sendGmailEmail).not.toHaveBeenCalled();
  });

  it("uses validated historical emails only when no customer record can be recovered", async () => {
    const { status, body } = await sendPaymentReminder(quote({
      clienteId: undefined,
      jobId: undefined,
      clientiInfo: [
        { id: "", email: "legacy@example.test" },
        { id: "", email: "nomail@placeholder.invalid" },
      ],
      sentTo: "second@example.test, legacy@example.test",
    }));

    expect(status).toBe(200);
    expect(h.sendGmailEmail).toHaveBeenCalledWith(
      ["legacy@example.test", "second@example.test"],
      expect.any(String),
      expect.any(String),
    );
    expect(body.recipientEmails).toEqual(["legacy@example.test", "second@example.test"]);
  });
});

describe("PATCH /api/quotes/:id/signature/manual — recipient resolution", () => {
  it("previews current valid addresses and flags missing or invalid customer contacts", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2", "client3"] };
    h.docs.clienti.client1 = { nome: "Uno", cognome: "Attuale", email: "NUOVO@example.test" };
    h.docs.clienti.client2 = { nome: "Due", cognome: "Attuale", email: "indirizzo-non-valido" };

    const { status, body } = await previewManualSignatureRecipients(quote({
      clientiInfo: [
        { id: "client1", nome: "Uno", cognome: "Storico", email: "old-one@example.test" },
        { id: "client2", nome: "Due", cognome: "Storico", email: "old-two@example.test" },
        { id: "client3", nome: "Tre", cognome: "Storico", email: "old-three@example.test" },
      ],
      sentTo: "previously-used@example.test",
    }));

    expect(status).toBe(200);
    expect(body.recipientEmails).toEqual(["nuovo@example.test"]);
    expect(body.clients).toEqual([
      {
        clientId: "client1",
        name: "Uno Attuale",
        email: "nuovo@example.test",
        valid: true,
        issue: null,
      },
      {
        clientId: "client2",
        name: "Due Attuale",
        email: "indirizzo-non-valido",
        valid: false,
        issue: "invalid_email",
      },
      {
        clientId: "client3",
        name: "Tre Storico",
        email: null,
        valid: false,
        issue: "missing_record",
      },
    ]);
    expect(JSON.stringify(body)).not.toContain("old-one@example.test");
    expect(JSON.stringify(body)).not.toContain("old-two@example.test");
    expect(JSON.stringify(body)).not.toContain("old-three@example.test");
    expect(JSON.stringify(body)).not.toContain("previously-used@example.test");
  });

  it("blocks signature if current recipients changed after review", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1"] };
    h.docs.clienti.client1 = { email: "prima@example.test" };
    const quoteData = quote();
    const preview = await previewManualSignatureRecipients(quoteData);
    expect(preview.body.recipientEmails).toEqual(["prima@example.test"]);

    h.docs.clienti.client1.email = "dopo@example.test";
    const { status, body } = await recordManualSignature(quoteData, preview.body.recipientEmails);

    expect(status).toBe(409);
    expect(body.recipientReview.recipientEmails).toEqual(["dopo@example.test"]);
    expect(h.docs.quotes.quote1.status).toBe("bozza");
    expect(h.docs.quotes.quote1.signature).toBeUndefined();
    expect(h.sendGmailEmail).not.toHaveBeenCalled();
  });

  it("confirms a manual signature using every current customer email", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2"] };
    h.docs.clienti.client1 = { email: "Nuovo.Uno@example.test" };
    h.docs.clienti.client2 = { email: "NUOVO.DUE@example.test" };

    const { status, body } = await recordManualSignature(quote({
      clientiInfo: [
        { id: "client1", email: "old-one@example.test" },
        { id: "client2", email: "old-two@example.test" },
      ],
      sentTo: "previously-used@example.test",
    }));

    expect(status).toBe(200);
    expect(body.emailSent).toBe(true);
    expect(body.emailStatus).toBe("sent");
    expect(body.recipientEmails).toEqual([
      "nuovo.uno@example.test",
      "nuovo.due@example.test",
    ]);
    expect(h.sendGmailEmail.mock.calls[0][0]).toEqual([
      "nuovo.uno@example.test",
      "nuovo.due@example.test",
    ]);
    expect(h.sendGmailEmail).toHaveBeenCalledTimes(2);
    expect(h.sendGmailEmail.mock.calls[0][1]).toContain("Contratto Firmato");
    expect(h.sendGmailEmail.mock.calls[1][0]).toBe("studio@example.test");
  });

  it("sends once to each unique customer email when client references repeat", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2", "client1"] };
    h.docs.clienti.client1 = { email: "shared@example.test" };
    h.docs.clienti.client2 = { email: "SHARED@example.test" };

    const { status, body } = await recordManualSignature(quote({
      clientiInfo: [
        { id: "client1", email: "old-one@example.test" },
        { id: "client2", email: "old-two@example.test" },
      ],
    }));

    expect(status).toBe(200);
    expect(body.emailSent).toBe(true);
    expect(body.emailStatus).toBe("sent");
    expect(h.sendGmailEmail).toHaveBeenCalledTimes(2);
    expect(h.sendGmailEmail.mock.calls[0][0]).toEqual(["shared@example.test"]);
    expect(h.sendGmailEmail.mock.calls[1][0]).toBe("studio@example.test");
  });

  it("does not deliver to placeholders, invalid addresses, or stale snapshots", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1", "client2"] };
    h.docs.clienti.client1 = { email: "nomail@placeholder.invalid" };
    h.docs.clienti.client2 = { email: "not-an-email" };

    const { status, body } = await recordManualSignature(quote({
      clientiInfo: [
        { id: "client1", email: "old-one@example.test" },
        { id: "client2", email: "old-two@example.test" },
      ],
      sentTo: "previously-used@example.test",
    }));

    expect(status).toBe(200);
    expect(body.emailSent).toBe(false);
    expect(body.emailStatus).toBe("no_recipient");
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
    expect(h.sendGmailEmail.mock.calls[0][0]).toBe("studio@example.test");
  });

  it("does not fall back to historical addresses when customer records are missing", async () => {
    h.docs.jobs.job1 = { clientiIds: ["missing-client"] };

    const { status, body } = await recordManualSignature(quote({
      clienteId: undefined,
      clientiInfo: [{ id: "missing-client", email: "stale@example.test" }],
      sentTo: "previously-used@example.test",
    }));

    expect(status).toBe(200);
    expect(body.emailSent).toBe(false);
    expect(body.emailStatus).toBe("no_recipient");
    expect(h.sendGmailEmail).toHaveBeenCalledOnce();
    expect(h.sendGmailEmail.mock.calls[0][0]).toBe("studio@example.test");
  });

  it("keeps the signature saved and reports when the confirmation provider fails", async () => {
    h.docs.jobs.job1 = { clientiIds: ["client1"] };
    h.docs.clienti.client1 = { email: "cliente@example.test" };
    h.sendGmailEmail.mockRejectedValueOnce(new Error("Provider unavailable"));

    const { status, body } = await recordManualSignature(quote());

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.emailSent).toBe(false);
    expect(body.emailStatus).toBe("failed");
    expect(body.emailMessage).toContain("Firma registrata");
    expect(h.docs.quotes.quote1.status).toBe("firmato");
    expect(h.docs.quotes.quote1.signature.clientName).toBe("Mario Rossi");
  });
});
