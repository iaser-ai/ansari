import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { TERMS } from '@/constants/legal';
import { acceptTerms, fetchTermsStatus } from '@/lib/api/terms';
import type { WireTermsAcceptance } from '@/lib/api/wire-schemas';
import { ApiError } from '@/vendor/api-client-react/custom-fetch';

/** After this many failed tries the step closes: our failure locks nobody out. */
const MAX_FAILURES = 2;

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
 * read that answers opens it again.
 */
export function useTermsStep({ onGaveUp }: { onGaveUp: () => void }): {
  needed: boolean;
  busy: boolean;
  failed: boolean;
  agree: () => Promise<void>;
} {
  const queryClient = useQueryClient();
  // Fresh for each mount, so no account reads another's answer and the
  // session token is never in the cache.
  const [queryKey] = useState(() => ['terms-acceptance', ++mounts]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** The answer the step was closed on after its last failed try. */
  const [closedOn, setClosedOn] = useState<WireTermsAcceptance | null>(null);
  /** The try in progress. */
  const attempt = useRef<AbortController | null>(null);
  const failures = useRef(0);

  const { data, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchTermsStatus(signal),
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
    if (attempt.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    attempt.current = controller;
    setBusy(true);
    setFailed(false);

    /** True when the step has nothing more to ask; false for a failed try. */
    const tryOnce = async (): Promise<boolean> => {
      // An older "not accepted" must not land on top of the result.
      await queryClient.cancelQueries({ queryKey });
      try {
        const answer = await acceptTerms(TERMS.effectiveDate, signal);
        if (!answer.accepted) return false;
        queryClient.setQueryData(queryKey, answer);
        return true;
      } catch (error) {
        if (signal.aborted || !(error instanceof ApiError && error.status === 409)) return false;
      }
      // The terms changed on the server: does this build carry the new ones?
      try {
        const status = await fetchTermsStatus(signal);
        queryClient.setQueryData(queryKey, status);
        return status.accepted || status.current_version !== TERMS.effectiveDate;
      } catch {
        return false;
      }
    };

    const settled = await tryOnce();
    if (signal.aborted) return;
    attempt.current = null;
    setBusy(false);
    if (settled) {
      failures.current = 0;
      return;
    }
    failures.current += 1;
    if (failures.current < MAX_FAILURES) {
      setFailed(true);
      return;
    }
    failures.current = 0;
    setClosedOn(queryClient.getQueryData<WireTermsAcceptance>(queryKey) ?? null);
  }, [queryClient, queryKey]);

  const needed =
    data !== undefined &&
    !data.accepted &&
    data.current_version === TERMS.effectiveDate &&
    data !== closedOn;

  return { needed, busy, failed, agree };
}
