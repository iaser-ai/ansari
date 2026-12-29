import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { framesOf, losesName, safeName } from './fields';
import names from './names.json';

const FRAMES = '\n    at run (a.js:1:2)\n    at next (b.js:3:4)';
const error = (message: string, stack: string) => ({ message, stack });

describe('framesOf', () => {
  it.each([
    ['one line', error('boom', `TypeError: boom${FRAMES}`)],
    ['a message with lines like frames', error('boom\n    at secret (x.js:1:1)', `Error: boom\n    at secret (x.js:1:1)${FRAMES}`)],
    ['no message', error('', `Error${FRAMES}`)],
    ['no name', error('boom', `boom${FRAMES}`)],
    ['no name, and a message that begins like a frame', error('run@https://x/y\n    at secret (x.js:1:1)', `run@https://x/y\n    at secret (x.js:1:1)${FRAMES}`)],
    ['a message that is also a part of the name', error('r', `TypeError: r${FRAMES}`)],
  ])('Chrome and Hermes: %s', (_label, one) => expect(framesOf(one)).toBe(FRAMES));

  it.each(['run@https://x/a.js:1:2\nnext@https://x/a.js:3:4', 'forEach@[native code]\nrun@https://x/a.js:1:2', '@https://x/a.js:1:2'])(
    'Safari and Firefox: %j is all frames',
    (stack) => expect(framesOf(error('boom', stack))).toBe(stack),
  );

  it('Safari and Firefox: a message that is also the end of the first line takes nothing away', () => {
    const stack = 'run@https://x/a.js:1:2\nnext@https://x/a.js:3:4';
    expect(framesOf(error('2', stack))).toBe(stack);
  });

  it.each([
    ['a message changed after the error was made', error('new', `Error: old\n    at secret (x.js:1:1)${FRAMES}`)],
    ['a message removed afterwards', error('', `Error: old\n    at secret (x.js:1:1)${FRAMES}`)],
    ['a message cut short afterwards', error('old', `Error: old text\n    at secret (x.js:1:1)${FRAMES}`)],
    ['a message that starts with an address', error('new', `reader@example.org\n    at secret (x.js:1:1)`)],
    ['a message like a frame, changed afterwards', error('new', `run@https://x/y\n    at secret (x.js:1:1)${FRAMES}`)],
    ['a message like a frame, with no name and no frames', error('run@https://x/y', 'run@https://x/y')],
    ['a message found only further down', error('run', `Error: old text\n    at run (x.js:1:1)`)],
    ['no stack', { message: 'boom' }],
    ['not an error', 'text'],
  ])('gives nothing for %s', (_label, one) => expect(framesOf(one)).toBe(''));

  it('reads a real error of this engine', () => {
    const real = new Error('first\n    at secret (x.js:1:1)');
    expect(framesOf(real)).toContain('fields.test.ts');
    expect(framesOf(real)).not.toContain('secret');
  });
});

describe('the names of our own errors', () => {
  const ROOT = fileURLToPath(new URL('../..', import.meta.url));
  const NAMED = /\bname = ['"](\w+(?:Error|Exception))['"]/g;
  const own = ['app', 'components', 'constants', 'hooks', 'lib', 'vendor'].flatMap((dir) =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .flatMap((file) => [...readFileSync(join(ROOT, dir, file), 'utf8').matchAll(NAMED)].map((match) => match[1])),
  );

  // This finds the classes in these folders of apps/frontend that assign
  // `name = '…'`, and no others. One that is missing from names.json
  // is reported as `Error`.
  it('are all on the list', () => {
    expect(own).toEqual(expect.arrayContaining(['ApiError', 'ChatStreamError', 'ShareNotFoundError']));
    expect(own.filter((name) => safeName(name) !== name)).toEqual([]);
  });
});

describe('the list of names', () => {
  const all = names.flatMap((group) => group.names);

  it('has each name once, and each group says where it is from', () => {
    expect(all.length).toBeGreaterThan(60);
    expect(all.filter((name, index) => all.indexOf(name) !== index)).toEqual([]);
    expect(names.filter(({ origin, source }) => !origin || !source)).toEqual([]);
  });

  it('holds only names of classes', () => {
    expect(all.filter((name) => !/^[A-Z][A-Za-z]*$/.test(name))).toEqual([]);
  });

  // A native crash is not scrubbed here, so a name that only it can have would let through nothing but a guess.
  it.each(['SIGSEGV', 'EXC_BAD_ACCESS', 'C++ Exception', 'NSInvalidArgumentException', 'NullPointerException', 'WindowManager$BadTokenException'])(
    'does not hold %s, a name of native crashes',
    (name) => expect(losesName(name)).toBe(true),
  );

  it.each([['MarkerError', true], ['', false], [undefined, false], [7, false], ['TypeError', false]])('%j loses its name: %s', (name, expected) =>
    expect(losesName(name)).toBe(expected),
  );
});
