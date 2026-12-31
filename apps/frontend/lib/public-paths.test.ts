import { describe, expect, it } from 'vitest';
import { ACCOUNT_PATHS, isPublicPath, isTermsStepFreePath, phoneTopOf } from '@/lib/public-paths';

describe('isPublicPath', () => {
  it('matches a shared thread, the two reset pages and account deletion', () => {
    expect(isPublicPath('/share/d4757c81-660b-47f1-b178-095492dc2920')).toBe(true);
    expect(isPublicPath('/forgot-password')).toBe(true);
    expect(isPublicPath('/reset-password')).toBe(true);
    expect(isPublicPath('/delete-account')).toBe(true);
  });

  it('matches nothing else (near-misses included)', () => {
    for (const path of ['/', '/chat/x', '/share', '/delete-account-x', '/reset-password-x', '/forgot', '/login', '/about']) {
      expect(isPublicPath(path)).toBe(false);
    }
  });
});

describe('phoneTopOf (#549)', () => {
  it('knows the pages with a back bar, the shared thread with nothing, and the disc elsewhere', () => {
    for (const path of ['/about', '/terms', '/privacy', ...ACCOUNT_PATHS]) expect(phoneTopOf(path)).toBe('bar');
    expect(phoneTopOf('/share/x')).toBe('bare');
    for (const path of ['/', '/chat/x', '/chat/about', '/share']) expect(phoneTopOf(path)).toBe('disc');
  });
});

describe('isTermsStepFreePath (#484)', () => {
  it('matches every public page, the terms and the Privacy Policy', () => {
    for (const path of [
      '/share/d4757c81-660b-47f1-b178-095492dc2920',
      '/forgot-password',
      '/reset-password',
      '/delete-account',
      '/terms',
      '/privacy',
    ]) {
      expect(isTermsStepFreePath(path)).toBe(true);
    }
  });

  it('matches nothing else (near-misses included)', () => {
    for (const path of ['/', '/chat/x', '/about', '/login', '/terms-x', '/privacy/x', '/share']) {
      expect(isTermsStepFreePath(path)).toBe(false);
    }
  });

  it('the terms and the Privacy Policy are not public pages: they show the rail and the account corner', () => {
    expect(isPublicPath('/terms')).toBe(false);
    expect(isPublicPath('/privacy')).toBe(false);
  });
});
