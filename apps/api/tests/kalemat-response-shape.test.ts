import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SearchQuran } from '../lib/tools/search-quran';
import { SearchHadith } from '../lib/tools/search-hadith';

// What the two Kalimat tools send to version 2 of the search (issue #634) and what they make of
// its answer. Every search is answered `{ data: { results: [...], total_results_num }, meta }`.
//
// The fixtures under tests/fixtures/kalemat/ are REAL version 2 responses captured on
// 2026-12-31, cut down to one or two whole items. They are what pins the item field names: the
// published specification names some of them differently from what is sent (`total_results_num`,
// `text_highlighted`), and a hand-written sample is how the hadith tool once came to read an
// `ar_text` that Kalimat does not send (issue #383).

vi.mock('@sentry/nextjs', () => ({
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(resolve(__dirname, 'fixtures/kalemat', name), 'utf8'));
}

function serve(body: unknown) {
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => body,
  }) as unknown as typeof fetch;
}

interface Item {
  id: string;
  text: string;
  translatedText: string;
}

interface SearchBody {
  data: { results: Item[] };
}

const HADITH = fixture('hadith.json') as SearchBody;
const QURAN_TOPIC = fixture('quran-topic.json') as SearchBody;
const QURAN_VERSE_REF = fixture('quran-verse-ref.json') as SearchBody;
const QURAN_VERSE_RANGE = fixture('quran-verse-range.json') as SearchBody;
const QURAN_SURAH_NAME = fixture('quran-surah-name.json') as SearchBody;
const NO_MATCH = fixture('quran-no-match.json') as SearchBody;

/** The one request the tool made: its URL without the query string, its parameters, its headers. */
function sentRequest() {
  const { calls } = vi.mocked(globalThis.fetch).mock;
  expect(calls).toHaveLength(1);
  const url = new URL(calls[0][0] as string);
  return {
    endpoint: url.origin + url.pathname,
    params: Object.fromEntries(url.searchParams),
    headers: calls[0][1]?.headers,
  };
}

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
  process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  process.env.KALEMAT_API_KEY = 'test-kalemat-key';
  process.env.USUL_API_TOKEN = 'test-usul-token';
  process.env.ENVIRONMENT = 'development';
  originalFetch = globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('SearchHadith on version 2', () => {
  it('asks for five hadith with their text and metadata', async () => {
    serve(HADITH);

    await new SearchHadith().run('actions & intentions');

    expect(sentRequest()).toEqual({
      endpoint: 'https://api.kalimat.dev/api/v2/search',
      params: {
        query: 'actions & intentions',
        numResults: '5',
        contentType: 'sunnah',
        getText: 'true',
        getMetadata: 'true',
      },
      headers: { 'x-api-key': 'test-kalemat-key', Accept: 'application/json' },
    });
  });

  it('titles each hadith with its collection, chapter, number, grade and LK id', async () => {
    serve(HADITH);

    const result = await new SearchHadith().run('intentions');

    expect(result.isDegraded).toBeUndefined();
    expect(result.content).toBe('Please see the hadith references below.');
    expect(result.documents.map((d) => d.title)).toEqual([
      'Bukhari - Chapter 2: Belief, Hadith 54 (Grade: Sahih-Authentic) (LK id 1_2_42_54)',
      'AbuDaud - Chapter 13: Divorce (Kitab Al-Talaq), Hadith 2067 (Grade: Sahih - Authentic) (LK id 3_13_727_2067)',
    ]);
    expect(result.documents.every((d) => d.citations?.enabled)).toBe(true);
  });

  it('carries the Arabic and English text of a real item into the document', async () => {
    serve(HADITH);

    const result = await new SearchHadith().run('intentions');

    const [first] = HADITH.data.results;
    expect(first.text).toMatch(/[؀-ۿ]/);
    expect(first.translatedText.length).toBeGreaterThan(0);
    expect(JSON.parse(result.documents[0].source.data)).toEqual({
      ar: first.text,
      en: first.translatedText,
      grade: 'Sahih-Authentic',
      collection: 'Bukhari',
      chapter: 'Belief',
      lk_id: '1_2_42_54',
    });
  });

  it('treats an answer with no results as "no hadith found", not as a failure', async () => {
    serve(NO_MATCH);

    const result = await new SearchHadith().run('intentions');

    expect(result.isDegraded).toBeUndefined();
    expect(result.content).toMatch(/No hadith found/i);
    expect(result.documents[0].title).toBe('No Results');
  });
});

describe('SearchQuran on version 2', () => {
  it('asks for five Quran results with their text', async () => {
    serve(QURAN_TOPIC);

    await new SearchQuran().run('الصبر');

    expect(sentRequest()).toEqual({
      endpoint: 'https://api.kalimat.dev/api/v2/search',
      params: { query: 'الصبر', numResults: '5', contentType: 'quran', getText: 'true' },
      headers: { 'x-api-key': 'test-kalemat-key', Accept: 'application/json' },
    });
  });

  it.each([
    ['a topic', QURAN_TOPIC, ['Quran 94', 'Quran 2:45']],
    ['a verse reference', QURAN_VERSE_REF, ['Quran 2:255']],
    ['a verse range', QURAN_VERSE_RANGE, ['Quran 2:1-5']],
    ['a surah name', QURAN_SURAH_NAME, ['Quran 2']],
  ])('reads the answer to %s', async (_label, body, titles) => {
    serve(body);

    const result = await new SearchQuran().run('query');

    expect(result.isDegraded).toBeUndefined();
    expect(result.content).toBe('Please see the Quran verses below.');
    expect(result.documents.map((d) => d.title)).toEqual(titles);
    expect(result.documents.every((d) => d.citations?.enabled)).toBe(true);
    for (const { text, translatedText } of body.data.results) {
      expect(text).toMatch(/[؀-ۿ]/);
      expect(translatedText.length).toBeGreaterThan(0);
    }
    expect(result.documents.map((d) => JSON.parse(d.source.data))).toEqual(
      body.data.results.map(({ text, translatedText }) => ({ ar: text, en: translatedText })),
    );
  });

  it('treats an answer with no results as "no verses found", not as a failure', async () => {
    serve(NO_MATCH);

    const result = await new SearchQuran().run('query');

    expect(result.isDegraded).toBeUndefined();
    expect(result.content).toMatch(/No Quran verses found/i);
    expect(result.documents[0].title).toBe('No Results');
  });
});

// A 200 of any other shape must stay a LOUD failure. Each of these would read as an empty result
// under a lenient unwrap (`body.data?.results ?? []`), telling the model the source had nothing
// to say while the degraded counter and Sentry saw nothing. Version 1's two shapes are among
// them: its items name their fields differently, so they would give documents without text.
describe.each([
  ['SearchHadith', () => new SearchHadith(), /No hadith found/i],
  ['SearchQuran', () => new SearchQuran(), /No Quran verses found/i],
] as const)('%s: a body of another shape', (_name, makeTool, emptyContentRe) => {
  it.each([
    ['an error object', { error: 'internal_error', message: 'Something went wrong' }],
    ["version 1's bare array", [{ id: '2:255', text: 'ٱللَّهُ', en_text: 'Allah' }]],
    ["version 1's bare array, empty", []],
    ["version 1's envelope", { results: [], total_results_num: 0 }],
    ['data: null', { data: null, meta: { version: '2.0' } }],
    ['data that is an array', { data: [], meta: { version: '2.0' } }],
    ['data without results', { data: { total_results_num: 0 } }],
    ['results: null', { data: { results: null, total_results_num: 0 } }],
    ['results that is an object', { data: { results: { '0': {} }, total_results_num: 1 } }],
    ['results that is a string', { data: { results: 'none' } }],
    ['null', null],
    ['a string', 'no results'],
    ['a number', 0],
  ])('degrades with invalid_body on %s', async (_label, body) => {
    serve(body);

    const result = await makeTool().run('patience');

    expect(result.isDegraded).toBe(true);
    expect(result.degradation).toEqual({ errorClass: 'invalid_body', attempts: 1 });
    expect(result.documents[0].title).toBe('Source Temporarily Unavailable');
    expect(result.content).not.toMatch(emptyContentRe);
  });
});
