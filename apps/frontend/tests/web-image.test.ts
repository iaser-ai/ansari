import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * The web image's build arguments (#466). Only declared ARGs reach the build.
 * The web image takes the two URLs and the two web sign-in ids, and never the
 * two iOS-only variables: app.config.ts fails any export given the Google iOS
 * client id without EXPO_PUBLIC_APPLE_SIGN_IN=true (Guideline 4.8), so a web
 * service that also held the iOS values would otherwise fail its build.
 */
const dockerfile = readFileSync(join(resolve(__dirname, '..'), 'Dockerfile.web'), 'utf8');

const declared = (text: string) =>
  [...text.matchAll(/^\s*ARG\s+([A-Z0-9_]+)/gm)].map((m) => m[1]).filter((name) => name?.startsWith('EXPO_PUBLIC_'));

describe('Dockerfile.web', () => {
  it('declares exactly the web variables', () => {
    expect(declared(dockerfile)).toEqual([
      'EXPO_PUBLIC_API_URL',
      'EXPO_PUBLIC_AUTH_URL',
      'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID',
      'EXPO_PUBLIC_APPLE_SERVICES_ID',
    ]);
  });

  it('the check reads ARG lines only: a comment naming a variable is not one', () => {
    expect(declared('# ARG EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID\nARG EXPO_PUBLIC_X')).toEqual(['EXPO_PUBLIC_X']);
  });
});

describe('Caddyfile', () => {
  const caddyfile = readFileSync(join(resolve(__dirname, '..'), 'Caddyfile'), 'utf8');

  it('keeps shared conversations out of search results (#319), and nothing else of the app', () => {
    const noindex = [...caddyfile.matchAll(/^\theader (.*X-Robots-Tag.*)$/gm)].map((m) => m[1]);
    expect(noindex).toEqual(['/share/* X-Robots-Tag "noindex"']);
  });
});
