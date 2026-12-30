import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureMessage } from '@sentry/nextjs';
import { createIslamicTools } from '../lib/tools';
import { SearchMawsuah } from '../lib/tools/search-mawsuah';
import { SearchTafsir } from '../lib/tools/search-tafsir';
import { citabilityOf, type IslamicSearchTool, type ToolResult } from '../lib/tools/types';
import { checkSearchTools, mawsuahSemanticIndex, MUST_HAVE_RESULTS } from '../scripts/check-search-tools';

// The addresses below are the default ones, whatever the shell running the tests has set.
vi.hoisted(() => {
  process.env.USUL_BASE_URL = 'https://api.usul.ai/v1/vector-search';
});
vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));

/**
 * Usul as it answered on 2026-12-30 (issue #623): the Mawsuah is in the keyword index and not in
 * the semantic one, which answers 200 with no results to every query. Field names and shapes are
 * those of the real answers; a keyword result has `highlights` and no `text`.
 */
const EMPTY = { total: 0, totalPages: 0, perPage: 5, currentPage: 1, hasNextPage: false, hasPreviousPage: false, results: [] };
const KEYWORD_HIT = {
  score: 21.4,
  versionId: 'MT3i8pDNoM',
  node: {
    id: 'a',
    highlights: ['سَلْقُ الْبَيْضِ: حَل <em>أَكْلُهُ</em> عِنْدَ الْجُمْهُورِ', '<em>كَاللَّحْمِ</em> الْمُنْتِنِ'],
    metadata: { bookId: 'pet7s2sjr900zvxjsafa3s3b', pages: [{ index: 2764, page: 267, volume: '8' }] },
  },
};
const LONG_QUERY = 'حكم أكل لحم التمساح عند المذاهب الأربعة';

let requested: URL[];
let keywordAnswer: unknown;

beforeEach(() => {
  requested = [];
  keywordAnswer = { ...EMPTY, total: 7778, results: [KEYWORD_HIT] };
  vi.mocked(captureMessage).mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input);
      requested.push(url);
      return Response.json(url.pathname === '/v1/content-search' ? keywordAnswer : EMPTY);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('search_mawsuah while the semantic index lacks the book (issue #623)', () => {
  it('returns citable passages for a query that must have results', async () => {
    const result = await new SearchMawsuah().run(LONG_QUERY);

    expect(result.isDegraded).toBeUndefined();
    expect(citabilityOf(result)).toEqual([{ enabled: true }]);
    expect(result.documents[0].title).toBe('Encyclopedia of Islamic Jurisprudence, Volume 8, Page 267');
    expect(result.documents[0].source.data).toBe(
      'سَلْقُ الْبَيْضِ: حَل أَكْلُهُ عِنْدَ الْجُمْهُورِ\n[…]\nكَاللَّحْمِ الْمُنْتِنِ',
    );
  });

  it('asks the keyword index for the same book, for any of the words', async () => {
    await new SearchMawsuah().run(LONG_QUERY);

    expect(requested).toHaveLength(1);
    expect(requested[0].origin + requested[0].pathname).toBe('https://api.usul.ai/v1/content-search');
    expect(Object.fromEntries(requested[0].searchParams)).toEqual({
      q: 'حكم OR أكل OR لحم OR التمساح OR عند OR المذاهب OR الأربعة',
      type: 'text',
      books: 'pet7s2sjr900zvxjsafa3s3b:MT3i8pDNoM',
      limit: '5',
      page: '1',
      include_chapters: 'false',
    });
  });

  it('sends nothing the index would read as an operator, and no word twice', async () => {
    await new SearchMawsuah().run('(زكاة) AND "الذهب": زكاة* -الفضة/؟');
    expect(requested[0].searchParams.get('q')).toBe('زكاة OR and OR الذهب OR الفضة');
  });

  it('makes no request for a query without a word in it', async () => {
    const result = await new SearchMawsuah().run('؟!');
    expect(requested).toEqual([]);
    expect(citabilityOf(result)).toEqual([{ enabled: false }]);
  });

  it('reports an Arabic query that found nothing, without the query', async () => {
    keywordAnswer = EMPTY;
    const result = await new SearchMawsuah().run(LONG_QUERY);

    expect(result.isDegraded).toBeUndefined();
    expect(result.content).toBe('No results found in the Mawsuah for this query.');
    expect(vi.mocked(captureMessage).mock.calls).toEqual([
      [
        'Search tool found nothing: search_mawsuah',
        { level: 'warning', extra: { queryLength: LONG_QUERY.length }, tags: { tool: 'search_mawsuah', provider: 'usul' } },
      ],
    ]);
  });

  it('does not report a query in another script that found nothing', async () => {
    keywordAnswer = EMPTY;
    await new SearchMawsuah().run('combining prayers while travelling');
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('drops a result, and a part of one, that carries no words', async () => {
    const withHighlights = (highlights: string[]) => ({ ...KEYWORD_HIT, node: { ...KEYWORD_HIT.node, highlights } });
    keywordAnswer = { ...EMPTY, results: [withHighlights(['<em></em>', ' ']), withHighlights([' ', '<em>لحم</em>'])] };
    const result = await new SearchMawsuah().run(LONG_QUERY);
    expect(result.documents.map((d) => d.source.data)).toEqual(['لحم']);
  });

  it.each([[[]], [['<em></em>', ' ']]])('degrades when no result carries words: highlights %j', async (highlights) => {
    keywordAnswer = { ...EMPTY, results: [{ ...KEYWORD_HIT, node: { ...KEYWORD_HIT.node, highlights } }] };
    const result = await new SearchMawsuah().run(LONG_QUERY);
    expect(result.degradation).toEqual({ errorClass: 'invalid_body', attempts: 1 });
  });
});

describe('an empty answer from the semantic index (issue #623)', () => {
  it('is a failed source, reported, not "No results found"', async () => {
    const result = await new SearchTafsir().run('الصبر');

    expect(result.isDegraded).toBe(true);
    expect(result.degradation).toEqual({ errorClass: 'empty_index', attempts: 1 });
    expect(result.content).toMatch(/temporarily unavailable/);
    expect(captureMessage).toHaveBeenCalledTimes(1);
  });
});

describe('scripts/check-search-tools.ts', () => {
  const tool = (name: string, result: Partial<ToolResult>) =>
    ({ getToolName: () => name, run: async () => ({ content: '', documents: [], ...result }) }) as unknown as IslamicSearchTool;
  const doc = (enabled: boolean, data = 'x') => ({
    type: 'document' as const,
    source: { type: 'text' as const, media_type: 'text/plain' as const, data },
    title: 't',
    citations: { enabled },
  });

  it('has a query for every tool, and for no other', () => {
    expect(Object.keys(MUST_HAVE_RESULTS).sort()).toEqual(createIslamicTools().map((t) => t.getToolName()).sort());
  });

  it('passes only a tool that returned a citable result with text', async () => {
    const check = async (name: string, result: Partial<ToolResult>) => (await checkSearchTools([tool(name, result)]))[0];

    expect(await check('search_quran', { documents: [doc(true), doc(true)] })).toMatchObject({ ok: true, detail: '2 citable results' });
    expect(await check('search_quran', { documents: [doc(false)] })).toMatchObject({ ok: false, detail: '0 citable results' });
    expect(await check('search_quran', { documents: [doc(true, ' ')] })).toMatchObject({ ok: false });
    expect(await check('search_quran', { isDegraded: true, degradation: { errorClass: 'timeout' }, documents: [doc(false)] })).toMatchObject({
      ok: false,
      detail: 'could not be read: timeout',
    });
    expect(await check('search_new', { documents: [doc(true)] })).toMatchObject({ ok: false });
  });

  it('tells a missing book from one that is back and from an index it could not read', async () => {
    const semanticHit = (text: string) => ({ score: 0.7, node: { id: 'a', text, metadata: KEYWORD_HIT.node.metadata } });
    const answer = (text: string) => vi.stubGlobal('fetch', vi.fn(async () => Response.json({ results: [semanticHit(text)] })));

    expect(await mawsuahSemanticIndex()).toBe('still lacks the book');
    answer('الزكاة');
    expect(await mawsuahSemanticIndex()).toMatch(/^has the book again/);
    answer(' ');
    expect(await mawsuahSemanticIndex()).toBe('could not be read: invalid_body');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    expect(await mawsuahSemanticIndex()).toBe('could not be read: http_5xx');
  });
});
