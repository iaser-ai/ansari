// The Google role line (#466, spec section 6, O7). For each Google token whose
// signature, issuer, audience and age verify, apps/auth logs one line holding
// only the client header and the role of `aud` and of `azp`. It records what
// Google really sends on each platform (Google does not promise `azp` on every
// token) without the token leaving the request, and it stays after the O7
// record: it is the only signal if a platform starts omitting `azp`, which the
// strict rule would then refuse. It never holds the token, the nonce, `sub`,
// the email, a name or a client id value.
import { CLIENT_HEADER, parseClientId } from '@ansari/types/attribution';

import type { ClientRole, GoogleConfig } from './config';

export type ClaimRole = ClientRole | 'not ours' | 'absent';

export type RoleLine = {
  /** The parsed `X-Ansari-Client` (a known-shape id or `invalid`), or `absent`. */
  client: string;
  aud: ClaimRole;
  azp: ClaimRole;
};

export const ROLE_LINE_PREFIX = '[social] google-token-roles';

function roleOf(value: unknown, roles: GoogleConfig['roles']): ClaimRole {
  if (value === undefined || value === null) return 'absent';
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0) return 'absent';
  for (const v of values) {
    const role = typeof v === 'string' ? roles.get(v) : undefined;
    if (role) return role;
  }
  return 'not ours';
}

export function roleLine(headers: Headers | undefined, claims: { aud?: unknown; azp?: unknown }, google: GoogleConfig): RoleLine {
  return {
    client: parseClientId(headers?.get(CLIENT_HEADER) ?? null, null).clientId ?? 'absent',
    aud: roleOf(claims.aud, google.roles),
    azp: roleOf(claims.azp, google.roles),
  };
}

/** The one log line, at info level. */
export function logRoleLine(line: RoleLine, write: (message: string) => void = console.info): void {
  write(`${ROLE_LINE_PREFIX} ${JSON.stringify(line)}`);
}
