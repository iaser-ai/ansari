import { describe, expect, it } from 'vitest';

import { createLimits, failureKey, MAX_REPORTS, REPEAT_WINDOW_MS } from './limits';

function failure(place: string, message = 'boom', name = 'TypeError') {
  return { name, message, stack: `${name}: ${message}\n    at run (${place})\n    at next (b.js:9:9)` };
}

describe('createLimits', () => {
  it('reports the same failure once a minute', () => {
    let now = 1_000;
    const allowed = createLimits(() => now);
    let sent = 0;
    for (let i = 0; i < 100; i += 1) if (allowed(failure('a.js:1:1'))) sent += 1;
    expect(sent).toBe(1);
    now += REPEAT_WINDOW_MS - 1;
    expect(allowed(failure('a.js:1:1'))).toBe(false);
    now += 1;
    expect(allowed(failure('a.js:1:1'))).toBe(true);
  });

  it('reports at most 20 in one load, and a repeat does not use one up', () => {
    const allowed = createLimits(() => 0);
    for (let i = 0; i < 100; i += 1) allowed(failure('a.js:1:1'));
    let sent = 0;
    for (let i = 0; i < 30; i += 1) if (allowed(failure(`c.js:${i}:1`))) sent += 1;
    expect(sent).toBe(MAX_REPORTS - 1);
    expect(MAX_REPORTS).toBe(20);
  });
});

describe('failureKey', () => {
  it('is the type, the code and the top frame, not the message', () => {
    expect(failureKey(failure('a.js:1:1', 'one'))).toBe(failureKey(failure('a.js:1:1', 'two')));
    expect(failureKey(failure('a.js:1:1'))).not.toBe(failureKey(failure('a.js:1:2')));
    expect(failureKey(failure('a.js:1:1'))).not.toBe(failureKey(failure('a.js:1:1', 'boom', 'RangeError')));
    expect(failureKey({ ...failure('a.js:1:1'), status: 500 })).not.toBe(failureKey(failure('a.js:1:1')));
  });

  it('is not misled by a message that looks like a frame', () => {
    expect(failureKey(failure('a.js:1:1', 'x\n    at y (z.js:1:1)'))).toBe(failureKey(failure('a.js:1:1')));
  });

  it("reads Safari's and Firefox's stacks, which have no message", () => {
    const safari = { name: 'TypeError', message: 'boom', stack: 'run@https://x/a.js:1:2\nnext@https://x/a.js:3:4' };
    expect(failureKey(safari)).toContain('run@https://x/a.js:1:2');
  });

  it.each([['text'], [undefined], [null], [42], [{}]])('takes a thrown %j', (thrown) => {
    expect(failureKey(thrown)).toBe('Error||');
  });
});
