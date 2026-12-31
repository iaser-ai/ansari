import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Only "I agree" makes a guest (#484). `loginAsGuest` is the one path that signs
 * a guest up, so it is named in the guest hook, which has it, in the session
 * provider, which hands it on, and in the agreement step, whose visitor's card
 * calls it once.
 */
const ROOT = path.join(__dirname, '..');

const sources = ['app', 'components', 'hooks', 'lib', 'constants'].flatMap((folder) =>
  readdirSync(path.join(ROOT, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => path.join(folder, file)),
);
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
/** Named in code; a comment may speak of it. */
const names = (source: string) =>
  /\bloginAsGuest\b/.test(source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''));
const callsIt = (source: string) => source.match(/\bloginAsGuest\s*(?:\?\.)?\(/g)?.length ?? 0;

describe('who makes a guest', () => {
  it('the scan reads the app', () => {
    expect(sources.length).toBeGreaterThan(150);
    expect(sources).toContain(path.join('app', 'index.tsx'));
  });

  it('the agreement step, once, and nobody else', () => {
    expect(sources.filter((file) => names(read(file))).sort()).toEqual(
      [
        path.join('components', 'TermsStep.tsx'),
        path.join('lib', 'auth', 'context.tsx'),
        path.join('lib', 'auth', 'useGuestSession.ts'),
      ].sort(),
    );
    expect(callsIt(read(path.join('lib', 'auth', 'context.tsx')))).toBe(0);
    expect(callsIt(read(path.join('lib', 'auth', 'useGuestSession.ts')))).toBe(0);
    expect(callsIt(read(path.join('components', 'TermsStep.tsx')))).toBe(1);
  });

  it('the scan can fail (planted: the home screen making one; a near-miss it leaves alone)', () => {
    expect(names('const { loginAsGuest } = useAuth();')).toBe(true);
    expect(callsIt('await loginAsGuest();\nvoid auth.loginAsGuest?.();')).toBe(2);
    expect(names('await resumeGuest(); loginAsGuests();')).toBe(false);
    expect(names('/** See `loginAsGuest`. */\n  // loginAsGuest()')).toBe(false);
  });
});
