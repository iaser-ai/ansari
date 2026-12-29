import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { fetchTermsStatus, owesAgreement, recordAgreement } from '@/lib/api/terms';
import type { WireTermsAcceptance } from '@/lib/api/wire-schemas';
import type { Holder } from '@/lib/auth/jwt-sub';

/** After this many failed tries the step closes: our failure locks nobody out. */
export const MAX_FAILURES = 2;

let mounts = 0;

/**
 * Whether the signed-in account must be asked to agree to the terms, and what
 * "I agree" does (#484).
 *
 * Mount it once per account, keyed on the session token, which a token refresh
 * does not change. Unmounting aborts what is in flight, so an answer for one
 * account never reaches the next.
 *
 * `onGaveUp` runs when a second failed try closes the step. The next status
 * read that answers opens it again. `initial` is an answer the server has
 * already given for this account, so it is not asked for again. `holder` is the
 * account as it is now: both requests are for it alone (#535).
 */
export function useTermsStep({
  onGaveUp,
  initial,
  holder,
}: {
  onGaveUp: () => void;
  holder?: Holder;
  initial?: WireTermsAcceptance;
}): {
  /** The server's last answer. */
  status: WireTermsAcceptance | undefined;
  /** Asked for at once: not agreed, and not closed by two failed tries. */
  needed: boolean;
  busy: boolean;
  failed: boolean;
  /** Answers whether there is nothing more to ask. */
  agree: () => Promise<boolean>;
  /** Reads the status, joining a read in flight. Answers whether one is known. */
  read: () => Promise<boolean>;
  /** The next question starts with no failed try. */
  forgetFailures: () => void;
} {
  const queryClient = useQueryClient();
  // Fresh for each mount, so no account reads another's answer. Not the account
  // itself: its session token must never be in the cache, and its id comes from a
  // token that may be unreadable, which would give two accounts the same key.
  const [queryKey] = useState(() => ['terms-acceptance', ++mounts]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** The answer the step was closed on, new each time a last try fails. */
  const [closedOn, setClosedOn] = useState<{ status?: WireTermsAcceptance } | null>(null);
  /** The try in progress. */
  const attempt = useRef<AbortController | null>(null);
  const failures = useRef(0);

  const { data, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchTermsStatus(signal, holder),
    initialData: initial,
    // Asked again only by the effect below.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // Each answer is a new object, so `closedOn` tells a new "not accepted"
    // from the one the step was closed on.
    structuralSharing: false,
  });

  const onReturnToFront = useEffectEvent(() => {
    if (data?.accepted || attempt.current) return;
    void refetch({ cancelRefetch: false });
  });
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') onReturnToFront();
    });
    return () => subscription.remove();
  }, []);

  useEffect(
    () => () => {
      attempt.current?.abort();
      attempt.current = null;
    },
    [],
  );

  // Told from an effect, so a try that failed because the session died says
  // nothing: the sign-out unmounts this in the same update.
  const tellGaveUp = useEffectEvent(() => onGaveUp());
  useEffect(() => {
    if (closedOn) tellGaveUp();
  }, [closedOn]);

  const agree = useCallback(async () => {
    if (attempt.current) return false;
    const controller = new AbortController();
    const { signal } = controller;
    attempt.current = controller;
    setBusy(true);
    setFailed(false);

    // An older "not accepted" must not land on top of the result.
    await queryClient.cancelQueries({ queryKey });
    const { settled, status } = await recordAgreement(signal, holder);
    if (signal.aborted) return false;
    if (status) queryClient.setQueryData(queryKey, status);
    attempt.current = null;
    setBusy(false);
    if (settled) {
      failures.current = 0;
      return true;
    }
    failures.current += 1;
    if (failures.current < MAX_FAILURES) {
      setFailed(true);
      return false;
    }
    failures.current = 0;
    setClosedOn({ status: queryClient.getQueryData<WireTermsAcceptance>(queryKey) });
    return false;
  }, [queryClient, queryKey, holder]);

  const read = useCallback(
    async () => (await refetch({ cancelRefetch: false })).data !== undefined,
    [refetch],
  );

  const forgetFailures = useCallback(() => {
    failures.current = 0;
    setFailed(false);
  }, []);

  const needed = data !== undefined && owesAgreement(data) && data !== closedOn?.status;

  return { status: data, needed, busy, failed, agree, read, forgetFailures };
}
