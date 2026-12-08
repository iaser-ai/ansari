// S10's configuration (#466): all three or none, the key read and self-tested
// once, and at most one warning that names the variables at fault, never a
// value. Also the redirect path both sides share.
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { APPLE_WEB_REDIRECT_PATH } from '../src/apple/client';
import { resolveAppleRevocation, REVOCATION_FIRST_BUNDLE_WARNING, REVOCATION_WARNING_PREFIX } from '../src/apple/revocation-config';

const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const sec1 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'sec1', format: 'pem' }).toString();

const GOOD = {
  APPLE_TEAM_ID: 'TEAM123456',
  APPLE_KEY_ID: 'KEY1234567',
  APPLE_PRIVATE_KEY: p256,
  APPLE_CLIENT_ID: 'chat.ansari.web',
  APPLE_APP_BUNDLE_IDENTIFIER: ['chat.ansari.app'],
};
const NONE = { ...GOOD, APPLE_TEAM_ID: undefined, APPLE_KEY_ID: undefined, APPLE_PRIVATE_KEY: undefined };

/** The body lines of a PEM: what must never be printed. */
const keyBody = (pem: string) => pem.split('\n').filter((l) => l && !l.startsWith('-----'));

function resolve(env: Partial<typeof GOOD> & Record<string, unknown>) {
  const warnings: string[] = [];
  const config = resolveAppleRevocation({ ...GOOD, ...env } as typeof GOOD, (m) => warnings.push(m));
  return { config, warnings };
}

describe('resolveAppleRevocation', () => {
  it('none set: off, and silent', () => {
    expect(resolve(NONE)).toEqual({ config: null, warnings: [] });
  });

  it('all three valid with Apple sign-in configured: on, with the parsed key and both client ids', () => {
    const { config, warnings } = resolve({});
    expect(warnings).toEqual([]);
    expect(config).toMatchObject({ teamId: 'TEAM123456', keyId: 'KEY1234567', bundleIds: ['chat.ansari.app'], servicesId: 'chat.ansari.web' });
    expect(config?.privateKey.asymmetricKeyType).toBe('ec');
  });

  it('two bundle ids: on, and one warning that iPhone revocation uses only the first, naming no id', () => {
    const { config, warnings } = resolve({ APPLE_APP_BUNDLE_IDENTIFIER: ['chat.ansari.app', 'chat.ansari.other'] });
    expect(config?.bundleIds).toEqual(['chat.ansari.app', 'chat.ansari.other']);
    expect(warnings).toEqual([REVOCATION_FIRST_BUNDLE_WARNING]);
    expect(warnings.join(' ')).not.toContain('chat.ansari');
  });

  it('accepts the key with literal \\n line breaks and surrounding space', () => {
    expect(resolve({ APPLE_PRIVATE_KEY: `  ${p256.replace(/\n/g, '\\n')}  ` }).config).not.toBeNull();
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['only the team id', { ...NONE, APPLE_TEAM_ID: 'TEAM123456' }, 'APPLE_KEY_ID, APPLE_PRIVATE_KEY'],
    ['two of three', { APPLE_PRIVATE_KEY: undefined }, 'APPLE_PRIVATE_KEY'],
    ['a malformed key', { APPLE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\nnot-base64\n-----END PRIVATE KEY-----' }, 'APPLE_PRIVATE_KEY'],
    ['a key on the wrong curve (P-384)', { APPLE_PRIVATE_KEY: p384 }, 'APPLE_PRIVATE_KEY'],
    ['an RSA key', { APPLE_PRIVATE_KEY: rsa }, 'APPLE_PRIVATE_KEY'],
    ['a SEC1 key, not PKCS#8', { APPLE_PRIVATE_KEY: sec1 }, 'APPLE_PRIVATE_KEY'],
    ['a bad team id', { APPLE_TEAM_ID: 'team-1' }, 'APPLE_TEAM_ID'],
    ['a bad key id', { APPLE_KEY_ID: 'KEY123456789' }, 'APPLE_KEY_ID'],
    ['a blank team id with nothing else', { ...NONE, APPLE_TEAM_ID: '' }, 'APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY'],
    ['all three whitespace', { APPLE_TEAM_ID: '  ', APPLE_KEY_ID: ' ', APPLE_PRIVATE_KEY: '\n' }, 'APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY'],
    ['a blank key', { APPLE_PRIVATE_KEY: '' }, 'APPLE_PRIVATE_KEY'],
    ['Apple sign-in unconfigured', { APPLE_CLIENT_ID: undefined, APPLE_APP_BUNDLE_IDENTIFIER: [] }, 'APPLE_CLIENT_ID or APPLE_APP_BUNDLE_IDENTIFIER'],
  ])('%s: off, and one warning naming only the variables', (_label, env, named) => {
    const { config, warnings } = resolve(env);
    expect(config).toBeNull();
    expect(warnings).toEqual([`${REVOCATION_WARNING_PREFIX} ${named}`]);
    const out = warnings.join('\n');
    for (const line of [...keyBody(p256), ...keyBody(p384), ...keyBody(rsa), ...keyBody(sec1)]) expect(out).not.toContain(line);
    expect(out).not.toMatch(/TEAM123456|KEY1234567|team-1|not-base64/);
  });
});

describe('the web redirect path', () => {
  it('apps/frontend and apps/auth hold the same string', () => {
    const web = readFileSync(fileURLToPath(new URL('../../frontend/lib/auth/apple-web.ts', import.meta.url)), 'utf8');
    const match = /export const APPLE_WEB_REDIRECT_PATH = '([^']+)';/.exec(web);
    expect(match?.[1]).toBe(APPLE_WEB_REDIRECT_PATH);
    expect(APPLE_WEB_REDIRECT_PATH).toBe('/auth/apple');
  });
});
