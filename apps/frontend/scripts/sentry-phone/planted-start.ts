// For check-sentry-phone.mjs only (#534). It is put into a throwaway copy of
// the app, never into the app: what a launch is asked for, read as the app
// starts, and a log of the steps of the start for the script to read.
import { type Directory, File, Paths } from 'expo-file-system';
import * as Updates from 'expo-updates';

import { reportCaught } from '@/lib/sentry/report';

const file = new File(Paths.document, 'planted-words');
const words = file.exists ? file.textSync().trim().split(' ') : [];

export const has = (word: string) => words.includes(word);
export const value = (name: string) => words.find((word) => word.startsWith(`${name}=`))?.slice(name.length + 1);
export const log = (line: string) => new File(Paths.document, 'planted-log').writeSync(`${line}\n`, { append: true });
/** Where the script says which failures it wants. */
export const planServer = () => `http://127.0.0.1:${value('plan') ?? '__PLAN_PORT__'}`;

/** In the middle of a deletion: one thing is gone, and the script ends the app now. */
export function cut(folder: File | Directory): never {
  if ('list' in folder) folder.list()[0].delete();
  log(`cut in ${folder.name}`);
  for (;;);
}

/** Every switch the other way round, or the one that `on=` names: what is off is on. */
export const turned = (switches: Record<string, boolean | number>) =>
  Object.fromEntries(
    Object.entries(switches)
      .filter(([name]) => has('on') || value('on') === name)
      .map(([name, off]) => [name, typeof off === 'boolean' ? !off : name === 'maxBreadcrumbs' ? 100 : 1]),
  );

/** Which bundle this is, and right after the start of Sentry an error, when the native half cannot be up yet. */
export function early(): void {
  const { channel, isEnabled, updateId, isEmbeddedLaunch } = Updates;
  new File(Paths.document, 'planted-bundle').writeSync(JSON.stringify({ dev: __DEV__, channel, isEnabled, updateId, isEmbeddedLaunch }));
  if (!has('early')) return;
  log('early error');
  reportCaught(Object.assign(new RangeError('early'), { code: 'EARLY' }));
}
