import { isSharePath } from '@/lib/share-link';

/**
 * The pages that need no identity: a shared thread (`isSharePath`), the two
 * halves of a password reset (#304), and account deletion (#306: the address
 * listed with the app stores, so a store reviewer or a mailed link arrives
 * with nothing stored). Each renders while the session is
 * still being restored, and shows no rail and no account chrome (they are the
 * viewer's own threads and identity). The update notice (#530) does show on
 * them: it is about the installed app, not about who is reading (#549).
 */
export const ACCOUNT_PATHS = ['/forgot-password', '/reset-password', '/delete-account'] as const;

export function isPublicPath(path: string): boolean {
  return isSharePath(path) || (ACCOUNT_PATHS as readonly string[]).includes(path);
}

/**
 * What a phone's page has at its top: the back bar (the reading pages and the
 * account pages), nothing (a shared thread), or the app's floating disc.
 */
export function phoneTopOf(path: string): 'bar' | 'disc' | 'bare' {
  if (isSharePath(path)) return 'bare';
  const barred: readonly string[] = ['/about', '/terms', '/privacy', ...ACCOUNT_PATHS];
  return barred.includes(path) ? 'bar' : 'disc';
}

/**
 * The pages the agreement step does not cover (#484): the public pages, and
 * the two texts its own card links to, which have to be readable before
 * agreeing.
 */
export function isTermsStepFreePath(path: string): boolean {
  return isPublicPath(path) || path === '/terms' || path === '/privacy';
}
