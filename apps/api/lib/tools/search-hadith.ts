import { config } from '../config';
import type { ToolDescription, DocumentBlock, ToolResult, IslamicSearchTool } from './types';
import { trimCitationTitle } from './types';
import { fetchJsonWithTimeout, unavailableResult, reportDegradedTool, toolLabel, ToolFetchError } from './resilience';
import { KALEMAT_SEARCH_URL, isNonEmptyString, itemFields, kalematResults, soundItems } from './kalemat-response';

// The fields this tool reads, as they appear in a real version 2 response (checked 2026-12-31,
// issue #634). The Arabic is in `text`.
interface KalimatHadithResult {
  id: string;
  sourceBook: string;
  chapterNumber: number;
  chapterEnglish: string;
  hadithNumber: number;
  translatedText: string;
  text: string;
  gradeEn?: unknown; // optional: used only when it is a string
}

/**
 * Whether an item has what its title and document are built from (issue #386). In the sample of
 * 285 real items the English text was empty on 1 and the grade on 7, so an empty one is accepted.
 */
function isHadith(item: unknown): item is KalimatHadithResult {
  const { id, sourceBook, text, chapterNumber, hadithNumber, chapterEnglish, translatedText } = itemFields(item);
  return (
    [id, sourceBook, text].every(isNonEmptyString) &&
    [chapterNumber, hadithNumber].every((value) => typeof value === 'number') &&
    [chapterEnglish, translatedText].every((value) => typeof value === 'string')
  );
}

/**
 * Search Hadith collections using Kalimat API
 */
export class SearchHadith implements IslamicSearchTool {
  private apiKey: string;

  constructor() {
    this.apiKey = config.tools.kalemat.apiKey;
  }

  getToolName(): string {
    return 'search_hadith';
  }

  getToolDescription(): ToolDescription {
    return {
      name: 'search_hadith',
      description: `Search Hadith collections for narrations from Prophet Muhammad (PBUH).
Returns hadith with Arabic text, English translation, and grading.
Searches across major collections including Bukhari, Muslim, and others.
Use this when the user asks about prophetic traditions or what the Prophet said about a topic.`,
      input_schema: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'The search query. Can be in Arabic or English. Be specific about the topic.',
          },
        },
        required: ['query'],
      },
    };
  }

  async run(query: string): Promise<ToolResult> {
    try {
      const params = new URLSearchParams({
        query: query,
        numResults: '5',
        contentType: 'sunnah',
        getText: 'true',
        getMetadata: 'true',  // the collection, chapter, number and grade
      });

      const body = await fetchJsonWithTimeout<unknown>(
        `${KALEMAT_SEARCH_URL}?${params}`,
        {
          headers: {
            'x-api-key': this.apiKey,
            'Accept': 'application/json',
          },
        },
        { errorPrefix: 'Kalemat API error' },
      );

      const { sound: data, dropped } = soundItems(kalematResults(body), isHadith);

      if (dropped > 0) {
        // The sound items are still served, so the result is not marked degraded.
        reportDegradedTool({
          tool: this.getToolName(),
          provider: 'kalemat',
          queryLength: query.length,
          errorClass: 'invalid_body',
          droppedItems: dropped,
        });
      }

      if (data.length === 0) {
        return {
          content: 'No hadith found for this query.',
          documents: [{
            type: 'document',
            source: {
              type: 'text',
              media_type: 'text/plain',
              data: 'No results found.',
            },
            title: 'No Results',
            context: 'Hadith Search',
            citations: { enabled: false },
          }],
        };
      }

      const documents: DocumentBlock[] = data.map((hadith) => {
        const grade = typeof hadith.gradeEn === 'string' ? hadith.gradeEn.trim() : '';
        let title = `${hadith.sourceBook} - Chapter ${hadith.chapterNumber}: ${hadith.chapterEnglish}, Hadith ${hadith.hadithNumber}`;
        if (grade) {
          title += ` (Grade: ${grade})`;
        }
        // The LK id is appended AFTER trimming so truncation can never cut it —
        // the frontend linkifies the literal "LK id <id>" token in citations (issue #84).
        title = `${trimCitationTitle(title)} (LK id ${hadith.id})`;

        const content = JSON.stringify({
          ar: hadith.text,
          en: hadith.translatedText,
          grade: grade,
          collection: hadith.sourceBook,
          chapter: hadith.chapterEnglish,
          lk_id: hadith.id,
        });

        return {
          type: 'document' as const,
          source: {
            type: 'text' as const,
            media_type: 'text/plain' as const,
            data: content,
          },
          title,
          context: `Retrieved from hadith collections`,
          citations: { enabled: true },
        };
      });

      return {
        content: 'Please see the hadith references below.',
        documents,
      };
    } catch (error) {
      // Degrade gracefully (Spec 43): never throw into the facilitator loop. Report
      // the degraded event with NON-PII metadata and return the unified
      // "temporarily unavailable" signal so the facilitator continues.
      const meta =
        error instanceof ToolFetchError
          ? {
              status: error.status,
              attempts: error.attempts,
              errorClass: error.errorClass,
              droppedItems: error.droppedItems,
            }
          : {};
      reportDegradedTool({
        tool: this.getToolName(),
        provider: 'kalemat',
        queryLength: query.length,
        ...meta,
      });
      return unavailableResult(toolLabel(this.getToolName()), meta);
    }
  }
}
