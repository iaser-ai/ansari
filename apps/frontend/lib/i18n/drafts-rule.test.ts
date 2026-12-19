import { describe, expect, it } from 'vitest';
import { STAGING_API_HOST as SCRIPT_STAGING_HOST, PRODUCTION_API_HOSTS } from '../../scripts/check-web-env.mjs';
import { STAGING_API_HOST, nativeShowsDrafts, webShowsDrafts } from './drafts-rule';

describe('the draft switch fails closed', () => {
  it('has one staging host: the default API host, the same constant the web build guard names', () => {
    expect(STAGING_API_HOST).toBe('api-staging.askansari.ai');
    expect(STAGING_API_HOST).toBe(SCRIPT_STAGING_HOST);
    expect(PRODUCTION_API_HOSTS).not.toContain(STAGING_API_HOST);
  });

  describe('native', () => {
    it('shows drafts in a development bundle', () => {
      expect(nativeShowsDrafts(true, null)).toBe(true);
    });

    it.each(['development', 'preview'])('shows drafts on the %s channel', (channel) => {
      expect(nativeShowsDrafts(false, channel)).toBe(true);
    });

    it.each([
      ['production', 'production'],
      ['an empty channel', ''],
      ['no channel', null],
      ['an undefined channel', undefined],
      ['an unknown channel', 'staging'],
      ['a near miss', 'Preview'],
    ])('shows none on %s', (_label, channel) => {
      expect(nativeShowsDrafts(false, channel)).toBe(false);
    });
  });

  describe('web', () => {
    it('shows drafts in a bundle built against the staging API', () => {
      expect(webShowsDrafts('https://api-staging.askansari.ai', 'staging.askansari.ai')).toBe(true);
    });

    it.each(['localhost', '127.0.0.1', '[::1]'])('shows drafts on a dev server at %s', (host) => {
      expect(webShowsDrafts('https://api.askansari.ai', host)).toBe(true);
    });

    it.each([
      ['production', 'https://api.askansari.ai', 'askansari.ai'],
      ['the second production domain', 'https://api-35.ansari.chat', 'ansari.chat'],
      ['an unknown API host', 'https://api.example.com', 'example.com'],
      ['a staging look-alike', 'https://api-staging.askansari.ai.evil.example', 'evil.example'],
      ['an unparseable API URL', 'not a url', 'askansari.ai'],
      ['no page host', 'https://api.askansari.ai', undefined],
      ['a localhost look-alike', 'https://api.askansari.ai', 'localhost.example.com'],
    ])('shows none on %s', (_label, api, page) => {
      expect(webShowsDrafts(api, page)).toBe(false);
    });
  });
});
