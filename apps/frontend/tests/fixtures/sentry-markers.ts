/**
 * What must never be in an error report (#468, W2). Each value is made up and
 * recognisable, on the shape of the real thing. The unit tests and the browser
 * check plant these and then search the bytes that were sent.
 */
export const MARKERS = {
  question: 'marker-question what breaks the fast',
  answer: 'marker-answer eating on purpose',
  email: 'marker.reader@example.org',
  accessToken: 'eyJhbGciOiJFZERTQSJ9.bWFya2VyLWFjY2Vzcw.c2lnbmF0dXJl',
  refreshToken: 'markerRefresh7Qm2Zx9Kd4',
  googleIdToken: 'eyJhbGciOiJSUzI1NiJ9.bWFya2VyLWdvb2dsZQ.c2lnbmF0dXJl',
  appleIdToken: 'eyJhbGciOiJSUzI1NiJ9.bWFya2VyLWFwcGxl.c2lnbmF0dXJl',
  nonce: 'markernonce5f2c81d09ab34e67',
  appleCode: 'c5f0marker9d2e4b8a.0.srtuv.Ab3-xY_z',
  authorization: 'Bearer marker-authorization-header',
  resetToken: 'markerResetTokenAb12Cd34Ef56Gh78',
  shareId: 'd4757c81-660b-47f1-b178-095492dc2920',
} as const;

/** The names of the markers found in a text. */
export function markersIn(text: string): string[] {
  return Object.entries(MARKERS)
    .filter(([, value]) => text.includes(value) || text.includes(encodeURIComponent(value)))
    .map(([name]) => name);
}
