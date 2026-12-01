/**
 * The CORS headers of every `/api/*` response (spec 300, scenario 28).
 * `next.config.ts` `headers()` adds them to responses routes produce; the
 * service-wide middleware adds the same three to the 429s it produces itself
 * (#441, Amendment A3), since a browser reports a response without them as a
 * network failure and the web app's 429 handling would never run. One
 * constant, so the two cannot drift. No imports: `next.config.ts` loads this
 * file outside the app's module graph.
 */
export const API_CORS_HEADERS = [
  { key: 'Access-Control-Allow-Origin', value: '*' },
  { key: 'Access-Control-Allow-Methods', value: 'GET,DELETE,PATCH,POST,PUT,OPTIONS' },
  {
    key: 'Access-Control-Allow-Headers',
    value:
      'Authorization, Content-Type, X-Ansari-Client, X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Date, X-Api-Version',
  },
] as const;
