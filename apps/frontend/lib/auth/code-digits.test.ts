import { describe, expect, it } from 'vitest';
import { codeDigits } from '@/lib/auth/code-digits';

describe('codeDigits', () => {
  it.each([
    ['as typed', '123456', '123456'],
    ['a code that starts with 0', '012345', '012345'],
    ['spaces and dashes', ' 123-4 56\n', '123456'],
    ['Arabic digits', '٠١٢٣٤٥', '012345'],
    ['the last Arabic digits', '٦٧٨٩', '6789'],
    ['Persian and Urdu digits', '۴۵۶۷۸۹', '456789'],
    ['the first Persian digits', '۰۱۲۳', '0123'],
    ['two kinds at once', '12٣٤۵۶', '123456'],
    ['the line it was copied with', 'Your code is 123456.', '123456'],
    ['more than six', '12345678', '123456'],
    ['too few', '12', '12'],
    ['no digit', 'abc', ''],
    ['what is beside the digits in each alphabet', '/:\u065f\u066a\u06ef\u06fa', ''],
    ['nothing', '', ''],
  ])('%s', (_what, typed, code) => {
    expect(codeDigits(typed)).toBe(code);
  });
});
