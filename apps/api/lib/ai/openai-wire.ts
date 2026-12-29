/**
 * What the OpenAI-compatible clients (Inkling's and Mistral's) share: reading
 * server-sent events and converting tool declarations. Nothing here knows either
 * provider; what differs between them stays in each client.
 *
 * Imports nothing from `next` and reads no config: apps/eval compiles the engine.
 */
import type { GeminiTool } from '../tools/types';

interface SchemaLike {
  type?: string;
  properties?: Record<string, SchemaLike>;
  items?: SchemaLike;
  [key: string]: unknown;
}

/** Gemini Schema uses uppercase type enums (OBJECT/STRING); JSON Schema wants lowercase. */
function toJsonSchema(schema: SchemaLike): SchemaLike {
  const out: SchemaLike = { ...schema };
  if (typeof out.type === 'string') out.type = out.type.toLowerCase();
  if (out.properties) {
    out.properties = Object.fromEntries(
      Object.entries(out.properties).map(([key, value]) => [key, toJsonSchema(value)])
    );
  }
  if (out.items) out.items = toJsonSchema(out.items);
  return out;
}

export function toOpenAiTools(tools: GeminiTool[]): Array<Record<string, unknown>> {
  return tools
    .flatMap((t) => t.functionDeclarations ?? [])
    .map((fn) => ({
      type: 'function',
      function: {
        name: fn.name,
        description: fn.description,
        parameters: toJsonSchema((fn.parameters ?? { type: 'object', properties: {} }) as SchemaLike),
      },
    }));
}

/** Extract the payload of a single SSE line, or null if it is not a `data:` line. */
function ssePayload(line: string): string | null {
  const trimmed = line.replace(/\r$/, '');
  if (!trimmed.startsWith('data:')) return null;
  const payload = trimmed.slice(5).trim();
  return payload || null;
}

/**
 * Yield the payload of each `data:` SSE line; stops at [DONE]. Sets `marker.sawDone` true iff
 * the terminal `[DONE]` marker was seen, so the caller can distinguish a server-declared
 * completion from a mid-stream connection cut (issue #2).
 *
 * On EOF, any final line NOT terminated by a newline is still processed — an OpenAI-compat
 * server can send its last `data:` chunk (which may carry the finish_reason or `[DONE]`)
 * without a trailing newline, and dropping it would both lose that chunk and misreport an
 * otherwise-complete stream as truncated.
 */
export async function* sseData(
  body: ReadableStream<Uint8Array>,
  marker: { sawDone: boolean },
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        const payload = ssePayload(line);
        if (payload === '[DONE]') {
          marker.sawDone = true;
          return;
        }
        if (payload) yield payload;
      }
    }
    // Flush a trailing line with no terminating newline (issue #2).
    buffered += decoder.decode();
    if (buffered.length > 0) {
      const payload = ssePayload(buffered);
      if (payload === '[DONE]') {
        marker.sawDone = true;
        return;
      }
      if (payload) yield payload;
    }
  } finally {
    reader.releaseLock();
  }
}
