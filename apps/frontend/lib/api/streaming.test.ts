import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock the transport so we can count requests. auth-bridge is mocked so the
// token getter and refresh don't need a live AuthProvider.
vi.mock('expo/fetch', () => ({ fetch: vi.fn() }));
vi.mock('@/lib/api/auth-bridge', () => {
  const handleUnauthorized = vi.fn(async (): Promise<string | null> => null);
  return {
    handleUnauthorized,
    // What a refresh answered is what is held from then on, unless a case says otherwise.
    accessTokenNow: vi.fn(() => {
      const refreshed = handleUnauthorized.mock.settledResults.at(-1);
      return refreshed ? refreshed.value : 'tok';
    }),
  };
});

import { fetch as expoFetch } from 'expo/fetch';
import { streamChat } from '@/lib/api/streaming';
import { holderOf } from '@/lib/auth/jwt-sub';

const SSE =
  'data: {"type":"text","content":"Hello"}\n\ndata: {"type":"done"}\n\n';

/** A response that exposes a streaming ReadableStream body (native/web happy path). */
function streamingResponse(text: string) {
  const encoder = new TextEncoder();
  let sent = false;
  return {
    status: 200,
    ok: true,
    body: {
      getReader: () => ({
        read: async () =>
          sent
            ? { done: true, value: undefined }
            : ((sent = true), { done: false, value: encoder.encode(text) }),
        releaseLock: () => {},
      }),
    },
    text: async () => {
      throw new Error('text() must not be called when a body reader exists');
    },
  };
}

/** A streaming response that yields the given chunks in order, one per read(). */
function chunkedResponse(chunks: string[]) {
  const encoder = new TextEncoder();
  let i = 0;
  return {
    status: 200,
    ok: true,
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length
            ? { done: false, value: encoder.encode(chunks[i++]) }
            : { done: true, value: undefined },
        releaseLock: () => {},
      }),
    },
    text: async () => {
      throw new Error('text() must not be called when a body reader exists');
    },
  };
}

/** A response with NO streaming body — the runtime the old XHR fallback served. */
function bufferedResponse(text: string) {
  return { status: 200, ok: true, body: undefined, text: async () => text };
}

const textFrame = (s: string) =>
  `data: ${JSON.stringify({ type: 'text', content: s })}\n\n`;
/** A token of an account; `turn` tells one refresh's from the next. */
const jwtOf = (account: string, turn = 0) => `h.${btoa(JSON.stringify({ sub: account, turn }))}.s`;
const DONE = 'data: {"type":"done"}\n\n';

const mockFetch = expoFetch as unknown as ReturnType<typeof vi.fn>;

// Count requests across BOTH transports. The original bug's second POST went via
// XHR (not expo/fetch), so counting expo/fetch alone would miss it — the guard
// must see any request through either path.
let xhrConstructed = 0;
beforeEach(() => {
  mockFetch.mockReset();
  xhrConstructed = 0;
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = class {
    constructor() {
      xhrConstructed++;
    }
    open() {}
    setRequestHeader() {}
    send() {}
  };
});

describe('streamChat — exactly one request per send (no double-POST)', () => {
  it('issues ONE request and parses the answer when a streaming body IS available', async () => {
    mockFetch.mockResolvedValueOnce(streamingResponse(SSE));
    const answer = await streamChat({
      baseUrl: 'https://x',
      threadId: 't',
      message: 'hi',
    });
    expect(answer).toBe('Hello');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(xhrConstructed).toBe(0);
  });

  it('issues ONE request and consumes the in-hand response when NO streaming body exists', async () => {
    mockFetch.mockResolvedValueOnce(bufferedResponse(SSE));
    const answer = await streamChat({
      baseUrl: 'https://x',
      threadId: 't',
      message: 'hi',
    });
    expect(answer).toBe('Hello');
    // The regression guard: a missing body must consume the response already in
    // hand, NOT re-send the POST (which would duplicate the message + re-invoke
    // the model) — via expo/fetch OR the old XHR fallback.
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(xhrConstructed).toBe(0);
  });
});

describe('streamChat — incremental progress + empty-answer guard', () => {
  it('delivers text deltas via onEvent progressively as chunks arrive, then the full answer', async () => {
    // A text frame split across two reads, a heartbeat between frames, and the
    // terminating done in its own chunk — the reader must reassemble across the
    // split and emit each text delta in order.
    const first = textFrame('Hello, ');
    const mid = Math.floor(first.length / 2);
    mockFetch.mockResolvedValueOnce(
      chunkedResponse([
        first.slice(0, mid),
        first.slice(mid),
        ': ping\n\n',
        textFrame('world.'),
        DONE,
      ]),
    );

    const deltas: string[] = [];
    const answer = await streamChat({
      baseUrl: 'https://x',
      threadId: 't',
      message: 'hi',
      onEvent: (e) => {
        if (e.type === 'text') deltas.push(e.content);
      },
    });

    expect(deltas).toEqual(['Hello, ', 'world.']);
    expect(answer).toBe('Hello, world.');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects a stream that reaches done with zero text frames (empty answer)', async () => {
    mockFetch.mockResolvedValueOnce(chunkedResponse([DONE]));
    await expect(
      streamChat({ baseUrl: 'https://x', threadId: 't', message: 'hi' }),
    ).rejects.toThrow(/empty answer/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('streamChat — bearer transport, no cookies', () => {
  it('sends credentials: omit and the bearer, on the first request and the retry', async () => {
    const auth = await import('@/lib/api/auth-bridge');
    vi.mocked(auth.accessTokenNow).mockReturnValueOnce(jwtOf('amina'));
    vi.mocked(auth.handleUnauthorized).mockResolvedValueOnce(jwtOf('amina', 1));
    mockFetch
      .mockResolvedValueOnce({ status: 401, ok: false })
      .mockResolvedValueOnce(streamingResponse(SSE));
    await streamChat({ baseUrl: 'https://x', threadId: 't', message: 'hi' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    for (const [, init] of mockFetch.mock.calls) {
      expect(init.credentials).toBe('omit');
    }
    expect(mockFetch.mock.calls[0]![1].headers.authorization).toBe(`Bearer ${jwtOf('amina')}`);
    expect(mockFetch.mock.calls[1]![1].headers.authorization).toBe(`Bearer ${jwtOf('amina', 1)}`);
  });
});

describe('streamChat: a 401 once the account may have changed', () => {
  const send = async (sent: string, refreshed: string | null) => {
    const auth = await import('@/lib/api/auth-bridge');
    vi.mocked(auth.accessTokenNow).mockReturnValueOnce(sent);
    vi.mocked(auth.handleUnauthorized).mockReset().mockResolvedValueOnce(refreshed);
    mockFetch.mockResolvedValue({ status: 401, ok: false });
    const error = await streamChat({ baseUrl: 'https://x', threadId: 't', message: 'a private question' }).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    expect(auth.handleUnauthorized).toHaveBeenCalledTimes(1);
    return mockFetch.mock.calls.filter(([, init]) => init.body.includes('a private question')).length;
  };

  it('the same account: the message goes once more, and only once', async () => {
    expect(await send(jwtOf('amina'), jwtOf('amina', 1))).toBe(2);
  });

  it.each([
    ['another account', jwtOf('amina'), jwtOf('bilal')],
    ['a token of its own that cannot be read', 'opaque', jwtOf('amina')],
    ['a fresh token that cannot be read', jwtOf('amina'), 'opaque'],
    ['two that cannot be read, though they are alike', 'opaque', 'opaque'],
    ['no fresh token', jwtOf('amina'), null],
  ])('%s: the message is not sent a second time', async (_label, sent, refreshed) => {
    expect(await send(sent, refreshed)).toBe(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('streamChat: a question belongs to who asked it (#535)', () => {
  const ask = async (held: string | null, meant: string | null) => {
    const auth = await import('@/lib/api/auth-bridge');
    vi.mocked(auth.accessTokenNow).mockReturnValueOnce(held);
    return streamChat({ baseUrl: 'https://x', threadId: 't', message: 'hi', holder: holderOf(meant) });
  };
  beforeEach(async () => {
    const auth = await import('@/lib/api/auth-bridge');
    vi.mocked(auth.handleUnauthorized).mockReset().mockResolvedValue(null);
    // Back to the double's own answer.
    vi.mocked(auth.accessTokenNow).mockReset();
  });

  it('who is held is looked at in the turn the question is asked in', async () => {
    const auth = await import('@/lib/api/auth-bridge');
    vi.mocked(auth.accessTokenNow).mockReturnValueOnce('opaque');
    mockFetch.mockResolvedValueOnce(streamingResponse(SSE));
    const is = vi.fn(() => true);
    const answer = streamChat({ baseUrl: 'https://x', threadId: 't', message: 'hi', holder: { is } });
    expect(is).toHaveBeenCalledExactlyOnceWith('opaque');
    await answer;
  });

  it.each([
    ['another account', jwtOf('bilal'), jwtOf('amina')],
    ['another token, neither of them readable', 'opaque-b', 'opaque-a'],
    ['nobody', null, jwtOf('amina')],
    ['nobody, when it was asked by nobody', null, null],
  ])('held is %s: not sent', async (_label, held, meant) => {
    await expect(ask(held, meant)).rejects.toMatchObject({ name: 'AnotherHolderError' });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['the identical token, though it cannot be read', 'opaque', 'opaque'],
    ['a newer token of the same account', jwtOf('amina', 1), jwtOf('amina')],
  ])('held is %s: sent once, with the one held', async (_label, held, meant) => {
    mockFetch.mockResolvedValueOnce(streamingResponse(SSE));
    await expect(ask(held, meant)).resolves.toBe('Hello');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]![1].headers.authorization).toBe(`Bearer ${held}`);
  });

  it.each([
    ['nobody is held by then', jwtOf('amina', 1), null],
    ['another account is held by then', jwtOf('amina', 1), jwtOf('bilal')],
    ['the fresh token is of another account', jwtOf('bilal'), jwtOf('amina')],
  ])('a 401, and %s: not sent again', async (_label, refreshed, now) => {
    const auth = await import('@/lib/api/auth-bridge');
    vi.mocked(auth.handleUnauthorized).mockResolvedValue(refreshed);
    vi.mocked(auth.accessTokenNow).mockReturnValue(now);
    mockFetch.mockResolvedValue({ status: 401, ok: false });
    await expect(ask(jwtOf('amina'), jwtOf('amina'))).rejects.toBeInstanceOf(Error);
    expect(auth.handleUnauthorized).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('a newer token of the account is held by then: the retry carries the one it checked', async () => {
    const auth = await import('@/lib/api/auth-bridge');
    vi.mocked(auth.handleUnauthorized).mockResolvedValue(jwtOf('amina', 1));
    vi.mocked(auth.accessTokenNow).mockReturnValue(jwtOf('amina', 2));
    mockFetch.mockResolvedValueOnce({ status: 401, ok: false }).mockResolvedValueOnce(streamingResponse(SSE));
    await ask(jwtOf('amina'), jwtOf('amina'));
    expect(mockFetch.mock.calls[1]![1].headers.authorization).toBe(`Bearer ${jwtOf('amina', 1)}`);
  });
});
