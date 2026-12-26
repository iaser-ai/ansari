/**
 * Where the end-to-end suite serves things. The API and auth addresses are baked
 * into the export (`export.mjs`), so the ports are fixed. All three are different
 * origins, as in production, so every API request is cross-origin.
 *
 * `localhost`, not `127.0.0.1`: the app needs a secure context (Web Crypto, the
 * tabs' lock), and both browsers give `localhost` one.
 */
export const PORTS = { site: 4730, api: 4731, auth: 4732 };

export const SITE = `http://localhost:${PORTS.site}`;
export const API = `http://localhost:${PORTS.api}`;
export const AUTH = `http://localhost:${PORTS.auth}`;

/** Under `apps/frontend`. Not `dist/`, whose addresses are whatever it was last built with. */
export const EXPORT_DIR = 'dist-e2e';
