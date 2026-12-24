import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Platform } from 'react-native';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';

import { setUnauthorizedHandler } from '@/lib/api/auth-bridge';
import { apiFetch } from '@/lib/api/http';
import { acceptTerms, fetchTermsStatus, TERMS_REQUEST_LIMIT_MS } from '@/lib/api/terms';
import { ApiError, setAuthTokenGetter, setBaseUrl } from '@/vendor/api-client-react/custom-fetch';

const URL_ = 'https://api.test/api/v2/terms/acceptance';
const ANSWER = { current_version: '2026-10-06', accepted: false, accepted_at: null };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const never = () => new Promise<never>(() => {});
const headersOf = (call: number) => new Headers(fetchMock.mock.calls[call]![1].headers);

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  setBaseUrl('https://api.test');
  setAuthTokenGetter(() => 'jwt');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  setBaseUrl(null);
  setAuthTokenGetter(null);
  setUnauthorizedHandler(null);
});

describe('the two terms requests', () => {
  it('reads the status, naming no client', async () => {
    fetchMock.mockResolvedValue(json(ANSWER));
    await expect(fetchTermsStatus(new AbortController().signal)).resolves.toEqual(ANSWER);
    expect(fetchMock.mock.calls[0]![0]).toBe(URL_);
    expect(fetchMock.mock.calls[0]![1].method).toBe('GET');
    expect(headersOf(0).get('authorization')).toBe('Bearer jwt');
    expect(headersOf(0).has('x-ansari-client')).toBe(false);
  });

  describe('per platform', () => {
    const os = Platform.OS;
    afterEach(() => {
      Platform.OS = os;
    });

    it.each([
      ['web', 'askansari-web'],
      ['ios', 'askansari-ios'],
      ['android', 'askansari-android'],
    ] as const)('on %s the acceptance names %s and the version displayed', async (platform, id) => {
      Platform.OS = platform as typeof Platform.OS;
      const accepted = { ...ANSWER, accepted: true, accepted_at: '2026-12-24T00:00:00.000Z' };
      fetchMock.mockResolvedValue(json(accepted));
      await expect(acceptTerms('2026-10-06', new AbortController().signal)).resolves.toEqual(accepted);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(URL_);
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({ version: '2026-10-06' });
      expect(headersOf(0).get('x-ansari-client')).toBe(id);
      expect(headersOf(0).get('content-type')).toBe('application/json');
    });
  });

  it.each([
    ['another shape', { accepted: 'yes' }],
    ['no version', { accepted: false, accepted_at: null }],
    ['nothing', null],
  ])('a body of the wrong shape (%s) is an error, not an answer', async (_label, body) => {
    fetchMock.mockImplementation(async () => json(body));
    await expect(fetchTermsStatus(new AbortController().signal)).rejects.toBeInstanceOf(ZodError);
    await expect(acceptTerms('v', new AbortController().signal)).rejects.toBeInstanceOf(ZodError);
  });

  it.each([
    ['the status', (signal: AbortSignal) => fetchTermsStatus(signal)],
    ['the acceptance', (signal: AbortSignal) => acceptTerms('v', signal)],
  ])('%s gives up at ten seconds, even when fetch ignores the abort', async (_label, request) => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(never);
    const outcome = vi.fn();
    request(new AbortController().signal).catch(outcome);
    await vi.advanceTimersByTimeAsync(TERMS_REQUEST_LIMIT_MS - 1);
    expect(outcome).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1].signal!.aborted).toBe(true);
  });

  it('a refresh that hangs still ends at the limit, and sends nothing when it answers later', async () => {
    vi.useFakeTimers();
    let answerRefresh!: (token: string) => void;
    setUnauthorizedHandler(() => new Promise((resolve) => (answerRefresh = resolve)));
    fetchMock.mockImplementation(async () => json({ detail: 'expired' }, 401));
    const outcome = vi.fn();
    acceptTerms('v', new AbortController().signal).catch(outcome);
    await vi.advanceTimersByTimeAsync(TERMS_REQUEST_LIMIT_MS);
    expect(outcome).toHaveBeenCalledTimes(1);
    answerRefresh('fresh');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a caller that aborts is answered at once, and its timer is cleared', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(never);
    const caller = new AbortController();
    const outcome = vi.fn();
    fetchTermsStatus(caller.signal).catch(outcome);
    await vi.advanceTimersByTimeAsync(5);
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a caller already aborted sends nothing', async () => {
    const caller = new AbortController();
    caller.abort();
    await expect(acceptTerms('v', caller.signal)).rejects.toThrow('abandoned');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('apiFetch and a caller that has aborted', () => {
  const unauthorized = async () => json({ detail: 'expired' }, 401);

  it.each([
    ['no signal', undefined],
    ['a signal not aborted', new AbortController().signal],
  ])('with %s it refreshes and retries once, as before', async (_label, signal) => {
    const refresh = vi.fn(async () => 'fresh');
    setUnauthorizedHandler(refresh);
    fetchMock.mockImplementationOnce(unauthorized).mockResolvedValueOnce(json({ ok: true }));
    await expect(apiFetch('/x', { signal })).resolves.toEqual({ ok: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborted before the 401 is handled: no refresh, no retry', async () => {
    const caller = new AbortController();
    const refresh = vi.fn(async () => 'fresh');
    setUnauthorizedHandler(refresh);
    fetchMock.mockImplementation(async () => {
      caller.abort();
      return unauthorized();
    });
    await expect(apiFetch('/x', { signal: caller.signal })).rejects.toBeInstanceOf(ApiError);
    expect(refresh).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborted during the refresh: no retry', async () => {
    const caller = new AbortController();
    setUnauthorizedHandler(async () => {
      caller.abort();
      return 'the next account';
    });
    fetchMock.mockImplementation(unauthorized);
    await expect(apiFetch('/x', { signal: caller.signal })).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

// The header on any other apps/api request would change the attribution
// stored with threads and messages, so only these places may name it.
describe('X-Ansari-Client is named only for apps/auth and the acceptance', () => {
  const root = path.resolve(__dirname, '..', '..');
  const DIRS = ['app', 'components', 'constants', 'hooks', 'lib', 'vendor'];
  const allowed = (file: string) => file.startsWith('lib/auth/') || file === 'lib/api/terms.ts';

  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
    });
  }

  /** Whether a string or a property key in the file is the header's name (comments never match). */
  function namesHeader(text: string): boolean {
    let found = false;
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteralLike(node) && node.text.toLowerCase() === 'x-ansari-client') found = true;
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile('scan.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
    return found;
  }

  const files = DIRS.flatMap((dir) => walk(path.join(root, dir))).map((full) => path.relative(root, full));
  const naming = files.filter((file) => namesHeader(readFileSync(path.join(root, file), 'utf8')));

  it('finds it in both allowed places, and nowhere else', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(naming).toContain('lib/api/terms.ts');
    expect(naming).toContain('lib/auth/api.ts');
    expect(naming.filter((file) => !allowed(file))).toEqual([]);
  });

  it('the scan flags a planted line and ignores near-misses', () => {
    expect(namesHeader("customFetch(url, { headers: { 'x-ansari-client': id } });")).toBe(true);
    expect(namesHeader("headers.set('X-Ansari-Client', id);")).toBe(true);
    expect(namesHeader("// 'X-Ansari-Client'\nconst other = 'X-Ansari-Clients';")).toBe(false);
    expect(allowed('lib/api/hooks.ts')).toBe(false);
  });
});
