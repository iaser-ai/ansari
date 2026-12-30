/**
 * Asks every search tool, at its live provider, one question that must have results (issue #623).
 * A source that answers "nothing" to everything looks healthy in the logs; here it fails.
 *
 * Operator-run, with the two real provider keys. CI never runs it: CI has no keys. Nothing else
 * is contacted, so the rest of the environment can be the dummy one. From `apps/api/`:
 *
 *   set -a; . ./.env.ci; set +a
 *   KALEMAT_API_KEY=… USUL_API_TOKEN=… pnpm exec tsx scripts/check-search-tools.ts
 *
 * Exits 0 when every tool returned at least one citable result, 1 when any did not.
 */
import { pathToFileURL } from 'node:url';
import { config } from '../lib/config';
import { createIslamicTools } from '../lib/tools';
import { ToolFetchError } from '../lib/tools/resilience';
import { MAWSUAH_BOOK_ID, MAWSUAH_VERSION_ID } from '../lib/tools/search-mawsuah';
import { citabilityOf, type IslamicSearchTool } from '../lib/tools/types';
import { usulSearch } from '../lib/tools/usul-client';

/** One query per tool that its source certainly covers. A tool with no entry fails the check. */
export const MUST_HAVE_RESULTS: Record<string, string> = {
  search_quran: 'patience',
  search_hadith: 'patience',
  search_mawsuah: 'شروط صحة النكاح الولي والشهود',
  search_tafsir_encyclopedia: 'الصبر على البلاء',
};

export interface ToolCheck {
  tool: string;
  ok: boolean;
  detail: string;
}

export async function checkSearchTools(tools: IslamicSearchTool[]): Promise<ToolCheck[]> {
  return Promise.all(
    tools.map(async (instance): Promise<ToolCheck> => {
      const tool = instance.getToolName();
      const query = MUST_HAVE_RESULTS[tool];
      if (query === undefined) return { tool, ok: false, detail: 'has no query in MUST_HAVE_RESULTS' };

      const result = await instance.run(query);
      if (result.isDegraded) {
        return { tool, ok: false, detail: `could not be read: ${result.degradation?.errorClass ?? 'unknown failure'}` };
      }
      const citable = citabilityOf(result).filter(
        ({ enabled }, i) => enabled && result.documents[i].source.data.trim() !== '',
      ).length;
      return { tool, ok: citable > 0, detail: `${citable} citable results` };
    }),
  );
}

/** Whether Usul's semantic index, the better search, has the Mawsuah again. Never fails the check. */
export async function mawsuahSemanticIndex(): Promise<string> {
  try {
    await usulSearch(`${config.tools.usul.baseUrl}/${MAWSUAH_BOOK_ID}/${MAWSUAH_VERSION_ID}`, MUST_HAVE_RESULTS.search_mawsuah);
    return 'has the book again: search_mawsuah can go back to usulSearch';
  } catch (error) {
    if (!(error instanceof ToolFetchError)) throw error;
    return error.errorClass === 'empty_index' ? 'still lacks the book' : `could not be read: ${error.errorClass}`;
  }
}

async function main(): Promise<void> {
  const [checks, semantic] = await Promise.all([checkSearchTools(createIslamicTools()), mawsuahSemanticIndex()]);
  for (const { tool, ok, detail } of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${tool}: ${detail}`);
  console.log(`NOTE  Usul's semantic index of the Mawsuah ${semantic}`);
  process.exitCode = checks.every((check) => check.ok) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
