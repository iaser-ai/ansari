import { TERMS } from '@/constants/legal';
import { apiFetch } from '@/lib/api/http';
import { termsAcceptanceSchema, type WireTermsAcceptance } from '@/lib/api/wire-schemas';
import { clientId } from '@/lib/auth/client-id';
import type { Holder } from '@/lib/auth/jwt-sub';
import { ApiError } from '@/vendor/api-client-react/custom-fetch';

/**
 * Agreement to the terms (#484): `GET` and `POST /api/v2/terms/acceptance`,
 * for the signed-in account, guests included.
 *
 * Both take the caller's signal and give up after ten seconds, and so does one
 * "I agree" as a whole. The transport has no limit of its own.
 *
 * `holder` is whose agreement it is: neither is sent as anybody else (#535).
 */

const PATH = '/api/v2/terms/acceptance';

export const TERMS_REQUEST_LIMIT_MS = 10_000;

/**
 * Runs `work`, rejecting at the limit or when `outer` aborts, whichever comes
 * first. It races the work rather than relying on the abort, because the token
 * refresh inside `apiFetch` cannot be aborted. The signal `work` is given is
 * aborted too, so a refresh that answers later sends nothing.
 */
function limited<T>(outer: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const inner = new AbortController();
    const settle = () => {
      clearTimeout(timer);
      outer.removeEventListener('abort', onOuterAbort);
    };
    const stop = (reason: string) => {
      settle();
      reject(new Error(reason));
      inner.abort();
    };
    const onOuterAbort = () => stop('terms-request:abandoned');
    const timer = setTimeout(() => stop('terms-request:timeout'), TERMS_REQUEST_LIMIT_MS);
    if (outer.aborted) {
      onOuterAbort();
      return;
    }
    outer.addEventListener('abort', onOuterAbort);
    // Both outcomes are handled here, so work abandoned at the limit never
    // surfaces as an unhandled rejection.
    work(inner.signal).then(
      (value) => {
        settle();
        resolve(value);
      },
      (error: unknown) => {
        settle();
        reject(error);
      },
    );
  });
}

/** Which version is current, and whether this account has agreed to it. */
export function fetchTermsStatus(signal: AbortSignal, holder?: Holder): Promise<WireTermsAcceptance> {
  return limited(signal, async (inner) =>
    termsAcceptanceSchema.parse(await apiFetch<unknown>(PATH, { signal: inner, holder })),
  );
}

/**
 * Records agreement. `version` is the one this build displays: the server
 * checks it (409 when it is not the current one) and stores its own. This is
 * the only `apps/api` request that names the client; on the others the header
 * would change the attribution stored with threads and messages.
 */
export function acceptTerms(
  version: string,
  signal: AbortSignal,
  holder?: Holder,
): Promise<WireTermsAcceptance> {
  return limited(signal, async (inner) =>
    termsAcceptanceSchema.parse(
      await apiFetch<unknown>(PATH, {
        method: 'POST',
        headers: { 'X-Ansari-Client': clientId() },
        body: JSON.stringify({ version }),
        signal: inner,
        holder,
      }),
    ),
  );
}

/** Whether this build carries terms the account still has to agree to. */
export const owesAgreement = (status: WireTermsAcceptance): boolean =>
  !status.accepted && status.current_version === TERMS.effectiveDate;

/**
 * One "I agree". `settled` when there is nothing more to ask: it is recorded, or
 * the server's terms are not the ones this build carries. `status` is the
 * server's own answer, when it gave one. Over in ten seconds, both requests
 * together. Never rejects.
 */
export async function recordAgreement(signal: AbortSignal, holder?: Holder): Promise<Recorded> {
  try {
    return await limited(signal, (inner) => tryToRecord(inner, holder));
  } catch {
    return { settled: false };
  }
}

interface Recorded {
  settled: boolean;
  status?: WireTermsAcceptance;
}

async function tryToRecord(signal: AbortSignal, holder?: Holder): Promise<Recorded> {
  try {
    const status = await acceptTerms(TERMS.effectiveDate, signal, holder);
    return status.accepted ? { settled: true, status } : { settled: false };
  } catch (error) {
    if (signal.aborted || !(error instanceof ApiError && error.status === 409)) return { settled: false };
  }
  // The terms changed on the server: does this build carry the new ones?
  try {
    const status = await fetchTermsStatus(signal, holder);
    return { settled: !owesAgreement(status), status };
  } catch {
    return { settled: false };
  }
}
