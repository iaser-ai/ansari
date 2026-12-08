import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { APPLE_CANCEL_CODES } from './apple.ios';

/**
 * Where Apple's cancel code comes from (#466, spec section 3), read from the
 * installed packages: `apple.ios.ts` treats only `ERR_REQUEST_CANCELED` (and
 * `1001`) as a cancel. On iOS that code is not a literal anywhere. Expo
 * derives it from the Swift exception's class name. So the chain is pinned:
 * - the `.canceled` authorization error becomes `RequestCanceledException`,
 *   with no custom code;
 * - Expo's `code` is `errorCodeFromString(name)`, and the name is the class name;
 * - that function, applied here as written, gives `ERR_REQUEST_CANCELED`.
 * A rename anywhere in the chain fails this test instead of turning a cancel
 * into the "unavailable" line.
 */

const fromApp = createRequire(join(__dirname, '..', '..', '..', 'package.json'));
const appleRoot = dirname(fromApp.resolve('expo-apple-authentication/package.json'));
const coreRoot = dirname(
  createRequire(join(appleRoot, 'package.json')).resolve('expo-modules-core/package.json'),
);
const read = (path: string) => readFileSync(path, 'utf8');

const exceptions = read(join(appleRoot, 'ios', 'AppleAuthenticationExceptions.swift'));
const codedError = read(join(coreRoot, 'ios', 'Core', 'Exceptions', 'CodedError.swift'));
const exception = read(join(coreRoot, 'ios', 'Core', 'Exceptions', 'Exception.swift'));

/** errorCodeFromString, as CodedError.swift writes it. */
function errorCodeFromString(name: string): string {
  const base = name.replace(/(Error|Exception)?(<.*>)?$/, '');
  return `ERR_${base.replace(/(.)([A-Z])/g, '$1_$2').toUpperCase()}`;
}

describe('expo-apple-authentication: the cancel code', () => {
  it('is the version this adapter was written against', () => {
    expect((JSON.parse(read(join(appleRoot, 'package.json'))) as { version: string }).version).toBe('58.0.3');
  });

  it('the cancelled authorization becomes RequestCanceledException, which sets no code of its own', () => {
    expect(exceptions).toMatch(/case \.canceled:\s*return RequestCanceledException\(\)/);
    const body = exceptions.slice(
      exceptions.indexOf('final class RequestCanceledException: Exception'),
      exceptions.indexOf('final class InvalidResponseException'),
    );
    expect(body).toContain('final class RequestCanceledException: Exception');
    expect(body).not.toMatch(/\bcode\b/);
  });

  it("Expo's code is errorCodeFromString of the class name, and that function is as mirrored here", () => {
    expect(exception).toContain('customCode ?? errorCodeFromString(name)');
    expect(exception).toContain('open lazy var name: String = String(describing: Self.self)');
    expect(codedError).toContain('#"(Error|Exception)?(<.*>)?$"#');
    expect(codedError).toContain('pattern: "(.)([A-Z])"');
    expect(codedError).toContain('withTemplate: "$1_$2"');
    expect(codedError).toContain('return "ERR_" + regex');
  });

  it('so the code is ERR_REQUEST_CANCELED, the one apple.ios.ts matches', () => {
    expect(errorCodeFromString('RequestCanceledException')).toBe('ERR_REQUEST_CANCELED');
    expect(APPLE_CANCEL_CODES).toContain('ERR_REQUEST_CANCELED');
  });

  it('the mirror is not vacuous: other names give other codes', () => {
    expect(errorCodeFromString('InvalidResponseException')).toBe('ERR_INVALID_RESPONSE');
    expect(errorCodeFromString('RequestCancelledException')).not.toBe('ERR_REQUEST_CANCELED');
  });
});
