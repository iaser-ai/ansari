// Scan 9 (#484): the version of the terms people agree to is a constant in
// apps/api; the date they are shown, and the text, are in apps/frontend. If one
// moves without the others, the app stops asking, or records agreement to a
// text nobody was shown. No cached task sees both sides, so the check is here.
//
// Proven on planted changes (each of the four facts, and a missing or empty
// file) and a near miss before it is trusted on the tree, and prints what it
// compared.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CURRENT_TERMS } from '../../api/lib/terms/version';
import { TERMS } from '../../frontend/constants/legal';
import { TERMS_SOURCE, requiredText, sha256, termsVersionProblems, type TermsFacts } from './scan';

describe('scan 9: the terms’ text, date and version agree (#484)', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'terms-version-'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const text = 'Terms\n\nEffective Date: 2030-01-02\n\nBe kind.\n';
  const good: TermsFacts = { version: '2030-01-02', recordedSha256: sha256(text), shownDate: '2030-01-02', text };

  it('passes when they agree, and again once a planted change is undone', () => {
    expect(termsVersionProblems(good)).toEqual([]);
    const edited = text.replace('Be kind.', 'Be kinder.');
    expect(termsVersionProblems({ ...good, text: edited })).toHaveLength(1);
    expect(termsVersionProblems({ ...good, text: edited.replace('Be kinder.', 'Be kind.') })).toEqual([]);
  });

  it('fails on a changed text, and says what to decide', () => {
    const problems = termsVersionProblems({ ...good, text: text.replace('kind', 'kind ') });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('Decide whether everyone must agree again');
  });

  it('fails on a changed hash, shown date or version', () => {
    expect(termsVersionProblems({ ...good, recordedSha256: sha256('other') })).toHaveLength(1);
    expect(termsVersionProblems({ ...good, shownDate: '2030-01-03' })).toEqual([
      'the app shows the terms dated 2030-01-03, but CURRENT_TERMS.version is 2030-01-02',
    ]);
    // Neither the shown date nor the text's matches a version moved alone.
    expect(termsVersionProblems({ ...good, version: '2030-01-03' })).toHaveLength(2);
    expect(termsVersionProblems({ ...good, version: '', shownDate: '' })).toContain('CURRENT_TERMS.version is not a date: ');
  });

  it('fails when the text’s own date moves, or is not there exactly once, even with the hash updated', () => {
    const facts = (changed: string): TermsFacts => ({ ...good, text: changed, recordedSha256: sha256(changed) });
    expect(termsVersionProblems(facts(text.replace('2030-01-02', '2030-01-03')))).toEqual([
      "the terms' text is dated 2030-01-03, but CURRENT_TERMS.version is 2030-01-02",
    ]);
    expect(termsVersionProblems(facts('Terms\n\nBe kind.\n'))).toEqual(['the terms carry 0 "Effective Date:" lines, not one']);
    expect(termsVersionProblems(facts(`${text}Effective Date: 2030-01-02\n`))).toHaveLength(1);
    // A near miss: the date in a sentence is not the date line.
    expect(termsVersionProblems(facts(`${text}The Effective Date: 1999-01-01 is history.\n`))).toEqual([]);
  });

  it('refuses a missing or empty file, and reads CRLF as LF', () => {
    const file = path.join(dir, 'terms.md');
    expect(() => requiredText(file)).toThrow(/ENOENT/);
    writeFileSync(file, ' \n');
    expect(() => requiredText(file)).toThrow(/is empty/);
    writeFileSync(file, text.replaceAll('\n', '\r\n'));
    expect(requiredText(file)).toBe(text);
  });

  it('the tree agrees', () => {
    const facts: TermsFacts = {
      version: CURRENT_TERMS.version,
      recordedSha256: CURRENT_TERMS.sha256,
      shownDate: TERMS.effectiveDate,
      text: requiredText(TERMS_SOURCE),
    };
    console.info(
      `[source-scan] terms: version ${facts.version}, shown date ${facts.shownDate}, ` +
        `${facts.text.length} characters of text, SHA-256 ${sha256(facts.text).slice(0, 12)}`
    );
    expect(termsVersionProblems(facts)).toEqual([]);
  });
});
