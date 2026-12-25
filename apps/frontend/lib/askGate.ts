import { useSyncExternalStore } from 'react';

import { accessTokenNow, onSignedInChange } from '@/lib/api/auth-bridge';
import { owesAgreement } from '@/lib/api/terms';
import type { WireTermsAcceptance } from '@/lib/api/wire-schemas';
import { holderOf, jwtSub, type Holder } from '@/lib/auth/jwt-sub';
import { holdAuthSheet, isAuthSheetOpen, openAuthSheet } from '@/lib/authSheet';

/**
 * The step in front of a question (#484): whoever asks has an account and has
 * been asked to agree to the terms, or the question does not go.
 *
 * One question waits at a time. The screens put it here (`mayAsk`) and send it
 * only on `send`; the agreement step (`components/TermsStep.tsx`) shows the card
 * and says how it ended. A module store, like the sign-in sheet's, because the
 * step stands above every screen.
 *
 * A question only ever goes from the account its wait ended with. That is read
 * from the token the next request would carry, not from a render, and compared
 * by the token's `sub`, which a refresh does not change. Who that was is handed
 * over with the approval, in the same turn, and the requests that follow name
 * them (#535): whoever is held later does not send it.
 */

/** `failed`: nobody could be signed in to ask, so the screen says so. */
export type Verdict = 'send' | 'keep' | 'failed';

export interface Question {
  text: string;
  /** Asked in a conversation, which belongs to the account that is signed in. */
  followUp: boolean;
}

/** The part of the session provider the gate uses. */
export interface Accounts {
  readStoredSession: () => Promise<boolean>;
  resumeGuest: () => Promise<'resumed' | 'none' | 'failed'>;
}

/** How long a question waits for an account's status before it goes anyway. */
export const STATUS_WAIT_MS = 3_000;

/** Told whom a question goes from, just before its "send". */
type Approve = (holder: Holder) => void;

/** Whoever the next request would go from. */
const holderNow = () => holderOf(accessTokenNow());
export const isStillHeld = (holder: Holder) => holder.is(accessTokenNow());

type Phase = 'idle' | 'checking' | 'card' | 'agreeing';

/** One waiting question. */
export interface Waiting extends Question {
  /** The screen it was asked from. */
  readonly from: string;
  /** The account it goes from; null while nobody is signed in. */
  account: string | null;
  /** Looking for an account on this device: one that appears is expected. */
  looking: boolean;
  /** On the card for someone who had no account when it came up. */
  visitor: boolean;
  /** "Log in" was pressed on the card, and its sheet has not closed since. */
  signingIn: boolean;
  /** It may go, once the reader is back on the screen it was asked from. */
  due: boolean;
  timer?: ReturnType<typeof setTimeout>;
  approve?: Approve;
  releaseSheet?: () => void;
  answer: (verdict: Verdict) => void;
}

let phase: Phase = 'idle';
let waiting: Waiting | null = null;
let path = '/';
/** A follow-up on its way to the home composer, after "Log in" to another account. */
let moved: string | null = null;
/** What the server last answered, for the account that is signed in. */
let answered: { account: string; status: WireTermsAcceptance } | null = null;

const listeners = new Set<() => void>();
const publish = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Who the next request would go from: nobody, or an account (null: unreadable). */
function held(): { account: string | null } | null {
  const token = accessTokenNow();
  return token === null ? null : { account: jwtSub(token) };
}

/** The account signed in now; null with nobody, or when it cannot be read. */
const accountNow = (): string | null => held()?.account ?? null;

const isHeld = (account: string | null) => account !== null && held()?.account === account;

/** Whether whoever is signed in is still who the question waits for. */
const unchanged = (w: Waiting) => (w.account === null ? held() === null : isHeld(w.account));

function setPhase(next: Phase) {
  phase = next;
  publish();
}

function finish(w: Waiting, asked: Verdict) {
  if (waiting !== w) return;
  let verdict = asked;
  if (verdict === 'send') {
    if (path !== w.from) {
      // Reading the terms. It goes when the reader is back.
      w.due = true;
      setPhase('checking');
      return;
    }
    if (!isHeld(w.account)) verdict = 'keep';
  }
  clearTimeout(w.timer);
  w.releaseSheet?.();
  waiting = null;
  if (verdict === 'send') w.approve?.(holderNow());
  setPhase('idle');
  w.answer(verdict);
}

/** The status of the question's account is known: it goes, or the card comes. */
function decide(w: Waiting, status: WireTermsAcceptance) {
  if (!owesAgreement(status)) finish(w, 'send');
  else if (phase === 'checking' && !w.due) {
    clearTimeout(w.timer);
    setPhase('card');
  }
}

/** Waits for the status of the account the question now goes from. */
function awaitStatus(w: Waiting) {
  // One wait at a time: an earlier one's end would send it from this account unasked.
  clearTimeout(w.timer);
  if (answered && answered.account === w.account) {
    phase = 'checking';
    decide(w, answered.status);
    return;
  }
  // A "not accepted" after this counts for the next question.
  w.timer = setTimeout(() => finish(w, 'send'), STATUS_WAIT_MS);
  setPhase('checking');
}

/** Finds the account a question goes from when nobody is signed in. */
async function look(w: Waiting, accounts: Accounts) {
  let found: 'resumed' | 'none' | 'failed';
  try {
    // Another tab of the browser may have signed in since.
    found = (await accounts.readStoredSession()) ? 'resumed' : await accounts.resumeGuest();
  } catch {
    found = 'failed';
  }
  if (waiting !== w) return;
  w.looking = false;
  const now = held();
  if (found === 'resumed' && now) {
    w.account = now.account;
    if (w.account === null) finish(w, 'keep');
    else awaitStatus(w);
  } else if (now) {
    // Someone signed in meanwhile, and not from the card.
    finish(w, 'keep');
  } else if (found === 'none') {
    w.visitor = true;
    setPhase('card');
  } else {
    finish(w, 'failed');
  }
}

/**
 * Whether a question may go. For an account whose agreement is known the answer
 * is immediate, not a promise. A second question while one waits is not taken.
 * `approve` is called with who it goes from, for a "send" only.
 */
export function mayAsk(question: Question, accounts: Accounts, approve?: Approve): Verdict | Promise<Verdict> {
  if (waiting) return 'keep';
  const now = held();
  if (now && answered && answered.account === now.account && !owesAgreement(answered.status)) {
    approve?.(holderNow());
    return 'send';
  }
  return new Promise<Verdict>((resolve) => {
    const w: Waiting = {
      ...question,
      from: path,
      account: now?.account ?? null,
      looking: now === null,
      visitor: false,
      signingIn: false,
      due: false,
      approve,
      answer: resolve,
    };
    waiting = w;
    if (now) awaitStatus(w);
    else {
      setPhase('checking');
      void look(w, accounts);
    }
  });
}

/** The question is not sent: a log-out, or another screen. It stays where it was typed. */
export function dropQuestion() {
  if (waiting) finish(waiting, 'keep');
}

// Only a log-out. Another session may be the one a question waits for: the guest
// "I agree" makes, or "Log in" on the card. `lookAgain` tells those apart.
// Synchronous and cheap, as every such listener must be: it may run inside a step
// of the stored session. Never removed, which is harmless: it keeps nothing itself.
onSignedInChange((change) => {
  if (change === 'leaving') dropQuestion();
});

/**
 * A blocking screen takes the app's place (#530). Nothing asked before it comes
 * back with the app: not the question that waits, nor one on its way to the
 * home composer, nor home's mark on a conversation that was not opened yet.
 */
export function putAwayQuestion() {
  dropQuestion();
  moved = null;
  opened = null;
  publish();
}

/** The screen on show. */
export function nowAt(next: string) {
  path = next;
  const w = waiting;
  if (!w) return;
  if (next === w.from) {
    if (w.due) finish(w, 'send');
  } else if (next !== '/terms' && next !== '/privacy') {
    finish(w, 'keep');
  }
}

/** The server's answer about an account, or `unreadable` when a read of it ended without one. */
export function noteStatus(account: string | null, status: WireTermsAcceptance | 'unreadable') {
  if (account === null) return;
  if (status !== 'unreadable') answered = { account, status };
  const w = waiting;
  if (!w || w.looking || w.account !== account) return;
  if (status !== 'unreadable') decide(w, status);
  else if (phase === 'checking') finish(w, 'send');
}

export const statusOf = (account: string | null): WireTermsAcceptance | undefined =>
  answered && answered.account === account ? answered.status : undefined;

/** The account has gone from the screen, so its next visit reads its status again. */
export function forgetStatus(account: string | null) {
  if (answered?.account === account) answered = null;
}

/**
 * Whoever is signed in may have changed, or the sign-in sheet has opened or
 * closed. A session that did not come from the card's "Log in" drops the question.
 */
export function lookAgain() {
  const w = waiting;
  if (!w || w.looking) return;
  if (unchanged(w)) {
    if (!isAuthSheetOpen()) w.signingIn = false;
    return;
  }
  // The guest this card is making. `actAs` says when it is in place.
  // Skipping here relies on `actAs` checking that the guest is still who is held: keep that check.
  if (phase === 'agreeing' && w.account === null) return;
  const account = accountNow();
  if (!w.signingIn || account === null) {
    finish(w, 'keep');
    return;
  }
  goOnAs(w, account);
}

/** The question goes on with another account, which is asked for itself. */
function goOnAs(w: Waiting, account: string) {
  if (w.followUp) {
    // The conversation belongs to the account that was left.
    moved = w.text;
    finish(w, 'keep');
    return;
  }
  w.releaseSheet?.();
  Object.assign(w, { account, visitor: false, signingIn: false, releaseSheet: undefined });
  awaitStatus(w);
}

/**
 * "I agree" on a visitor's card found a session that another tab has stored
 * since. That tap was not this account's, so nothing is recorded for it.
 */
export function foundAccount(w: Waiting) {
  if (waiting !== w) return;
  const account = accountNow();
  if (account === null) finish(w, 'keep');
  else goOnAs(w, account);
}

/** "Log in" on the card. */
export function logInFromCard() {
  if (!waiting || phase !== 'card') return;
  waiting.signingIn = true;
  openAuthSheet('login');
}

/** "Not now", Escape, or Android's back button. */
export function notNow() {
  if (waiting && phase === 'card' && !isAuthSheetOpen()) finish(waiting, 'keep');
}

/**
 * "I agree" on a waiting question's card. Null when it does not count: the
 * sheet is open, one is being answered, or the account is no longer the one asked.
 * The sign-in sheet cannot open until it has ended.
 */
export function beginAgreeing(): Waiting | null {
  const w = waiting;
  if (!w || phase !== 'card' || isAuthSheetOpen()) return null;
  if (!unchanged(w)) {
    finish(w, 'keep');
    return null;
  }
  w.signingIn = false;
  w.releaseSheet = holdAuthSheet();
  setPhase('agreeing');
  return w;
}

export const isWaiting = (w: Waiting) => waiting === w;

/** The guest "I agree" put in place is who the question goes from, if it is still the one held. */
export function actAs(w: Waiting, account: string | null): boolean {
  if (waiting !== w) return false;
  w.account = account;
  if (isHeld(account)) return true;
  finish(w, 'keep');
  return false;
}

/** The try ended without an agreement, and the card can be pressed again. */
export function agreeingFailed(w: Waiting) {
  if (waiting !== w || phase !== 'agreeing') return;
  w.releaseSheet?.();
  w.releaseSheet = undefined;
  setPhase('card');
}

/** The question goes: agreed to, or our failure to record it holds nobody up. */
export function letThrough(w: Waiting | null = waiting) {
  if (w) finish(w, 'send');
}

/** The conversation home has just made for a question it let through. */
let opened: { conversation: string; question: string; holder: Holder } | null = null;

/** Home made this conversation for a question that `holder` was let through with there. */
export function openedFor(conversation: string, question: string, holder: Holder = holderNow()) {
  opened = { conversation, question, holder };
}

/**
 * Who the question in a conversation's address was let through for by home, in
 * this visit, if they are still held. Null for any other: an address can be opened
 * by hand, so the question alone says nothing.
 */
export const openedBy = (conversation: string, question: string | undefined): Holder | null =>
  opened !== null &&
  opened.conversation === conversation &&
  opened.question === question &&
  isStillHeld(opened.holder)
    ? opened.holder
    : null;
export const wasOpenedFor = (conversation: string, question: string | undefined): boolean =>
  openedBy(conversation, question) !== null;

/** The conversation is on screen. Its mark counts once, and no other is touched. */
export function takeOpened(conversation: string) {
  if (opened?.conversation === conversation) opened = null;
}

/** Hands the home screen a question brought from a conversation, once. */
export function takeMovedQuestion(): string | null {
  const text = moved;
  moved = null;
  if (text !== null) publish();
  return text;
}

/** True from the moment "Log in" on a follow-up's card ends in another account. */
function followUpLeaving(): boolean {
  const w = waiting;
  return moved !== null || (w !== null && w.followUp && w.signingIn && held() !== null && !unchanged(w));
}

const cardIsUp = () => phase === 'card' || phase === 'agreeing';

/** Whether a question waits on the card, and whether the card is a visitor's. */
export const useAskCard = () => useSyncExternalStore(subscribe, cardIsUp, cardIsUp);
const visitorCard = () => waiting?.visitor === true;
export const useVisitorCard = () => useSyncExternalStore(subscribe, visitorCard, visitorCard);

/** Whether a question waits for this account's status to be read. */
export function useStatusWanted(account: string | null): boolean {
  const wanted = () =>
    waiting !== null && !waiting.looking && phase === 'checking' && account !== null && waiting.account === account;
  return useSyncExternalStore(subscribe, wanted, wanted);
}

/** Whether the conversation on show is being left for the home screen, by its new account. */
export const useFollowUpLeaving = () => useSyncExternalStore(subscribe, followUpLeaving, followUpLeaving);
/** Whether a question is on its way to the home composer. */
const hasMoved = () => moved !== null;
export const useMovedQuestion = () => useSyncExternalStore(subscribe, hasMoved, hasMoved);

/** The store as it is when the app starts. For tests: a module keeps its state between them. */
export function resetAskGateForTests() {
  clearTimeout(waiting?.timer);
  waiting?.releaseSheet?.();
  waiting = null;
  phase = 'idle';
  path = '/';
  moved = null;
  answered = null;
  opened = null;
  publish();
}
