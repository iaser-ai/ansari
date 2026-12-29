import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ROUTES, routePattern } from './route';

const APP = resolve(__dirname, '../../app');

/** The route of each screen file under `app/`, as expo-router names it. */
function screens(dir = APP, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return screens(join(dir, entry.name), `${prefix}/${entry.name}`);
    const name = entry.name.replace(/\.tsx?$/, '');
    // Layouts are not pages; `+not-found` is what `unknown` stands for.
    if (name === '_layout' || name.startsWith('+')) return [];
    return [name === 'index' ? prefix || '/' : `${prefix}/${name}`];
  });
}

describe('the route list', () => {
  it('has exactly the screens of the app: a new screen needs an entry', () => {
    expect([...ROUTES].sort()).toEqual(screens().sort());
  });
});

describe('routePattern', () => {
  it.each([
    ['/', '/'],
    ['/about', '/about'],
    ['/about/', '/about'],
    ['/share/d4757c81-660b-47f1-b178-095492dc2920', '/share/[id]'],
    ['/chat/d4757c81-660b-47f1-b178-095492dc2920', '/chat/[id]'],
    ['/auth/apple', 'unknown'],
    ['/auth/apple/', 'unknown'],
    ['/share', 'unknown'],
    ['/share/a/b', 'unknown'],
    ['/what is zakat', 'unknown'],
  ])('%s is %s', (path, pattern) => {
    expect(routePattern(path)).toBe(pattern);
  });
});
