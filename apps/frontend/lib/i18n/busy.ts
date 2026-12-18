import { useSyncExternalStore } from 'react';

/**
 * Whether an answer is being written right now (#499): the chat screen
 * publishes its own send state here, and the language selector reads it.
 * A switch that reloads the app would cut the answer, so it is refused
 * while this is true.
 */
let streaming = false;
const listeners = new Set<() => void>();

export function setAnswerStreaming(next: boolean): void {
  if (next === streaming) return;
  streaming = next;
  for (const listener of listeners) listener();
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
