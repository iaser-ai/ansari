import { useSyncExternalStore } from 'react';

/**
 * Whether an answer is being written right now (#499): the chat screen
 * publishes its own send state here. The language selector reads it,
 * because a switch that reloads the app would cut the answer; the share
 * sheet reads it, because a link made now would hold half of one (#319).
 * Both are refused while this is true.
 */
let streaming = false;
const listeners = new Set<() => void>();

export function setAnswerStreaming(next: boolean): void {
  if (next === streaming) return;
  streaming = next;
  for (const listener of listeners) listener();
}

/**
 * Whether the chat screen's answer is still being written, as the reader
 * sees it (#499, stage 2 re-run finding c): the request is in flight, OR
 * its text is not all on the page yet. The second matters because the
 * request settles when the last chunk ARRIVES, while the paced reveal
 * (`hooks/useRevealedText.ts`) is still writing the rest out; a switch in
 * that tail would restart the app over an answer visibly mid-sentence.
 */
export function answerBusy(pending: boolean, streamingText: string, revealedText: string): boolean {
  return pending || revealedText.length < streamingText.length;
}

export function isAnswerStreaming(): boolean {
  return streaming;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export function useAnswerStreaming(): boolean {
  return useSyncExternalStore(subscribe, isAnswerStreaming, isAnswerStreaming);
}
