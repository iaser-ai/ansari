/**
 * Loads a provider's script on the web, once per page (#466). Only the
 * `.web` provider files import this, and only when the sign-in sheet opens:
 * nothing is requested from a provider before that.
 *
 * A failed load (offline, blocked by an extension) rejects, removes its tag
 * and forgets the attempt, so the next time the sheet opens it is tried again.
 */
const loads = new Map<string, Promise<void>>();

export function loadScript(src: string): Promise<void> {
  const known = loads.get(src);
  if (known) return known;
  const load = new Promise<void>((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('no document'));
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error('script failed to load'));
    };
    document.head.appendChild(script);
  });
  load.catch(() => loads.delete(src));
  loads.set(src, load);
  return load;
}
