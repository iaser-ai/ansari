import { config } from '../config';
import type { ToolDescription, DocumentBlock, ToolResult, IslamicSearchTool } from './types';
import { trimCitationTitle } from './types';
import { fetchJsonWithTimeout, unavailableResult, reportDegradedTool, toolLabel, ToolFetchError } from './resilience';
import { KALEMAT_SEARCH_URL, isNonEmptyString, itemFields, kalematResults, soundItems } from './kalemat-response';

interface KalimatQuranResult {
  id: string;             // e.g., "2:255" (Surah:Ayah)
  text: string;           // Arabic text
  translatedText: string; // English translation
}

/** Items that name a part of the Quran and carry only its label, not its verses' text. */
const LABEL_TYPES: readonly unknown[] = ['quran_chapter', 'quran_page', 'quran_range'];

function isLabel(item: unknown): boolean {
  return LABEL_TYPES.includes(itemFields(item).type);
}

/** Whether an item is one verse with its text and translation (issue #386). */
function isVerse(item: unknown): item is KalimatQuranResult {
  const { id, text, translatedText } = itemFields(item);
  return typeof id === 'string' && /^\d+:\d+$/.test(id) && isNonEmptyString(text) && isNonEmptyString(translatedText);
}

/**
 * Search Quran using Kalimat API
 */
export class SearchQuran implements IslamicSearchTool {
  private apiKey: string;

  constructor() {
    this.apiKey = config.tools.kalemat.apiKey;
  }

  getToolName(): string {
    return 'search_quran';
  }

  getToolDescription(): ToolDescription {
    return {
      name: 'search_quran',
      description: `Search the Quran for verses related to a topic or keyword.
Returns verses with Arabic text and English translation.
Use this when the user asks about Quranic verses, ayahs, or wants to know what the Quran says about a topic.`,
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
        contentType: 'quran',
        getText: 'true',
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

      // Labels are expected among the results, so leaving them out is not reported. Any other
      // item that is not a whole verse is a malformed one.
      const items = kalematResults(body).filter((item) => !isLabel(item));
      const { sound: data, dropped } = soundItems(items, isVerse);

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
          content: 'No Quran verses found for this query.',
          documents: [{
            type: 'document',
            source: {
              type: 'text',
              media_type: 'text/plain',
              data: 'No results found.',
            },
            title: 'No Results',
            context: 'Quran Search',
            citations: { enabled: false },
          }],
        };
      }

      const documents: DocumentBlock[] = data.map((verse) => {
        const title = trimCitationTitle(`Quran ${verse.id}`);
        const content = JSON.stringify({
          ar: verse.text,
          en: verse.translatedText,
        });

        return {
          type: 'document' as const,
          source: {
            type: 'text' as const,
            media_type: 'text/plain' as const,
            data: content,
          },
          title,
          context: 'Retrieved from the Holy Quran',
          citations: { enabled: true },
        };
      });

      return {
        content: 'Please see the Quran verses below.',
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
