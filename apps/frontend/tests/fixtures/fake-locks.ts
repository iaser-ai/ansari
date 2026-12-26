/**
 * The browser's Web Locks for tests (jsdom has none): one name, first come first
 * served, shared by every copy of the app a test loads.
 */
interface Waiting {
  mode: 'exclusive' | 'shared';
  grant: () => void;
}

export function createFakeLocks() {
  let queue: Waiting[] = [];
  let held: Waiting[] = [];
  const next = () => {
    while (queue.length > 0) {
      const first = queue[0]!;
      const free = held.length === 0 || (first.mode === 'shared' && held.every((one) => one.mode === 'shared'));
      if (!free) return;
      queue = queue.slice(1);
      held.push(first);
      first.grant();
    }
  };
  return {
    request<T>(_name: string, options: { mode?: Waiting['mode']; signal?: AbortSignal }, work: () => Promise<T>) {
      return new Promise<T>((resolve, reject) => {
        const own: Waiting = {
          mode: options.mode ?? 'exclusive',
          grant: () => {
            void Promise.resolve()
              .then(work)
              .then(resolve, reject)
              .finally(() => {
                held = held.filter((one) => one !== own);
                next();
              });
          },
        };
        // As in a browser: it ends a wait, and never a lock that was given.
        options.signal?.addEventListener('abort', () => {
          if (!queue.includes(own)) return;
          queue = queue.filter((one) => one !== own);
          reject(new DOMException('aborted', 'AbortError'));
          next();
        });
        queue.push(own);
        next();
      });
    },
    held: () => held.length,
    waiting: () => queue.length,
  };
}
