import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The step in front of a question (#484): every way a waiting question ends.
 * The session is a token that the test sets; the card and the sheet are the
 * calls the agreement step makes.
 */

import { TERMS } from '@/constants/legal';
import { setAccessTokenGetter, tellSignedInChange } from '@/lib/api/auth-bridge';
import * as gate from '@/lib/askGate';
import { closeAuthSheet, isAuthSheetOpen, openAuthSheet } from '@/lib/authSheet';

const NOT_AGREED = { current_version: TERMS.effectiveDate, accepted: false, accepted_at: null };
const AGREED = { ...NOT_AGREED, accepted: true, accepted_at: '2026-12-24T00:00:00.000Z' };
const OTHER_VERSION = { ...NOT_AGREED, current_version: '2027-01-01' };

let token: string | null = null;
/** Who is signed in, as a token apps/auth mints. `n` tells a refreshed one. */
const signIn = (account: string | null, n = 1) => {
  token = account && `h.${Buffer.from(JSON.stringify({ sub: account, n })).toString('base64url')}.s`;
};

const accounts = {
  readStoredSession: vi.fn<() => Promise<boolean>>(),
  resumeGuest: vi.fn<() => Promise<'resumed' | 'none' | 'failed'>>(),
};
const HOME = { text: 'What is zakat?', followUp: false };
const FOLLOW_UP = { text: 'And on gold?', followUp: true };

/** Asks, and gives what it has ended in so far. */
function ask(question: gate.Question = HOME) {
  const end: { verdict?: gate.Verdict; at?: string } = {};
  const answer = gate.mayAsk(question, accounts);
  if (typeof answer === 'string') Object.assign(end, { verdict: answer, at: 'once' });
  else void answer.then((verdict) => Object.assign(end, { verdict, at: 'later' }));
  return end;
}
const settle = () => vi.advanceTimersByTimeAsync(0);

/** A visitor's question, on the card. */
async function visitorAsks(question?: gate.Question) {
  const end = ask(question);
  await settle();
  expect(end.verdict).toBeUndefined();
  return end;
}
/** A guest who has not agreed asks, and the card is up. */
function guestAsks(question?: gate.Question) {
  signIn('guest');
  gate.noteStatus('guest', NOT_AGREED);
  return ask(question);
}
/** Whether "I agree" can be pressed: only while the card is up. Puts it back. */
function cardIsUp() {
  const pressed = gate.beginAgreeing();
  if (pressed) gate.agreeingFailed(pressed);
  return pressed !== null;
}
/** Someone signs in, or out, and the app is drawn again. */
function becomes(account: string | null) {
  signIn(account);
  gate.lookAgain();
}

beforeEach(() => {
  vi.useFakeTimers();
  setAccessTokenGetter(() => token);
  signIn(null);
  gate.nowAt('/');
  accounts.readStoredSession.mockResolvedValue(false);
  accounts.resumeGuest.mockResolvedValue('none');
});
afterEach(async () => {
  closeAuthSheet();
  gate.resetAskGateForTests();
  await settle();
  vi.useRealTimers();
  vi.resetAllMocks();
  setAccessTokenGetter(null);
});

describe('no card', () => {
  it.each([
    ['has agreed', AGREED],
    ['is told of a version this build does not carry', OTHER_VERSION],
  ])('whoever %s: sent at once, with nothing read', (_label, status) => {
    signIn('amina');
    gate.noteStatus('amina', status);
    expect(ask()).toEqual({ verdict: 'send', at: 'once' });
    expect(ask(FOLLOW_UP)).toEqual({ verdict: 'send', at: 'once' });
    expect(accounts.readStoredSession).not.toHaveBeenCalled();
    expect(accounts.resumeGuest).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a status on its way: waited for, and "agreed" sends', async () => {
    signIn('guest');
    const end = ask();
    await vi.advanceTimersByTimeAsync(gate.STATUS_WAIT_MS - 1);
    expect(end.verdict).toBeUndefined();
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(end.verdict).toBe('send');
  });

  it('no status in 3 seconds: sent, and a late "not accepted" counts for the next question', async () => {
    signIn('guest');
    const end = ask();
    await vi.advanceTimersByTimeAsync(gate.STATUS_WAIT_MS);
    expect(end.verdict).toBe('send');
    gate.noteStatus('guest', NOT_AGREED);
    expect(cardIsUp()).toBe(false);
    const next = ask();
    await settle();
    expect(next.verdict).toBeUndefined();
    expect(cardIsUp()).toBe(true);
  });

  it('a status that cannot be read: sent without waiting the time out', async () => {
    signIn('guest');
    const end = ask();
    gate.noteStatus('guest', 'unreadable');
    await settle();
    expect(end.verdict).toBe('send');
  });

  it("another account's status answers nothing, known before or after", async () => {
    signIn('guest');
    gate.noteStatus('amina', AGREED);
    const end = ask();
    expect(end.verdict).toBeUndefined();
    gate.noteStatus('amina', AGREED);
    await settle();
    expect(end.verdict).toBeUndefined();
  });

  it('a stored guest that agreed, still being signed in: no card, and sent', async () => {
    let resumed!: (answer: 'resumed') => void;
    accounts.resumeGuest.mockReturnValue(new Promise((resolve) => (resumed = resolve)));
    const end = ask();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(cardIsUp()).toBe(false);
    // The app is drawn with the guest before the resume has answered.
    becomes('guest');
    resumed('resumed');
    await settle();
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(end.verdict).toBe('send');
  });
});

describe('a card that is up, and a question that has ended', () => {
  it('the card is not timed out by the wait that came before it', async () => {
    signIn('guest');
    const end = ask();
    await vi.advanceTimersByTimeAsync(1_000);
    gate.noteStatus('guest', NOT_AGREED);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(end.verdict).toBeUndefined();
    expect(cardIsUp()).toBe(true);
  });

  it('a wait that ran out while the terms were read brings no card', async () => {
    signIn('guest');
    const end = ask();
    gate.nowAt('/terms');
    await vi.advanceTimersByTimeAsync(gate.STATUS_WAIT_MS);
    gate.noteStatus('guest', NOT_AGREED);
    expect(cardIsUp()).toBe(false);
    gate.nowAt('/');
    await settle();
    expect(end.verdict).toBe('send');
  });

  it('what a dropped question was doing does nothing to the next one', async () => {
    guestAsks();
    const old = gate.beginAgreeing()!;
    gate.dropQuestion();
    const next = ask();
    gate.letThrough(old);
    gate.agreeingFailed(old);
    await settle();
    expect(next.verdict).toBeUndefined();
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(next.verdict).toBe('send');
  });

  it('what a dropped question was looking for does not show the next one a card', async () => {
    let first!: (answer: 'none') => void;
    accounts.resumeGuest.mockReturnValueOnce(new Promise((resolve) => (first = resolve)));
    ask();
    await settle();
    gate.dropQuestion();
    accounts.resumeGuest.mockReturnValueOnce(new Promise(() => {}));
    const next = ask();
    await settle();
    first('none');
    await settle();
    expect(cardIsUp()).toBe(false);
    expect(next.verdict).toBeUndefined();
  });
});

describe('nobody signed in', () => {
  it('looks in storage, then for the stored guest, and only then shows the card', async () => {
    const order: string[] = [];
    accounts.readStoredSession.mockImplementation(async () => (order.push('storage'), false));
    accounts.resumeGuest.mockImplementation(async () => (order.push('guest'), 'none'));
    await visitorAsks();
    expect(order).toEqual(['storage', 'guest']);
    expect(cardIsUp()).toBe(true);
  });

  it("another tab's account: its own status decides, and no guest is looked for", async () => {
    accounts.readStoredSession.mockImplementation(async () => (signIn('amina'), true));
    const end = ask();
    await settle();
    gate.noteStatus('amina', NOT_AGREED);
    expect(cardIsUp()).toBe(true);
    gate.noteStatus('amina', AGREED);
    await settle();
    expect(end.verdict).toBe('send');
    expect(accounts.resumeGuest).not.toHaveBeenCalled();
  });

  it.each([
    ['the guest cannot be reached', () => accounts.resumeGuest.mockResolvedValue('failed')],
    ['storage cannot be read', () => accounts.readStoredSession.mockRejectedValue(new Error())],
  ])('%s: failed, with no card', async (_label, arrange) => {
    arrange();
    const end = ask();
    await settle();
    expect(end.verdict).toBe('failed');
    expect(cardIsUp()).toBe(false);
  });

  it('someone who signs in during the look: not sent, and no failure is told', async () => {
    accounts.resumeGuest.mockImplementation(async () => (signIn('amina'), 'failed'));
    const end = ask();
    await settle();
    expect(end.verdict).toBe('keep');
  });

  it('a log-out during the look: not sent, whatever it finds', async () => {
    let resumed!: (answer: 'resumed') => void;
    accounts.resumeGuest.mockReturnValue(new Promise((resolve) => (resumed = resolve)));
    const end = ask();
    await settle();
    gate.dropQuestion();
    signIn('guest');
    resumed('resumed');
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(end.verdict).toBe('keep');
  });
});

describe('how a question on the card ends', () => {
  /** "I agree" makes the guest. */
  async function agreeAs(account: string) {
    const pressed = gate.beginAgreeing()!;
    becomes(account);
    expect(gate.actAs(pressed, account)).toBe(true);
    return pressed;
  }

  it('the agreement is recorded: sent', async () => {
    const end = await visitorAsks();
    await agreeAs('guest');
    expect(end.verdict).toBeUndefined();
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(end.verdict).toBe('send');
    expect(ask().at).toBe('once');
  });

  it("the server's version is not this build's: sent", async () => {
    const end = await visitorAsks();
    await agreeAs('guest');
    gate.noteStatus('guest', OTHER_VERSION);
    await settle();
    expect(end.verdict).toBe('send');
  });

  it('the recording fails twice: sent, and the next question asks again', async () => {
    const end = guestAsks();
    const pressed = gate.beginAgreeing()!;
    gate.agreeingFailed(pressed);
    expect(cardIsUp()).toBe(true);
    gate.beginAgreeing();
    gate.letThrough();
    await settle();
    expect(end.verdict).toBe('send');
    const next = ask();
    await settle();
    expect(next.verdict).toBeUndefined();
    expect(cardIsUp()).toBe(true);
  });

  it.each([
    ['a visitor', null],
    ['a guest', 'guest'],
  ])('%s logs in from the card: sent from that account, once its status is settled', async (_label, who) => {
    const end = who ? guestAsks() : await visitorAsks();
    gate.logInFromCard();
    expect(isAuthSheetOpen()).toBe(true);
    becomes('amina');
    closeAuthSheet();
    gate.lookAgain();
    await settle();
    expect(end.verdict).toBeUndefined();
    gate.noteStatus('amina', NOT_AGREED);
    expect(cardIsUp()).toBe(true);
    gate.noteStatus('amina', AGREED);
    await settle();
    expect(end.verdict).toBe('send');
  });

  it('the sheet closing is seen before the session it made: still a log-in from the card', async () => {
    const end = await visitorAsks();
    gate.logInFromCard();
    signIn('amina');
    closeAuthSheet();
    gate.lookAgain();
    gate.noteStatus('amina', AGREED);
    await settle();
    expect(end.verdict).toBe('send');
  });

  it('a follow-up is not sent after "Log in": it goes to the home composer', async () => {
    gate.nowAt('/chat/1');
    const end = guestAsks(FOLLOW_UP);
    gate.logInFromCard();
    becomes('amina');
    gate.noteStatus('amina', AGREED);
    await settle();
    expect(end.verdict).toBe('keep');
    expect(gate.takeMovedQuestion()).toBe('And on gold?');
    expect(gate.takeMovedQuestion()).toBeNull();
  });

  it.each(['/terms', '/privacy'])('reading %s: it waits, and the card is there again', async (page) => {
    const end = guestAsks();
    gate.nowAt(page);
    await vi.advanceTimersByTimeAsync(60_000);
    gate.nowAt('/');
    expect(end.verdict).toBeUndefined();
    expect(cardIsUp()).toBe(true);
  });

  it('agreed to on another device while reading the terms: it goes when the reader is back', async () => {
    const end = guestAsks();
    gate.nowAt('/terms');
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(end.verdict).toBeUndefined();
    gate.nowAt('/');
    await settle();
    expect(end.verdict).toBe('send');
  });

  it('"Not now": not sent, and an agreement later sends nothing', async () => {
    const end = guestAsks();
    gate.notNow();
    await settle();
    expect(end.verdict).toBe('keep');
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(end.verdict).toBe('keep');
    expect(cardIsUp()).toBe(false);
  });

  const drops: [string, () => void][] = [
    ['a log-out', () => gate.dropQuestion()],
    ['a session that is gone', () => becomes(null)],
    ['a sign-in that did not start from the card', () => becomes('amina')],
    ['another screen', () => gate.nowAt('/about')],
    ['"Forgot password"', () => gate.nowAt('/forgot-password')],
  ];
  it.each(drops)('%s: not sent', async (_label, drop) => {
    const end = guestAsks();
    drop();
    gate.noteStatus('amina', AGREED);
    gate.noteStatus('guest', AGREED);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(end.verdict).toBe('keep');
  });
  it.each(drops)('%s while the status is waited for: not sent', async (_label, drop) => {
    signIn('guest');
    const end = ask();
    drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(end.verdict).toBe('keep');
  });

  it('a second wait for a status ends the first: one send, after its own three seconds', async () => {
    const end = await visitorAsks();
    const question = gate.beginAgreeing()!;
    gate.agreeingFailed(question);
    gate.logInFromCard();
    becomes('amina');
    await vi.advanceTimersByTimeAsync(2_000);
    // Nothing in the app comes here today: the wait begins again for someone else.
    question.signingIn = true;
    becomes('other');
    await vi.advanceTimersByTimeAsync(gate.STATUS_WAIT_MS - 1);
    expect(end.verdict).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(end.verdict).toBe('send');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('"Log in", the sheet closed without one, then a sign-in from elsewhere: not sent', async () => {
    const end = await visitorAsks();
    gate.logInFromCard();
    closeAuthSheet();
    gate.lookAgain();
    openAuthSheet('login');
    becomes('amina');
    gate.noteStatus('amina', AGREED);
    await settle();
    expect(end.verdict).toBe('keep');
  });

  it('a second question while one waits is not taken', async () => {
    const end = await visitorAsks();
    expect(ask(FOLLOW_UP)).toEqual({ verdict: 'keep', at: 'once' });
    expect(end.verdict).toBeUndefined();
    expect(cardIsUp()).toBe(true);
  });
});

describe('only ever from the account the wait ended with', () => {
  it('another account by the time it would go: not sent', async () => {
    signIn('guest');
    const end = ask();
    // Nothing has been drawn since.
    signIn('amina');
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(end.verdict).toBe('keep');
  });

  it('another account when "I agree" is pressed: it does not count', async () => {
    const end = guestAsks();
    signIn('amina');
    expect(gate.beginAgreeing()).toBeNull();
    await settle();
    expect(end.verdict).toBe('keep');
  });

  it('another account by the time the guest is in place: nothing goes on', async () => {
    const end = await visitorAsks();
    const pressed = gate.beginAgreeing()!;
    signIn('amina');
    expect(gate.actAs(pressed, 'guest')).toBe(false);
    await settle();
    expect(end.verdict).toBe('keep');
  });

  it('a refreshed token is the same account', async () => {
    const end = guestAsks();
    signIn('guest', 2);
    gate.lookAgain();
    gate.noteStatus('guest', AGREED);
    await settle();
    expect(end.verdict).toBe('send');
  });

  it('a token that cannot be read is nobody in particular: not sent', async () => {
    token = 'opaque';
    const end = ask();
    await vi.advanceTimersByTimeAsync(gate.STATUS_WAIT_MS);
    expect(end.verdict).toBe('keep');
  });
});

describe('whom a question goes from is said with its "send" (#535)', () => {
  /** Asks, and gives everyone it was approved for, as whether that is `account`. */
  function askAs(account: string) {
    const approved: boolean[] = [];
    const jwt = (name: string) => `h.${Buffer.from(JSON.stringify({ sub: name, n: 9 })).toString('base64url')}.s`;
    const answer = gate.mayAsk(HOME, accounts, (holder) => approved.push(holder.is(jwt(account))));
    return { approved, answer };
  }

  it('sent at once: approved by the time it answers, once', () => {
    signIn('amina');
    gate.noteStatus('amina', AGREED);
    expect(askAs('amina')).toEqual({ approved: [true], answer: 'send' });
    expect(askAs('bilal')).toEqual({ approved: [false], answer: 'send' });
  });

  it('after a wait: whoever is held at the verdict, though another has signed in before it is heard', async () => {
    signIn('guest');
    const { approved, answer } = askAs('guest');
    expect(approved).toEqual([]);
    gate.noteStatus('guest', AGREED);
    signIn('amina');
    expect(approved).toEqual([true]);
    await expect(answer).resolves.toBe('send');
  });

  it.each([
    ['dropped', () => gate.dropQuestion()],
    ['of an account that has gone', () => (signIn('amina'), gate.noteStatus('guest', AGREED))],
  ])('one that is %s is approved for nobody', async (_label, end) => {
    signIn('guest');
    const { approved, answer } = askAs('guest');
    end();
    await expect(answer).resolves.toBe('keep');
    expect(approved).toEqual([]);
  });

  it('a second question that is not taken does not disturb the first', async () => {
    signIn('guest');
    const first = askAs('guest');
    expect(askAs('guest')).toEqual({ approved: [], answer: 'keep' });
    gate.noteStatus('guest', AGREED);
    await first.answer;
    expect(first.approved).toEqual([true]);
  });
});

describe('"I agree" and the sign-in sheet exclude each other', () => {
  it('while it is answered, the sheet does not open, and "Not now" and "Log in" do nothing', async () => {
    const end = await visitorAsks();
    const pressed = gate.beginAgreeing()!;
    expect(gate.beginAgreeing()).toBeNull();
    openAuthSheet('login');
    gate.logInFromCard();
    gate.notNow();
    await settle();
    expect(isAuthSheetOpen()).toBe(false);
    expect(end.verdict).toBeUndefined();

    gate.agreeingFailed(pressed);
    openAuthSheet('login');
    expect(isAuthSheetOpen()).toBe(true);
  });

  it('"Log in" pressed while it is answered does not make a later sign-in the card\'s', async () => {
    const end = guestAsks();
    const pressed = gate.beginAgreeing()!;
    gate.logInFromCard();
    gate.agreeingFailed(pressed);
    becomes('amina');
    gate.noteStatus('amina', AGREED);
    await settle();
    expect(end.verdict).toBe('keep');
  });

  it('under the open sheet, "I agree" and "Not now" do nothing', async () => {
    const end = await visitorAsks();
    openAuthSheet('login');
    expect(gate.beginAgreeing()).toBeNull();
    gate.notNow();
    await settle();
    expect(end.verdict).toBeUndefined();
  });

  it('the sheet can open again however the question ends', async () => {
    await visitorAsks();
    gate.beginAgreeing();
    gate.dropQuestion();
    openAuthSheet('login');
    expect(isAuthSheetOpen()).toBe(true);
  });
});

describe('a blocking screen takes the app\'s place (#530)', () => {
  it('a waiting question is not sent, and does not hold the sign-in sheet', async () => {
    const end = await visitorAsks();
    gate.beginAgreeing();
    gate.putAwayQuestion();
    await settle();
    expect(end.verdict).toBe('keep');
    expect(cardIsUp()).toBe(false);
    openAuthSheet('login');
    expect(isAuthSheetOpen()).toBe(true);
  });

  it('a follow-up on its way to the home composer does not arrive', async () => {
    const leave = async () => {
      guestAsks(FOLLOW_UP);
      gate.logInFromCard();
      becomes('amina');
      await settle();
    };
    await leave();
    expect(gate.takeMovedQuestion()).toBe(FOLLOW_UP.text);
    closeAuthSheet();
    await leave();
    gate.putAwayQuestion();
    expect(gate.takeMovedQuestion()).toBeNull();
  });

  it('home\'s mark on a conversation that never opened is gone', () => {
    signIn('guest');
    gate.openedFor('c1', HOME.text);
    expect(gate.wasOpenedFor('c1', HOME.text)).toBe(true);
    gate.putAwayQuestion();
    expect(gate.wasOpenedFor('c1', HOME.text)).toBe(false);
  });
});

describe('who is signed in is changing (#535)', () => {
  it('a log-out drops the question, on the card and while its status is waited for', async () => {
    const onCard = guestAsks();
    tellSignedInChange('leaving');
    await settle();
    expect(onCard.verdict).toBe('keep');
    gate.resetAskGateForTests();
    signIn('guest');
    const waits = ask();
    tellSignedInChange('leaving');
    await settle();
    expect(waits.verdict).toBe('keep');
  });

  it('another session alone does not: it may be the one the question waits for', async () => {
    const end = await visitorAsks();
    gate.logInFromCard();
    signIn('amina');
    tellSignedInChange('changed');
    await settle();
    expect(end.verdict).toBeUndefined();
    gate.lookAgain();
    gate.noteStatus('amina', AGREED);
    await settle();
    expect(end.verdict).toBe('send');
  });
});
