/** How many digits the service mails (`otpLength` in packages/auth). */
export const CODE_LENGTH = 6;

/** The zeros of the digits people type a code with: European, Arabic and Persian (Urdu). */
const ZEROS = [0x30, 0x660, 0x6f0];

/**
 * What was typed or pasted, as a code: its digits as 0-9, six at most. An
 * Arabic or Persian keyboard types digits of its own, and a code copied from a
 * mail can bring spaces, dashes or words along.
 */
export function codeDigits(typed: string): string {
  let digits = '';
  for (const char of typed) {
    const point = char.codePointAt(0)!;
    const zero = ZEROS.find((first) => point >= first && point <= first + 9);
    if (zero !== undefined) digits += point - zero;
  }
  return digits.slice(0, CODE_LENGTH);
}
