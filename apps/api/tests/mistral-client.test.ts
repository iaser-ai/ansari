import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * One call to Mistral (#605): what is sent, what is read, what is held back, and
 * which code each failure has. `fetch` is a stand-in, except in the last block,
 * where the client talks to a real HTTP server on the loopback address.
 */

const h = vi.hoisted(() => {
  const defaults = {
    apiKey: 'test-mistral-key' as string | undefined,
    baseUrl: 'https://api.mistral.ai/v1/chat/completions',
    model: 'mistral-5-flash',
    maxTokens: 32768,
    timeoutMs: 180000,
    reasoningEffort: 'high',
  };
  return { defaults, mistral: { ...defaults } };
});

vi.mock('@/lib/config', () => ({
  config: {
    get mistral() {
      return h.mistral;
    },
  },
}));

import type { Content, GeminiResponse, GeminiStreamEvent } from '../lib/ai/gemini-client';
import { isMistralConfigured, MistralError, streamMistral, type MistralCallOptions } from '../lib/ai/mistral-client';
import { errorShape } from '../lib/report';
import type { GeminiTool } from '../lib/tools/types';
import {
  answer,
  chunk,
  cutStream,
  ECHO,
  failed,
  FAILURES,
  rawStream,
  RESPONSE_MODEL,
  stream,
  thinking,
  toolCall,
  toolTurn,
  usage,
  type Reply,
} from './helpers/mistral';

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const reply = (...replies: Reply[]) => {
  for (const r of replies) fetchMock.mockImplementationOnce(async (_url, init) => r(init));
};

async function collect(message: string, options?: MistralCallOptions): Promise<GeminiStreamEvent[]> {
  const events: GeminiStreamEvent[] = [];
  for await (const event of streamMistral(message, options)) events.push(event);
  return events;
}

function responseOf(events: GeminiStreamEvent[]): GeminiResponse {
  const last = events.at(-1);
  if (last?.type !== 'done') throw new Error('no done event');
  return last.response;
}

const run = async (r: Reply, options?: MistralCallOptions) => {
  reply(r);
  return collect('What is zakat?', options);
};

async function failure(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => {
      throw new Error('the call did not fail');
    },
    (error: unknown) => error
  );
}

const sentBody = (call = 0) => JSON.parse(fetchMock.mock.calls[call]![1].body as string);

const TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'search_quran',
        description: 'Search the Quran',
        parameters: { type: 'OBJECT', properties: { query: { type: 'STRING', description: 'q' } }, required: ['query'] },
      },
    ],
  },
] as unknown as GeminiTool[];

beforeEach(() => {
  h.mistral = { ...h.defaults };
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('configuration', () => {
  it('is configured when a key is set', () => {
    expect(isMistralConfigured()).toBe(true);
    h.mistral.apiKey = undefined;
    expect(isMistralConfigured()).toBe(false);
  });

  it('sends nothing without a key', async () => {
    h.mistral.apiKey = undefined;
    expect(await failure(collect('q'))).toMatchObject({ code: 'mistral_not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the request', () => {
  it('holds exactly these fields, without tools', async () => {
    await run(answer('Zakat is alms.'), { systemPrompt: 'You are Ansari.' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.mistral.ai/v1/chat/completions');
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'manual',
      headers: { Authorization: 'Bearer test-mistral-key', 'Content-Type': 'application/json' },
    });
    expect(sentBody()).toEqual({
      model: 'mistral-5-flash',
      messages: [
        { role: 'system', content: 'You are Ansari.' },
        { role: 'user', content: 'What is zakat?' },
      ],
      max_tokens: 32768,
      reasoning_effort: 'high',
      stream: true,
    });
  });

  it('adds only the tools when there are any, with JSON Schema types', async () => {
    await run(answer('ok'), { tools: TOOLS });
    expect(sentBody()).toEqual({
      model: 'mistral-5-flash',
      messages: [{ role: 'user', content: 'What is zakat?' }],
      max_tokens: 32768,
      reasoning_effort: 'high',
      stream: true,
      tools: [
        {
          type: 'function',
          function: {
            name: 'search_quran',
            description: 'Search the Quran',
            parameters: {
              type: 'object',
              properties: { query: { type: 'string', description: 'q' } },
              required: ['query'],
            },
          },
        },
      ],
    });
  });

  it('leaves out an empty tool list', async () => {
    await run(answer('ok'), { tools: [] });
    expect(sentBody()).not.toHaveProperty('tools');
  });

  it('takes the url, model, cap and effort from the configuration, and the effort from the caller first', async () => {
    h.mistral = {
      ...h.defaults,
      baseUrl: 'https://mistral.example/v1/chat/completions',
      model: 'mistral-5-0-flash',
      maxTokens: 8192,
      reasoningEffort: 'low',
    };
    await run(answer('ok'));
    await run(answer('ok'), { reasoningEffort: 'max' });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://mistral.example/v1/chat/completions');
    expect(sentBody(0)).toMatchObject({ model: 'mistral-5-0-flash', max_tokens: 8192, reasoning_effort: 'low' });
    expect(sentBody(1)).toMatchObject({ reasoning_effort: 'max' });
  });

  it("sends a caller's history of plain text, and no other provider's thoughts", async () => {
    const history: Content[] = [
      { role: 'user', parts: [{ text: 'first' }, { text: 'second' }] },
      { role: 'model', parts: [{ text: 'a thought', thought: true }, { text: 'An ' }, { text: 'answer' }] },
      { role: 'model', parts: [] },
    ];
    await run(answer('ok'), { history });
    expect(sentBody().messages).toEqual([
      { role: 'user', content: 'first\nsecond' },
      { role: 'assistant', content: 'An answer' },
      { role: 'user', content: 'What is zakat?' },
    ]);
  });
});

describe('content', () => {
  it('yields the text of strings and lists at once, and nothing of the reasoning', async () => {
    const events = await run(
      stream(
        chunk({ role: 'assistant', content: '' }),
        chunk({ content: [thinking(`${ECHO} one`)] }, null, { p: 'abcdef' }),
        chunk({ content: [thinking(`${ECHO} two`), { type: 'text', text: 'Zakat ' }] }),
        chunk({ content: 'is ' }),
        chunk({ content: null }),
        chunk({ content: 'alms.' }),
        chunk({ content: '' }, 'stop', usage(100, 20))
      )
    );
    expect(events.slice(0, -1)).toEqual([{ type: 'text', data: 'Zakat is alms.' }]);
    expect(responseOf(events)).toEqual({
      text: 'Zakat is alms.',
      toolCalls: [],
      rawPayload: { role: 'model', parts: [{ text: 'Zakat is alms.' }] },
      allParts: [{ text: 'Zakat is alms.' }],
      hasThinking: false,
      modelId: RESPONSE_MODEL,
      usage: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 0, totalTokenCount: 120 },
      durationMs: expect.any(Number),
      finishReason: 'STOP',
    });
    expect(inspect(events, { depth: null })).not.toContain(ECHO);
  });

  it('drops a chunk of an unknown type, also inside the reasoning', async () => {
    const events = await run(
      stream(
        chunk({
          content: [
            { type: 'reference', reference_ids: [1], text: ECHO },
            { type: 'thinking', thinking: [{ type: 'tool_reference', tool: 'x' }, { type: 'text', text: 'hm' }] },
            { type: 'text', text: 'Alms.' },
          ],
        }, 'stop')
      )
    );
    expect(responseOf(events).text).toBe('Alms.');
    expect(inspect(events, { depth: null })).not.toContain(ECHO);
  });

  it('ends with an empty text when there was only reasoning', async () => {
    const response = responseOf(await run(stream(chunk({ content: [thinking('hm')] }, 'length'))));
    expect(response).toMatchObject({ text: '', finishReason: 'MAX_TOKENS', rawPayload: { role: 'model', parts: [] } });
  });
});

describe('the end of a stream', () => {
  it.each([
    ['stop', 'STOP'],
    ['tool_calls', 'STOP'],
    ['length', 'MAX_TOKENS'],
    ['model_length', 'MAX_TOKENS'],
  ])('reads finish_reason %s as %s', async (reason, mapped) => {
    const calls = reason === 'tool_calls' ? { tool_calls: [toolCall('a', 'search_quran', '{"query":"zakat"}')] } : {};
    expect(responseOf(await run(stream(chunk({ content: 'Alms.', ...calls }, reason)))).finishReason).toBe(mapped);
  });

  const finished = chunk({ content: 'Alms.' }, 'stop');
  it.each<[string, Reply]>([
    ['no [DONE]', cutStream([finished])],
    ['a body that breaks after it', cutStream([finished], 'break')],
    ['a last line without a newline', rawStream(`data: ${JSON.stringify(finished)}`)],
    ['a frame with only the usage after it', stream(finished, { model: RESPONSE_MODEL, choices: [], ...usage(1, 2) })],
  ])('is complete with a finish_reason and %s', async (_name, r) => {
    expect(responseOf(await run(r)).text).toBe('Alms.');
  });

  it('is complete when the time runs out after the finish_reason', async () => {
    expect(responseOf(await run(cutStream([finished], 'hang'), { timeoutMs: 20 })).text).toBe('Alms.');
  });

  it('waits only a few seconds for what may follow the finish_reason, however long the call may take', async () => {
    vi.useFakeTimers();
    const usageFrame = { model: RESPONSE_MODEL, choices: [], ...usage(7, 3) };
    let settled = false;
    const call = run(cutStream([finished, usageFrame], 'hang'), { timeoutMs: 90_000 }).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(2_900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(settled).toBe(true);
    expect(responseOf(await call)).toMatchObject({ text: 'Alms.', usage: { totalTokenCount: 10 } });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not shorten the wait for a finish_reason that has not come', async () => {
    vi.useFakeTimers();
    const call = failure(run(cutStream([chunk({ content: 'Alms.' })], 'hang'), { timeoutMs: 90_000 }));
    let settled = false;
    void call.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(89_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await call).toMatchObject({ code: 'mistral_timeout' });
  });

  it('reads the usage from a frame of its own, and reports none when there is none or it is unreadable', async () => {
    const own = await run(stream(finished, { model: RESPONSE_MODEL, choices: [], ...usage(7, 3) }));
    expect(responseOf(own).usage).toMatchObject({ promptTokenCount: 7, candidatesTokenCount: 3, totalTokenCount: 10 });
    expect(responseOf(await run(stream(finished))).usage).toBeUndefined();
    expect(responseOf(await run(stream({ ...finished, usage: { prompt_tokens: 'x' } }))).usage).toBeUndefined();
  });

  it.each([undefined, '', 5])('names the configured model when the response says %o', async (model) => {
    expect(responseOf(await run(stream({ ...finished, model }))).modelId).toBe('mistral-5-flash');
  });
});

describe('tool calls', () => {
  const both = [
    { name: 'search_quran', args: { query: 'zakat' } },
    { name: 'search_hadith', args: { query: 'alms' } },
  ];

  it.each<[string, object[]]>([
    [
      'whole, without an index',
      [chunk({ tool_calls: [toolCall('a', 'search_quran', '{"query":"zakat"}'), toolCall('b', 'search_hadith', '{"query":"alms"}')] })],
    ],
    [
      'whole, both at index 0, in chunks of their own',
      [
        chunk({ tool_calls: [toolCall('a', 'search_quran', '{"query":"zakat"}', { index: 0 })] }),
        chunk({ tool_calls: [toolCall('b', 'search_hadith', '{"query":"alms"}', { index: 0 })] }),
      ],
    ],
    [
      'whole, with arguments that are objects',
      [chunk({ tool_calls: [toolCall('a', 'search_quran', { query: 'zakat' }), toolCall('b', 'search_hadith', { query: 'alms' })] })],
    ],
    [
      'in fragments with the id on the first only, interleaved',
      [
        chunk({ tool_calls: [toolCall('a', 'search_quran', '', { index: 0 }), toolCall('b', 'search_hadith', '', { index: 1 })] }),
        chunk({ tool_calls: [{ index: 1, function: { arguments: '{"query":' } }, { index: 0, id: 'null', function: { arguments: '{"query":"za' } }] }),
        chunk({ tool_calls: [{ index: 0, id: '', function: { name: '', arguments: 'kat"}' } }, { index: 1, function: { arguments: '"alms"}' } }] }),
      ],
    ],
    [
      'in fragments with the id on each and no index',
      [
        chunk({ tool_calls: [toolCall('a', 'search_quran', '{"query":')] }),
        chunk({ tool_calls: [toolCall('b', 'search_hadith', '{"query":')] }),
        chunk({ tool_calls: [toolCall('a', '', '"zakat"}')] }),
        chunk({ tool_calls: [toolCall('b', '', '"alms"}')] }),
      ],
    ],
  ])('are read %s', async (_name, chunks) => {
    const events = await run(stream(...chunks, chunk({}, 'tool_calls')));
    expect(events.slice(0, -1)).toEqual(both.map((data) => ({ type: 'tool_call', data })));
    const response = responseOf(events);
    expect(response.toolCalls).toEqual(both);
    expect(response.rawPayload).toEqual({ role: 'model', parts: both.map((functionCall) => ({ functionCall })) });
  });

  it('fail when arguments come both as an object and as text', async () => {
    const call = run(
      stream(chunk({ tool_calls: [toolCall('a', 'f', { query: 'x' })] }), chunk({ tool_calls: [toolCall('a', '', '{}')] }, 'tool_calls'))
    );
    expect(await failure(call)).toMatchObject({ code: 'mistral_malformed' });
  });
});

describe('sending a turn back', () => {
  const calls = [toolCall('id-a', 'search_quran', '{"query":"zakat"}'), toolCall('id-b', 'search_hadith', { query: 'alms' })];
  const results: Content = {
    role: 'user',
    parts: [
      { functionResponse: { name: 'search_quran', response: { results: 'Q' } } },
      { functionResponse: { name: 'search_hadith', response: { results: 'H' } } },
    ],
  };

  /** The messages of a second call, after a turn that `chunks` made. */
  async function replayOf(...chunks: object[]) {
    const { rawPayload } = responseOf(await run(stream(...chunks)));
    reply(answer('Alms.'));
    await collect('Go on.', { history: [{ role: 'user', parts: [{ text: 'What is zakat?' }] }, rawPayload, results] });
    return sentBody(1).messages;
  }

  const expected = (content: unknown) => [
    { role: 'user', content: 'What is zakat?' },
    {
      role: 'assistant',
      content,
      tool_calls: [
        { id: 'id-a', type: 'function', function: { name: 'search_quran', arguments: '{"query":"zakat"}' } },
        { id: 'id-b', type: 'function', function: { name: 'search_hadith', arguments: '{"query":"alms"}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'id-a', name: 'search_quran', content: '{"results":"Q"}' },
    { role: 'tool', tool_call_id: 'id-b', name: 'search_hadith', content: '{"results":"H"}' },
    { role: 'user', content: 'Go on.' },
  ];

  it('returns the reasoning, the text and the ids', async () => {
    expect(
      await replayOf(
        chunk({ content: [thinking('I should ')] }),
        chunk({ content: [thinking('search.'), { type: 'text', text: 'Let me ' }] }),
        chunk({ content: 'look.' }),
        chunk({ tool_calls: calls }, 'tool_calls')
      )
    ).toEqual(
      expected([
        { type: 'thinking', thinking: [{ type: 'text', text: 'I should search.' }] },
        { type: 'text', text: 'Let me look.' },
      ])
    );
  });

  it('returns the signature with the reasoning', async () => {
    expect(
      await replayOf(chunk({ content: [thinking('Search.', { signature: 'sig' })] }), chunk({ tool_calls: calls }, 'tool_calls'))
    ).toEqual(expected([{ type: 'thinking', thinking: [{ type: 'text', text: 'Search.' }], signature: 'sig' }]));
  });

  it('returns only the text when there was no reasoning, and an empty string when there was neither', async () => {
    expect(await replayOf(chunk({ content: 'Let me look.', tool_calls: calls }, 'tool_calls'))).toEqual(
      expected([{ type: 'text', text: 'Let me look.' }])
    );
    fetchMock.mockClear();
    expect(await replayOf(chunk({ tool_calls: calls }, 'tool_calls'))).toEqual(expected(''));
  });

  it('keeps the ids of two rounds apart', async () => {
    const first = responseOf(await run(toolTurn('one', toolCall('r1', 'search_quran', '{"query":"a"}'))));
    const second = responseOf(await run(toolTurn('two', toolCall('r2', 'search_quran', '{"query":"b"}'))));
    const result: Content = { role: 'user', parts: [{ functionResponse: { name: 'search_quran', response: {} } }] };
    reply(answer('ok'));
    await collect('Go on.', { history: [first.rawPayload, result, second.rawPayload, result] });
    const { messages } = sentBody(2);
    expect(messages.map((m: { tool_call_id?: string }) => m.tool_call_id)).toEqual([undefined, 'r1', undefined, 'r2', undefined]);
    expect(messages[0].content[0].thinking[0].text).toBe('one');
    expect(messages[2].content[0].thinking[0].text).toBe('two');
  });

  it('refuses a call or a result it holds no id for, and sends nothing', async () => {
    const { rawPayload } = responseOf(await run(toolTurn('x', calls[0]!)));
    fetchMock.mockClear();
    const histories: Content[][] = [
      [{ role: 'model', parts: [{ functionCall: { name: 'search_quran', args: {} } }] }],
      [structuredClone(rawPayload)],
      [results],
      // Two results for one call.
      [rawPayload, results],
      // A result after a turn that called nothing.
      [rawPayload, { role: 'model', parts: [{ text: 'An answer' }] }, { role: 'user', parts: [results.parts![0]!] }],
    ];
    for (const history of histories) {
      expect(await failure(collect('q', { history }))).toMatchObject({ code: 'mistral_history_unmatched' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('failures', () => {
  it.each(FAILURES)('$name: $code, after one request and no event', async ({ reply: r, code, timesOut }) => {
    reply(r);
    const events: GeminiStreamEvent[] = [];
    const error = await failure(
      (async () => {
        for await (const event of streamMistral('q', timesOut ? { timeoutMs: 20 } : {})) events.push(event);
      })()
    );
    // Not even the text that had arrived: a closing call may still answer.
    expect(events).toEqual([]);
    expect(error).toBeInstanceOf(MistralError);
    expect(error).toMatchObject({ code, message: 'Mistral call failed' });
    expect(error).not.toHaveProperty('cause');
    // The code survives the form `lib/report` demands of one, so it is what is logged.
    expect(errorShape(error)).toEqual({ name: 'MistralError', code });
    expect(inspect(error, { depth: null, showHidden: true })).not.toContain(ECHO);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Reply, string]>([
    ['another 400', failed(400, { message: 'the context is long', code: '3051' }), 'mistral_http_400_3051'],
    ['the same words with another status', failed(500, { message: 'Prompt 2 > 1 maximum context length' }), 'mistral_http_500'],
    ['the same words outside the message', failed(400, { message: 'bad', input: 'maximum context length' }), 'mistral_http_400'],
  ])('does not take %s for a prompt that is too long', async (_name, r, code) => {
    expect(await failure(run(r))).toMatchObject({ code });
  });

  it('keeps the status when the body of a failed answer breaks', async () => {
    const broken: Reply = async (init) => new Response((await rawStream('{"code":', 'break')(init)).body, { status: 503 });
    expect(await failure(run(broken))).toMatchObject({ code: 'mistral_http_503' });
  });

  it('times out before the headers too, by the time given or the configured one', async () => {
    const silent: Reply = (init) =>
      new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
    expect(await failure(run(silent, { timeoutMs: 20 }))).toMatchObject({ code: 'mistral_timeout' });
    h.mistral.timeoutMs = 20;
    expect(await failure(run(silent))).toMatchObject({ code: 'mistral_timeout' });
  });

  it.each([0, -5])('sends nothing with %i ms left', async (timeoutMs) => {
    expect(await failure(collect('q', { timeoutMs }))).toMatchObject({ code: 'mistral_timeout' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('over a real connection', () => {
  let server: Server;
  let requests: string[];
  let closed: Promise<void>;

  beforeEach(async () => {
    vi.unstubAllGlobals();
    requests = [];
    let onClose: () => void;
    closed = new Promise((resolve) => (onClose = resolve));
    server = createServer((req, res) => {
      requests.push(req.url!);
      res.on('close', onClose);
      req.resume();
      if (req.url === '/redirect') {
        res.writeHead(307, { Location: '/elsewhere' }).end();
      } else {
        // Neither stream is ended by the server.
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify(chunk({ content: req.url === '/malformed' ? 5 : 'Alms.' }))}\n\n`);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    h.mistral.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('does not follow a redirect', async () => {
    h.mistral.baseUrl += '/redirect';
    expect(await failure(collect('q'))).toMatchObject({ code: 'mistral_http_307' });
    expect(requests).toEqual(['/redirect']);
  });

  it('closes the connection when it gives up on a stream before its end', async () => {
    h.mistral.baseUrl += '/malformed';
    expect(await failure(collect('q'))).toMatchObject({ code: 'mistral_malformed' });
    await closed;
  });

  it('reads a stream it gives up on as a timeout', async () => {
    expect(await failure(collect('q', { timeoutMs: 200 }))).toMatchObject({ code: 'mistral_timeout' });
  });

  it("keeps the runtime's own code for a refused connection", async () => {
    const port = (server.address() as AddressInfo).port;
    await new Promise((resolve) => server.close(resolve));
    h.mistral.baseUrl = `http://127.0.0.1:${port}`;
    const error = await failure(collect('q'));
    expect(error).not.toBeInstanceOf(MistralError);
    expect(errorShape(error)).toEqual({ name: 'TypeError', code: 'ECONNREFUSED' });
    // `afterEach` closes a server that listens.
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
});
