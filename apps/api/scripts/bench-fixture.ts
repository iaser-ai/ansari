import type { ToolCallRecord } from '@/db/schema';
import { createMessage } from '@/lib/db/threads';

/**
 * The staging-sized thread the read-cost benchmarks share: 50 messages, 25 of
 * them answers with spec-168-shaped tool_calls (see bench-documents.bench.ts).
 */

// Deterministic PRNG so runs are comparable.
let seed = 168;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

const AR = 'الصبر الصلاة الذين آمنوا استعينوا بالله إن مع العسر يسرا والعاقبة للمتقين قال رسول الله صلى عليه وسلم المؤمن أمره كله خير'.split(' ');
const EN = 'patience prayer believers seek help Allah hardship ease reward righteous messenger said affair of the believer is good in every matter gratitude trial scholars ruling evidence chapter narrated'.split(' ');
const words = (pool: string[], n: number) => Array.from({ length: n }, () => pick(pool)).join(' ');

function entry(tool: string) {
  const text =
    tool === 'search_quran'
      ? JSON.stringify({ ar: words(AR, int(15, 45)), en: words(EN, int(20, 60)) })
      : `${words(EN, int(40, 160))} ${words(AR, int(10, 40))}`;
  return { title: `${tool} ${int(1, 114)}:${int(1, 286)} ${words(EN, 3)}`, context: `Retrieved from ${tool}`, content: text };
}

let toolSeq = 0;
function assistantRecords(i: number): ToolCallRecord[] {
  const out: ToolCallRecord[] = [];
  const rounds = int(1, 3);
  for (let r = 0; r < rounds; r++) {
    const tool = pick(['search_quran', 'search_hadith', 'search_mawsuah', 'search_tafsir_encyclopedia']);
    const id = `tool_${++toolSeq}`;
    const results = Array.from({ length: int(5, 10) }, () => entry(tool));
    out.push({ type: 'tool_use', id, name: tool, input: { query: words(EN, 3) } });
    out.push({
      type: 'tool_result',
      tool_use_id: id,
      content: { results, summary: 'Please see the references below.' },
      status: 'ok',
      duration_ms: int(200, 3000),
      citations: results.map(() => ({ enabled: true })),
    });
  }
  if (i % 3 === 0) {
    const id = `tool_${++toolSeq}`;
    out.push({ type: 'tool_use', id, name: 'search_hadith', input: { query: 'q' } });
    const legacy = i % 6 === 0;
    out.push({
      type: 'tool_result',
      tool_use_id: id,
      content: legacy
        ? { results: [entry('search_hadith')], summary: 's' }
        : { results: [{ title: 'No Results', context: 'Hadith Search', content: 'No results found.' }], summary: 'No hadith found.' },
      status: 'ok',
      duration_ms: 300,
      ...(legacy ? {} : { citations: [{ enabled: false }] }),
    });
  }
  return out;
}

export const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/** Fill an existing, empty thread. Call once per process: the generator is seeded at load. */
export async function seedBenchThread(threadId: string): Promise<void> {
  for (let i = 0; i < 25; i++) {
    const t = (s: number) => new Date(Date.UTC(2026, 8, 1, 12, 0, 0) + (2 * i + s) * 1000);
    await createMessage({ threadId, role: 'user', content: [{ type: 'text', text: words(EN, 12) }], createdAt: t(0) });
    await createMessage({
      threadId,
      role: 'assistant',
      content: [{ type: 'text', text: words(EN, 250) }],
      agentName: 'facilitator',
      toolCalls: assistantRecords(i),
      createdAt: t(1),
    });
  }
}
