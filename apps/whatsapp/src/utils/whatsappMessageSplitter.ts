import { AnswerOverMessageCapError } from '../errors';

/** Meta refuses a text message longer than this. */
export const WHATSAPP_MAX_MESSAGE_LENGTH = 4_096;
/** Our own cap, so that one answer does not flood the chat. */
export const WHATSAPP_MAX_MESSAGES_PER_ANSWER = 10;

/** Stands where text was left out of an answer that does not fit the cap even when its messages are joined. */
export const OMITTED_PART_NOTICE =
  '_Part of this answer is left out here because it is too long for WhatsApp. To see more, ask about one part of your question at a time._';

/** How many of the messages after the notice are kept: the end of an answer holds its sources. */
const MESSAGES_KEPT_AFTER_NOTICE = 4;

/**
 * Where to cut `text`, which is at most one message long.
 *
 * The tiers are tried in order and the first that has a boundary at or past half the limit wins, taking the LATEST
 * such boundary: a paragraph break, then a sentence end, then any whitespace. The tiers must be separate lists, not one
 * merged list: every paragraph break and every sentence end is also a whitespace match, so a merged list always answers
 * with the last space and the two better tiers never win (issue #490). With no boundary past half, the cut is the limit.
 */
function boundaryBeforeLimit(text: string): number {
  const asCodePoints = (index: number) => [...text.slice(0, index)].length;
  const limit = [...text].length;
  const pastHalf = (boundaries: number[]) => boundaries.filter((boundary) => boundary >= limit / 2);

  const tiers: RegExp[] = [
    /\n\n+/g, // a paragraph break
    /[.!?؟。！？][ \t]+/g, // the end of a sentence
    /\s+/g, // any whitespace
  ];

  for (const pattern of tiers) {
    const boundaries = [...text.matchAll(pattern)].map((match) => asCodePoints(match.index! + match[0].length));
    const candidates = pastHalf(boundaries);
    if (candidates.length > 0) return Math.max(...candidates);
  }

  return limit;
}

function splitMessage(text: string): string[] {
  const remaining = [...text];
  const parts: string[] = [];

  while (remaining.length > WHATSAPP_MAX_MESSAGE_LENGTH) {
    const candidate = remaining.slice(0, WHATSAPP_MAX_MESSAGE_LENGTH).join('');
    const splitAt = boundaryBeforeLimit(candidate);
    parts.push(remaining.splice(0, splitAt).join(''));
  }

  if (remaining.length > 0) parts.push(remaining.join(''));
  // Meta refuses a blank message, and a split can leave one when the text ends in whitespace
  return parts.filter((part) => part.trim() !== '');
}

export interface PreparedMessages {
  /** What to send, in order: never more than the cap, and none longer than Meta accepts. */
  parts: string[];
  /** Set only when part of the answer had to be left out, for the operator. It is not thrown: `parts` is still sent. */
  overCap?: AnswerOverMessageCapError;
}

/**
 * The one place that decides how an answer becomes WhatsApp messages: it splits and counts together.
 *
 * The API's message boundaries are kept while they fit the cap. Past it, the last messages are joined into one text, as
 * few as possible, and that text is split again, so nothing is lost and the sources stay at the end. Only an answer too
 * long for ten full messages loses anything: text from its middle, with a notice in its place, never its end.
 */
export function prepareWhatsAppMessages(messages: string[]): PreparedMessages {
  const items = messages.filter((message) => message.trim() !== '');
  const splitItems = items.map(splitMessage);
  const asGiven = splitItems.flat();
  if (asGiven.length <= WHATSAPP_MAX_MESSAGES_PER_ANSWER) return { parts: asGiven };

  for (let kept = Math.min(items.length, WHATSAPP_MAX_MESSAGES_PER_ANSWER) - 1; kept >= 0; kept--) {
    const head = splitItems.slice(0, kept).flat();
    const tail = items.slice(kept).join('\n\n');
    // Splitting is the slow step, so skip it when even full messages would not fit
    const fewest = Math.ceil([...tail].length / WHATSAPP_MAX_MESSAGE_LENGTH);
    if (head.length + fewest > WHATSAPP_MAX_MESSAGES_PER_ANSWER) continue;
    const parts = [...head, ...splitMessage(tail)];
    if (parts.length <= WHATSAPP_MAX_MESSAGES_PER_ANSWER) return { parts };
  }

  const all = splitMessage(items.join('\n\n'));
  const keptBeforeNotice = WHATSAPP_MAX_MESSAGES_PER_ANSWER - 1 - MESSAGES_KEPT_AFTER_NOTICE;
  return {
    parts: [...all.slice(0, keptBeforeNotice), OMITTED_PART_NOTICE, ...all.slice(-MESSAGES_KEPT_AFTER_NOTICE)],
    overCap: new AnswerOverMessageCapError(all.length, WHATSAPP_MAX_MESSAGES_PER_ANSWER),
  };
}
