/**
 * One system account per API client (#441, Amendment A2): the derivation, its
 * one exception, and the proof that no client id can resolve to a non-client
 * system account. First-use creation and its race are in
 * contract/api-key.test.ts, against the real database.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { API_CLIENT_ID_RESERVED, isApiClientId } from '@ansari/types/attribution';
import {
  CLIENT_ACCOUNT_EXCEPTIONS,
  CLIENT_SYSTEM_EMAIL_PREFIX,
  CLIENT_SYSTEM_KEY_PREFIX,
  SYSTEM_ACCOUNTS,
  SYSTEM_EMAIL_DOMAIN,
  clientSystemAccount,
  isSystemAddress,
  registryAccount,
  type SystemKey,
} from '@/lib/auth/system-accounts';

const registryKeys = Object.keys(SYSTEM_ACCOUNTS) as SystemKey[];

describe('the derivation', () => {
  it.each([['muslimpedia'], ['leaderboard-islamicmmlu'], ['partner.a_b-2'], ['9lives'], ['a'.repeat(64)]])(
    '%s → client:<id>, client-<id>@system.ansari.chat, source <id>',
    (id) => {
      expect(clientSystemAccount(id)).toStrictEqual({
        systemKey: `client:${id}`,
        email: `client-${id}@system.ansari.chat`,
        firstName: 'API Client',
        lastName: id,
        source: id,
      });
      expect(isSystemAddress(clientSystemAccount(id).email)).toBe(true);
    }
  );

  it('the one exception: client id leaderboard is the existing leaderboard account', () => {
    expect(CLIENT_ACCOUNT_EXCEPTIONS).toStrictEqual({ leaderboard: 'leaderboard' });
    expect(clientSystemAccount('leaderboard')).toStrictEqual({
      systemKey: 'leaderboard',
      email: 'leaderboard@system.ansari.chat',
      firstName: 'Leaderboard',
      lastName: 'System User',
      source: 'leaderboard',
    });
    expect(clientSystemAccount('leaderboard')).toStrictEqual(registryAccount('leaderboard'));
    // A near-miss of the exception is an ordinary client with its own account.
    expect(clientSystemAccount('leaderboard-x').systemKey).toBe('client:leaderboard-x');
    expect(clientSystemAccount('leaderboards').systemKey).toBe('client:leaderboards');
  });

  it('a 64-character id gives a 71-character local part; the address is an identifier and nothing mails it', () => {
    const { email } = clientSystemAccount('a'.repeat(64));
    expect(email.slice(0, email.indexOf('@'))).toHaveLength(71);
    expect(email.endsWith(SYSTEM_EMAIL_DOMAIN)).toBe(true);
  });
});

describe('only a valid client id is ever turned into an account', () => {
  it.each([
    ...API_CLIENT_ID_RESERVED.map((id) => [id]),
    ['ansari-mcp'],
    ['ansari-mcp-production'],
    ['askansari-web'],
    ['client:leaderboard'],
    ['Leaderboard'],
    ['a'.repeat(65)],
    ['a b'],
    ['a@b'],
    ['../x'],
    [''],
  ])('%j throws', (id) => {
    expect(isApiClientId(id)).toBe(false);
    expect(() => clientSystemAccount(id)).toThrow('not an API client id');
  });

  it('ai-skill, the non-client system account, is refused before any lookup', () => {
    expect(() => clientSystemAccount('ai-skill')).toThrow();
  });
});

describe('no client id can resolve to a non-client system account', () => {
  it('no registry key or address sits inside the client namespace', () => {
    for (const key of registryKeys) {
      expect(key.startsWith(CLIENT_SYSTEM_KEY_PREFIX)).toBe(false);
      expect(key.includes(':')).toBe(false);
      expect(SYSTEM_ACCOUNTS[key].email.startsWith(CLIENT_SYSTEM_EMAIL_PREFIX)).toBe(false);
    }
  });

  it('a client id cannot contain the namespace separator, so a derived key is never a registry key and two ids never share one', () => {
    expect(CLIENT_SYSTEM_KEY_PREFIX).toBe('client:');
    for (const id of ['a:b', ':', 'client:', 'x:y']) expect(isApiClientId(id)).toBe(false);
    // A generated set of valid ids, the registry keys and reserved words among the candidates.
    const alphabet = ['a', 'k', 'z', '0', '9', '.', '_', '-'];
    const candidates = new Set<string>([...registryKeys, ...API_CLIENT_ID_RESERVED, 'leaderboard', 'client', 'client-leaderboard']);
    for (const a of alphabet) for (const b of alphabet) for (const c of alphabet) candidates.add(`${a}${b}${c}`);
    const ids = [...candidates].filter(isApiClientId);
    expect(ids.length).toBeGreaterThan(200);
    const accounts = ids.map(clientSystemAccount);
    expect(new Set(accounts.map((a) => a.systemKey)).size).toBe(ids.length);
    expect(new Set(accounts.map((a) => a.email)).size).toBe(ids.length);
    const nonClient = registryKeys.filter((key) => !SYSTEM_ACCOUNTS[key].client);
    expect(nonClient).toContain('ai-skill');
    for (const account of accounts) {
      expect(nonClient as string[]).not.toContain(account.systemKey);
      expect(nonClient.map((key) => SYSTEM_ACCOUNTS[key].email) as string[]).not.toContain(account.email);
    }
  });

  it('the exception table names only registry accounts marked as a client\'s, under ids that pass the rule', () => {
    for (const [clientId, key] of Object.entries(CLIENT_ACCOUNT_EXCEPTIONS)) {
      expect(isApiClientId(clientId)).toBe(true);
      expect(SYSTEM_ACCOUNTS[key].client).toBe(true);
    }
    expect(Object.values(CLIENT_ACCOUNT_EXCEPTIONS)).not.toContain('ai-skill');
    expect(SYSTEM_ACCOUNTS['ai-skill'].client).toBe(false);
    expect(registryKeys.filter((key) => SYSTEM_ACCOUNTS[key].client)).toEqual(['leaderboard']);
  });
});

/**
 * apps/api is not written in leaderboard terms (owner, 2026-12-01). The word
 * may appear only where it names the leaderboard CLIENT's retained system
 * account: its registry entry, and the schema comment on `system_key`.
 * A verification pattern is code: the scan is negative-tested below, and it
 * reports counts.
 */
describe('apps/api source does not speak of the leaderboard', () => {
  const ROOT = path.resolve(__dirname, '..');
  const ALLOWED: Record<string, number> = {
    'lib/auth/system-accounts.ts': 8,
    'db/schema/users.ts': 1,
  };

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
    });
  }

  const hitsIn = (text: string) => (text.match(/leaderboard/gi) ?? []).length;

  it('the counter finds the word in any case and inside identifiers, and not in near-misses', () => {
    expect(hitsIn("const SOURCE_TAG = 'leaderboard'; // Leaderboard\nisLeaderboardClientId LEADERBOARD_KEY")).toBe(4);
    expect(hitsIn('leader board, leaderboar, scoreboard')).toBe(0);
  });

  it('src, lib and db: the word appears only in the allowed files, exactly as often as recorded', () => {
    const files = ['src', 'lib', 'db'].flatMap((dir) => walk(path.join(ROOT, dir)));
    expect(files.length).toBeGreaterThan(80);
    const found: Record<string, number> = {};
    for (const file of files) {
      const n = hitsIn(readFileSync(file, 'utf8'));
      if (n > 0) found[path.relative(ROOT, file)] = n;
    }
    expect(found).toEqual(ALLOWED);
  });
});
