// Evidence harness: the same for both revisions, never committed to a merging branch.
const g = globalThis as any;
g.__airmode ??= String('@@AIRMODE@@');
export const MODE: string = g.__airmode;
Math.random = () => 0.42;
g.__t0 ??= Date.now();
export const say = (e: string) => {
  void fetch('http://localhost:4731/__log', { method: 'POST', body: JSON.stringify({ t: Date.now() - g.__t0, e }) }).catch(() => undefined);
};
export const shared: { onArrival?: () => void } = (g.__airshared ??= {});
say('mode ' + MODE);
