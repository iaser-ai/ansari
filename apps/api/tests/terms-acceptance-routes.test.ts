import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The two terms-acceptance routes (#484) through their real handlers: JWTs from
// the real apps/auth, and an app database built from the real migrations. Races
// are in terms-acceptances.postgres.integration.test.ts.

const h = vi.hoisted(() => ({ db: null as unknown, version: '' }));

vi.mock('@/lib/db/index', () => ({
  get db() {
    return h.db;
  },
  closeDb: async () => {},
}));
vi.mock('@sentry/nextjs', async (importOriginal) =>
  (await import('./failure-answers/sentry-spy')).sentryWithSpy(importOriginal)
);
// The real version unless a test changes it, as a release that changes the terms would.
vi.mock('@/lib/terms/version', async (importOriginal) => {
  const { CURRENT_TERMS } = await importOriginal<typeof import('@/lib/terms/version')>();
  return {
    CURRENT_TERMS: {
      ...CURRENT_TERMS,
      get version() {
        return h.version || CURRENT_TERMS.version;
      },
    },
  };
});

import type { PGlite } from '@electric-sql/pglite';
import { signUpTokens } from '../../auth/tests/helpers/service';
import { GET, POST } from '../src/app/api/v2/terms/acceptance/route';
import { appDrizzle, migrateAppDb, setApiEnv, startAuth, type AuthService } from './auth/helpers';
import { jsonRequest } from './failure-answers/harness';
import { captureException, reportedPlaces } from './failure-answers/sentry-spy';

const PATH = '/api/v2/terms/acceptance';
const CURRENT = '2026-10-06';
const NEXT = '2027-01-01';
const NOT_ACCEPTED = { current_version: CURRENT, accepted: false, accepted_at: null };

let service: AuthService;
let app: PGlite;

beforeAll(async () => {
  service = await startAuth();
  app = await migrateAppDb();
  h.db = appDrizzle(app);
});

afterAll(async () => {
  await app.close();
  await service.close();
});

beforeEach(() => {
  h.version = '';
  captureException.mockClear();
});

const account = (on: AuthService = service) => signUpTokens(on, `${randomUUID()}@terms.test`);
const bearer = (jwt?: string): Record<string, string> => (jwt ? { Authorization: `Bearer ${jwt}` } : {});

async function read(response: Response) {
  return { status: response.status, body: await response.json() };
}

const status = async (jwt?: string) => read(await GET(jsonRequest(PATH, 'GET', undefined, bearer(jwt))));

const accept = async (
  jwt: string | undefined,
  body: unknown = { version: CURRENT },
  headers: Record<string, string> = {},
  query = ''
) => read(await POST(jsonRequest(PATH + query, 'POST', body, { ...bearer(jwt), ...headers })));

async function rows(userId: string) {
  const result = await app.query<{ terms_version: string; accepted_at: Date; client: string | null }>(
    'SELECT terms_version, accepted_at, client FROM terms_acceptances WHERE user_id = $1 ORDER BY terms_version',
    [userId]
  );
  return result.rows;
}

const rowCount = async () =>
  (await app.query<{ n: number }>('SELECT count(*)::int AS n FROM terms_acceptances')).rows[0].n;

describe('recording agreement', () => {
  it('not accepted, then accepted, with one row holding the server’s version and time', async () => {
    const { id, jwt } = await account();
    expect(await status(jwt)).toEqual({ status: 200, body: NOT_ACCEPTED });

    const { rows: before } = await app.query<{ now: Date }>('SELECT now()');
    // Extra fields a client sends are not stored.
    const accepted = await accept(jwt, { version: CURRENT, accepted_at: '2001-01-01T00:00:00.000Z', client: 'other' });
    const { rows: after } = await app.query<{ now: Date }>('SELECT now()');

    const stored = await rows(id);
    expect(stored).toEqual([{ terms_version: CURRENT, accepted_at: expect.any(Date), client: null }]);
    const at = stored[0].accepted_at;
    expect(at.getTime()).toBeGreaterThanOrEqual(before[0].now.getTime());
    expect(at.getTime()).toBeLessThanOrEqual(after[0].now.getTime());
    const answer = { status: 200, body: { current_version: CURRENT, accepted: true, accepted_at: at.toISOString() } };
    expect(accepted).toEqual(answer);
    expect(await status(jwt)).toEqual(answer);
  });

  it.each([
    ['askansari-web', { 'X-Ansari-Client': 'askansari-web' }, '', 'askansari-web'],
    ['askansari-ios', { 'X-Ansari-Client': 'askansari-ios' }, '', 'askansari-ios'],
    ['askansari-android', { 'X-Ansari-Client': 'askansari-android' }, '', 'askansari-android'],
    ['no header, but ?src=', {}, '?src=partner', 'partner'],
    ['neither', {}, '', null],
    ['a malformed header', { 'X-Ansari-Client': 'not a client!' }, '', 'invalid'],
  ])('stores the client: %s', async (_name, headers, query, client) => {
    const { id, jwt } = await account();
    expect((await accept(jwt, { version: CURRENT }, headers as Record<string, string>, query)).status).toBe(200);
    expect((await rows(id)).map((row) => row.client)).toEqual([client]);
  });

  it('repeating it changes nothing and answers with the first time', async () => {
    const { id, jwt } = await account();
    const first = await accept(jwt, { version: CURRENT }, { 'X-Ansari-Client': 'askansari-web' });
    const stored = await rows(id);
    expect(await accept(jwt, { version: CURRENT }, { 'X-Ansari-Client': 'askansari-ios' })).toEqual(first);
    expect(await rows(id)).toEqual(stored);
    expect(stored).toHaveLength(1);
  });

  it('a new version asks again and adds a row; the earlier version’s row counts if it returns', async () => {
    const { id, jwt } = await account();
    const first = await accept(jwt);
    const [firstRow] = await rows(id);

    h.version = NEXT;
    expect(await status(jwt)).toEqual({ status: 200, body: { ...NOT_ACCEPTED, current_version: NEXT } });
    expect((await accept(jwt, { version: CURRENT })).status).toBe(409);
    expect((await accept(jwt, { version: NEXT })).body).toMatchObject({ current_version: NEXT, accepted: true });
    const both = await rows(id);
    expect(both.map((row) => row.terms_version)).toEqual([CURRENT, NEXT]);
    expect(both[0]).toEqual(firstRow);

    h.version = '';
    expect(await status(jwt)).toEqual(first);
  });

  it('one person’s agreement is not another’s', async () => {
    const [one, two] = [await account(), await account()];
    await accept(one.jwt);
    expect(await status(two.jwt)).toEqual({ status: 200, body: NOT_ACCEPTED });
    expect(await rows(two.id)).toEqual([]);
    const stored = await rows(one.id);
    await accept(two.jwt);
    expect(await rows(one.id)).toEqual(stored);
    expect(await rows(two.id)).toHaveLength(1);
  });
});

describe('refusals write nothing', () => {
  it.each([
    ['another version', { version: NEXT }, 409, 'The terms have changed'],
    ['an empty version', { version: '' }, 409, 'The terms have changed'],
    ['no body', undefined, 422, 'Invalid terms version'],
    ['a body that is not JSON', '{not json', 422, 'Invalid terms version'],
    ['JSON that is not an object', 'null', 422, 'Invalid terms version'],
    ['no version', {}, 422, 'Invalid terms version'],
    ['a version that is not a string', { version: 20261006 }, 422, 'Invalid terms version'],
  ])('%s', async (_name, body, code, detail) => {
    const { id, jwt } = await account();
    // Not through `accept`, whose default body would stand in for `undefined`.
    const answer = await read(await POST(jsonRequest(PATH, 'POST', body, bearer(jwt))));
    expect(answer).toEqual({ status: code, body: { detail } });
    expect(await rows(id)).toEqual([]);
    expect(reportedPlaces()).toEqual([]);
  });

  it.each([
    ['no token', undefined, 'Not authenticated'],
    ['a token that does not verify', 'garbage', 'Invalid or expired token'],
  ])('%s: 401 on both routes, whatever the body holds', async (_name, jwt, detail) => {
    const before = await rowCount();
    const refused = { status: 401, body: { detail } };
    expect(await status(jwt)).toEqual(refused);
    expect(await accept(jwt)).toEqual(refused);
    expect(await accept(jwt, '{not json')).toEqual(refused);
    expect(await rowCount()).toBe(before);
  });

  it('a deleted account: its rows are gone, and its token is a 401 on both routes', async () => {
    const { id, jwt } = await account();
    await accept(jwt);
    await app.query('DELETE FROM users WHERE id = $1', [id]);
    await app.query('INSERT INTO deleted_users (id, auth_deleted_at) VALUES ($1, now())', [id]);

    const refused = { status: 401, body: { detail: 'Token not found or expired' } };
    expect(await status(jwt)).toEqual(refused);
    expect(await accept(jwt)).toEqual(refused);
    expect(await rows(id)).toEqual([]);
  });

  it('apps/auth down at first use: 503 on both routes', async () => {
    const outage = await startAuth();
    try {
      const warm = await account(outage);
      const { id, jwt } = await account(outage);
      await status(warm.jwt); // caches the public keys, so only the profile fetch can fail
      await outage.close();
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const unavailable = { status: 503, body: { detail: 'Authentication service unavailable' } };
      expect(await status(jwt)).toEqual(unavailable);
      expect(await accept(jwt)).toEqual(unavailable);
      expect(await rows(id)).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      setApiEnv(service.publicUrl);
    }
  });
});

describe('a database failure', () => {
  it('is a reported 500 on both routes, with no database text in it', async () => {
    const { id, jwt } = await account();
    await status(jwt);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // What code deployed before its migration meets.
    await app.exec('ALTER TABLE terms_acceptances RENAME TO terms_acceptances_away');
    try {
      expect(await status(jwt)).toEqual({ status: 500, body: { detail: 'Failed to get terms acceptance' } });
      expect(await accept(jwt)).toEqual({ status: 500, body: { detail: 'Failed to record terms acceptance' } });
      expect(reportedPlaces()).toEqual([`GET ${PATH}`, `POST ${PATH}`]);
    } finally {
      await app.exec('ALTER TABLE terms_acceptances_away RENAME TO terms_acceptances');
      log.mockRestore();
    }
    expect(await rows(id)).toEqual([]);
    expect((await accept(jwt)).status).toBe(200);
  });
});
