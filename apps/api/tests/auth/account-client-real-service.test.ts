import { describe, it, expect, beforeAll, afterAll } from 'vitest';

/**
 * apps/api's account client against the real apps/auth (#466 phase 1): apps/auth
 * now answers only the exact spellings of its account endpoints, so the paths
 * this client builds must be those spellings. The stubbed client test pins what
 * is sent; this one shows the real service answers it.
 */

import { deleteAuthUser, getAuthAccount } from '@/lib/auth-service/client';
import { startAuth, type AuthService } from './helpers';
import { signUpTokens } from '../../../auth/tests/helpers/service';

let service: AuthService;
let n = 0;
const nextEmail = () => `account-client-${++n}@real-service.test`;

beforeAll(async () => {
  service = await startAuth();
});

afterAll(async () => {
  await service.close();
});

describe('the account client against the running apps/auth', () => {
  it('getAuthAccount reads the caller’s own account', async () => {
    const email = nextEmail();
    const user = await signUpTokens(service, email);
    const account = await getAuthAccount(user.id, user.jwt);
    expect(account).toMatchObject({ id: user.id, email, role: 'user', banned: false });
  });

  it('deleteAuthUser deletes the caller, and a second call still succeeds', async () => {
    const user = await signUpTokens(service, nextEmail());
    await deleteAuthUser(user.id, user.jwt);
    const { rows } = await service.client.query('select id from auth.users where id = $1', [user.id]);
    expect(rows).toEqual([]);
    await expect(deleteAuthUser(user.id, user.jwt)).resolves.toBeUndefined();
  });
});
