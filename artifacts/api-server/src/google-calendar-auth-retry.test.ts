import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  authorize: vi.fn(),
  notify: vi.fn(),
}));

vi.mock('./firebase-admin.js', () => ({ db: {} }));
vi.mock('./system-alerts.js', () => ({
  notifyCalendarUnavailable: h.notify,
}));
vi.mock('googleapis/build/src/apis/calendar/index.js', () => ({
  auth: {
    JWT: class {
      email: string;
      constructor(opts: { email: string }) {
        this.email = opts.email;
      }
      authorize() {
        return h.authorize(this.email);
      }
    },
  },
  calendar: ({ auth }: { auth: { email: string } }) => ({ __authEmail: auth.email }),
}));

const DEDICATED_EMAIL = 'dedicated@proj.iam.gserviceaccount.com';
const FIREBASE_EMAIL = 'firebase@proj.iam.gserviceaccount.com';

async function load() {
  process.env.GOOGLE_CALENDAR_SERVICE_ACCOUNT_EMAIL = DEDICATED_EMAIL;
  process.env.GOOGLE_CALENDAR_PRIVATE_KEY =
    '-----BEGIN PRIVATE KEY-----\ndedicated\n-----END PRIVATE KEY-----';
  process.env.FIREBASE_ADMIN_CREDENTIALS = JSON.stringify({
    client_email: FIREBASE_EMAIL,
    private_key: '-----BEGIN PRIVATE KEY-----\nfirebase\n-----END PRIVATE KEY-----',
  });
  vi.resetModules();
  return import('./google-calendar.js');
}

async function settle<T>(p: Promise<T>) {
  const guarded = p.then(
    (v) => ({ ok: true as const, v }),
    (e) => ({ ok: false as const, e }),
  );
  await vi.runAllTimersAsync();
  return guarded;
}

beforeEach(() => {
  vi.useFakeTimers();
  h.authorize.mockReset();
  h.notify.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('isTransientCalendarError', () => {
  it('riconosce disconnessioni socket/TLS transitorie (anche in cause)', async () => {
    const { isTransientCalendarError } = await load();
    expect(
      isTransientCalendarError(
        new Error('request to https://oauth2.googleapis.com/token failed, reason: socket hang up'),
      ),
    ).toBe(true);
    expect(
      isTransientCalendarError(
        new Error(
          'request to https://oauth2.googleapis.com/token failed, reason: Client network socket disconnected before secure TLS connection was established',
        ),
      ),
    ).toBe(true);
    expect(
      isTransientCalendarError(
        Object.assign(new Error('fetch failed'), {
          cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
        }),
      ),
    ).toBe(true);
    expect(isTransientCalendarError(new Error('The operation was aborted.'))).toBe(true);
  });

  it('non ritenta errori permanenti di autenticazione o permessi', async () => {
    const { isTransientCalendarError } = await load();
    expect(isTransientCalendarError(new Error('invalid_grant: Invalid JWT Signature.'))).toBe(false);
    expect(isTransientCalendarError(Object.assign(new Error('Unauthorized'), { code: 401 }))).toBe(false);
    expect(
      isTransientCalendarError(
        Object.assign(new Error('Forbidden'), { code: 403, errors: [{ reason: 'forbidden' }] }),
      ),
    ).toBe(false);
  });
});

describe('getServiceAccountAuth retry su errori di rete transitori', () => {
  it('recupera da un socket hang up temporaneo su dedicated senza inviare alert', async () => {
    const { getGoogleCalendarClient } = await load();
    h.authorize
      .mockRejectedValueOnce(
        new Error('request to https://oauth2.googleapis.com/token failed, reason: socket hang up'),
      )
      .mockResolvedValueOnce({});

    const r = await settle(getGoogleCalendarClient());

    expect(r.ok).toBe(true);
    expect((r as any).v.__authEmail).toBe(DEDICATED_EMAIL);
    expect(h.authorize).toHaveBeenCalledTimes(2);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('su errore permanente su dedicated passa subito al fallback firebase senza ritentare', async () => {
    const { getGoogleCalendarClient } = await load();
    h.authorize.mockImplementation(async (email: string) => {
      if (email === DEDICATED_EMAIL) {
        throw new Error('invalid_grant: Invalid JWT Signature.');
      }
      return {};
    });

    const r = await settle(getGoogleCalendarClient());

    expect(r.ok).toBe(true);
    expect((r as any).v.__authEmail).toBe(FIREBASE_EMAIL);
    expect(h.authorize.mock.calls.map(([email]) => email)).toEqual([
      DEDICATED_EMAIL,
      FIREBASE_EMAIL,
    ]);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('se tutte le credenziali falliscono in modo persistente lancia e invia l\'alert admin', async () => {
    const { getGoogleCalendarClient } = await load();
    h.authorize.mockRejectedValue(
      new Error('request to https://oauth2.googleapis.com/token failed, reason: socket hang up'),
    );

    const r = await settle(getGoogleCalendarClient());

    expect(r.ok).toBe(false);
    // 3 tentativi su dedicated + 3 tentativi su firebase-admin
    expect(h.authorize).toHaveBeenCalledTimes(6);
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify.mock.calls[0][0]).toContain('socket hang up');
  });
});
