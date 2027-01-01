// Scan 12 (#588): the web app's end-to-end tests run against a stand-in for
// apps/api and apps/auth. A route that is renamed, removed or given another method
// in the service would still be answered by the stand-in, and the tests would pass
// against a service that no longer exists in that shape.
//
// Proven on planted routes and near misses before it is trusted on the tree, and
// prints what it compared. It checks methods and paths, not what an answer holds.
import { describe, expect, it } from 'vitest';
import { requiredText } from './scan';
import { API_ROUTES_DIR, AUTH_SOURCES, SERVICES, STAND_IN, apiRouteFiles, authRoutes, nextRoutes, standInRouteProblems, standInRoutes } from './stand-in-routes';

const AUTH_HANDLER = `(route) => {
      switch (route) {
        case 'POST /api/auth/sign-in/email': { return [200, {}]; }
        case 'GET /api/auth/token': return [200, {}];
      }
      return null;
    }`;
const API_HANDLER = `(route, account) => {
      if (route === 'POST /api/v2/app-check') return [200, {}];
      if (!account) { this.refused.push(route); return [401, {}]; }
      switch (route) {
        case 'GET /api/v2/threads':
          return [200, []];
      }
      const [, method, id, part = ''] = /^(\\w+) \\/api\\/v2\\/threads\\/([^/]+)(\\/documents|\\/chat)?$/.exec(route) ?? [];
      const wanted = \`\${method} \${part}\`;
      if (!['GET ', 'POST /chat'].includes(wanted)) return null;
      if (wanted === 'POST /chat') { this.unexpected.push(\`\${route} with no question\`); return [400, {}]; }
      return [200, { id }];
    }`;
const standIn = (api = API_HANDLER, auth = AUTH_HANDLER) =>
  standInRoutes({
    path: 'backend.ts',
    text: `export class Backend {
  readonly auth: RequestListener = (request, response) =>
    void this.serve(request, response, 'auth', this.sessions, ${auth});
  readonly api: RequestListener = (request, response) =>
    void this.serve(request, response, 'api', this.tokens, ${api});
}`,
  });

const file = (folder: string, ...methods: string[]) => ({
  path: `${API_ROUTES_DIR}/${folder}/route.ts`,
  text: `export const dynamic = 'force-dynamic';\n${methods.map((method) => `export const ${method} = report(async function ${method}() {});`).join('\n')}\n`,
});
const API_FILES = [file('v2/app-check', 'POST'), file('v2/threads', 'GET', 'POST'), file('v2/threads/[id]', 'GET', 'DELETE'), file('v2/threads/[id]/chat', 'POST')];

const AUTH_TEXT = {
  app: "const AUTH_ROUTE = '/api/auth{/*path}';\nfunction createApp() { app.use(ACCOUNT_PATH, accountRouter()); app.all(AUTH_ROUTE, handler); }",
  used: "export const USED_AUTH_PATHS: readonly string[] = ['/sign-in/email', '/token'];",
  inventory: "const INVENTORY: Record<string, string> = { '/sign-in/email': 'POST', '/token': 'GET', '/ok': 'GET' };",
  account: "export const ACCOUNT_PATH = '/api/account';\nfunction make() { router.use(guard); router.get('/me', me); router.post('/apple/revoke', guard); router.post('/apple/revoke', revoke); router.delete('/', gone); }",
};

const problems = ({ api = API_HANDLER, auth = AUTH_HANDLER, files = API_FILES, authText = AUTH_TEXT } = {}) =>
  standInRouteProblems(standIn(api, auth), { api: nextRoutes(files), auth: authRoutes(authText) });

const plant = (source: string, from: string, to: string) => {
  expect(source).toContain(from);
  return source.replace(from, to);
};

describe('scan 12: the stand-in answers only routes the services serve (#588)', () => {
  it('reads every form the stand-in writes a route in, and passes when each is served', () => {
    expect(standIn()).toEqual({
      api: ['GET /api/v2/threads', 'GET /api/v2/threads/[]', 'POST /api/v2/app-check', 'POST /api/v2/threads/[]/chat'],
      auth: ['GET /api/auth/token', 'POST /api/auth/sign-in/email'],
    });
    expect(problems()).toEqual([]);
  });

  it('fails on a planted route that no service has, in each form, and names it', () => {
    const planted: [string, string, string][] = [
      ["'POST /api/v2/app-check'", "'POST /api/v2/nowhere'", 'POST /api/v2/nowhere'],
      ["case 'GET /api/v2/threads':", "case 'GET /api/v2/threads':\n case 'GET /api/v2/nowhere':", 'GET /api/v2/nowhere'],
      ["['GET ',", "['GET ', 'GET /documents',", 'GET /api/v2/threads/[]/documents'],
      ["if (!['GET '", "if (wanted === 'PUT ') return [200, {}];\n if (!['GET '", 'PUT /api/v2/threads/[]'],
    ];
    for (const [from, to, route] of planted) {
      const found = problems({ api: plant(API_HANDLER, from, to) });
      expect(found, route).toHaveLength(1);
      expect(found[0]).toContain(`the stand-in answers \`${route}\`, which apps/api does not serve`);
    }
    expect(problems({ auth: plant(AUTH_HANDLER, '/api/auth/token', '/api/auth/nowhere') })).toEqual([
      'the stand-in answers `GET /api/auth/nowhere`, which apps/auth does not serve',
    ]);
  });

  it('fails on a near miss: another method, a longer or shorter path, a literal where there is a parameter, the other service', () => {
    const served = "'POST /api/v2/app-check'";
    expect(problems({ api: plant(API_HANDLER, served, "'GET /api/v2/app-check'") })).toEqual([
      'the stand-in answers `GET /api/v2/app-check`, which apps/api does not serve (it serves POST /api/v2/app-check)',
    ]);
    for (const miss of ['POST /api/v2/app-checks', 'POST /api/v2/app', 'POST /v2/app-check', 'GET /api/v2/threads/export', 'GET /api/auth/token']) {
      expect(problems({ api: plant(API_HANDLER, served, `'${miss}'`) }), miss).toEqual([`the stand-in answers \`${miss}\`, which apps/api does not serve`]);
    }
  });

  it('fails when the service renames, removes or re-methods a route, and passes once it is back', () => {
    const swap = (index: number, ...replacement: ReturnType<typeof file>[]) => problems({ files: API_FILES.toSpliced(index, 1, ...replacement) });
    expect(swap(3, file('v2/threads/[id]/ask', 'POST'))).toEqual(['the stand-in answers `POST /api/v2/threads/[]/chat`, which apps/api does not serve']);
    expect(swap(3)).toHaveLength(1);
    expect(swap(1, file('v2/threads', 'POST'))).toEqual(['the stand-in answers `GET /api/v2/threads`, which apps/api does not serve (it serves POST /api/v2/threads)']);
    expect(swap(3, file('v2/threads/[id]/chat', 'POST'))).toEqual([]);
    // The parameter's name is not part of the URL.
    expect(swap(2, file('v2/threads/[threadId]', 'GET'))).toEqual([]);

    const auth = (key: keyof typeof AUTH_TEXT, from: string, to: string) => problems({ authText: { ...AUTH_TEXT, [key]: plant(AUTH_TEXT[key], from, to) } });
    expect(auth('inventory', "'/token': 'GET'", "'/token': 'POST'")).toHaveLength(1);
    expect(auth('used', ", '/token'", '')).toHaveLength(1);
    expect(auth('app', '/api/auth{', '/auth{')).toHaveLength(2);
  });

  it('reads a route file as Next does', () => {
    const [route] = [file('v2/(group)/%5Fdiag/[id]', 'GET')];
    expect(nextRoutes([route!, file('v2/_private', 'GET')])).toEqual(['GET /api/v2/_diag/[]']);
    const text = "// export const PUT = 1;\nexport async function GET() {}\nconst handle = 1;\nexport { handle as POST };\nexport type { DELETE } from './x';\nexport { type HEAD } from './x';\nexport default function OPTIONS() {}\nconst PATCH = 1;\n";
    expect(nextRoutes([{ ...file('v2/forms'), text }])).toEqual(['GET /api/v2/forms', 'POST /api/v2/forms']);
    for (const unknown of ["export * from './x';", 'export const { GET } = handlers;']) {
      expect(() => nextRoutes([{ ...file('v2/forms'), text: unknown }]), unknown).toThrow(/cannot read/);
    }
    for (const folder of ['v2/files/[...slug]', 'v2/files/[[...slug]]', 'v2/[...slug]/raw']) {
      expect(() => nextRoutes([file(folder, 'GET')]), folder).toThrow(/cannot read this folder/);
    }
    expect(() => nextRoutes([file('v2/none')])).toThrow(/no exported HTTP method/);
  });

  it('reads the account routes of apps/auth, and refuses a used path the library does not route', () => {
    expect(authRoutes(AUTH_TEXT)).toEqual(['DELETE /api/account', 'GET /api/account/me', 'GET /api/auth/token', 'POST /api/account/apple/revoke', 'POST /api/auth/sign-in/email']);
    expect(() => authRoutes({ ...AUTH_TEXT, used: "const USED_AUTH_PATHS = ['/gone'];" })).toThrow(/not in INVENTORY/);
    expect(() => authRoutes({ ...AUTH_TEXT, used: '' })).toThrow(/no constant USED_AUTH_PATHS/);
    expect(() => authRoutes({ ...AUTH_TEXT, account: "const ACCOUNT_PATH = '/api/account';" })).toThrow(/0 account routes/);
  });

  it('fails when apps/auth no longer mounts a router for every method, or at all', () => {
    const app = (from: string, to: string) => () => authRoutes({ ...AUTH_TEXT, app: plant(AUTH_TEXT.app, from, to) });
    expect(app('app.all(AUTH_ROUTE', 'app.post(AUTH_ROUTE')).toThrow(/no `app\.all\(AUTH_ROUTE/);
    expect(app('app.use(ACCOUNT_PATH, accountRouter());', '')).toThrow(/no `app\.use\(ACCOUNT_PATH/);
  });

  it('fails on a route it cannot read, rather than leaving it out', () => {
    const before = 'switch (route) {';
    for (const unknown of [
      "if (route.startsWith('GET /api/v2/')) return [200, {}];",
      "if (route !== 'GET /api/v2/x') return null;",
      'if (known.has(route)) return [200, {}];',
      'const [asked = route] = [];',
      "if (/^GET /.exec(route)) return [200, {}];",
      "if (route === 'GET *') return [200, {}];",
      "if (method === 'DELETE') return [200, {}];",
      "if (wanted.startsWith('GET')) return [200, {}];",
      "if (id === 'export') return [200, {}];",
      "if ('export' !== id) return null;",
      "switch (id) { case 'export': return [200, {}]; }",
      "if (['export'].includes(id)) return [200, {}];",
      "if (/^export$/.test(id)) return [200, {}];",
      "if (id.startsWith('export')) return [200, {}];",
      "if (wanted === 'GET /share') return [200, {}];",
    ]) {
      expect(() => standIn(plant(API_HANDLER, before, `${unknown}\n${before}`)), unknown).toThrow(/cannot read/);
    }
    expect(() => standIn(plant(API_HANDLER, "part = ''", "part = '/documents'"))).toThrow(/its match is not taken/);
    expect(() => standIn(plant(API_HANDLER, '(![', '(+['))).toThrow(/cannot read/);
    // A near miss: the id as a value, to find the thread by.
    const found = "if (!account.threads.find((one) => one.id === id)) return [404, {}];";
    expect(standIn(plant(API_HANDLER, before, `${found}\n${before}`))).toEqual(standIn());
    const unguarded = plant(API_HANDLER, "if (!['GET ', 'POST /chat'].includes(wanted)) return null;", '');
    expect(() => standIn(unguarded)).toThrow(/0 lists of what is answered/);
    expect(() => standIn(plant(API_HANDLER, "return [200, []];\n", 'return [200, []];\n default: return [200, {}];\n'))).toThrow(/not `case/);
    expect(() => standIn(API_HANDLER, plant(AUTH_HANDLER, 'return null;', 'return [200, {}];'))).toThrow(/does not end in `return null`/);
  });

  it('fails when there is nothing to compare', () => {
    const some = { api: ['GET /a'], auth: ['GET /b'] };
    expect(standInRouteProblems({ api: [], auth: [] }, some)).toHaveLength(2);
    expect(standInRouteProblems(some, { api: [], auth: [] })).toHaveLength(2);
    expect(() => standInRoutes({ path: 'backend.ts', text: 'export class Backend {}' })).toThrow(/no listener for api and auth/);
    expect(problems({ auth: '(route) => { return null; }' })).toEqual(['the stand-in answers no route of apps/auth: the scan compared nothing']);
  });

  it('the tree agrees', () => {
    const answered = standInRoutes({ path: STAND_IN, text: requiredText(STAND_IN) });
    const files = apiRouteFiles();
    const served = {
      api: nextRoutes(files),
      auth: authRoutes({
        app: requiredText(AUTH_SOURCES.app),
        used: requiredText(AUTH_SOURCES.used),
        inventory: requiredText(AUTH_SOURCES.inventory),
        account: requiredText(AUTH_SOURCES.account),
      }),
    };
    for (const service of SERVICES) {
      console.info(
        `[source-scan] stand-in routes: ${answered[service].length} answered for apps/${service}, which serves ${served[service].length}` +
          `${service === 'api' ? ` in ${files.length} route files` : ' that our clients call'}:\n  ${answered[service].join('\n  ')}`
      );
    }
    expect(answered.api.length).toBeGreaterThanOrEqual(5);
    expect(answered.auth.length).toBeGreaterThanOrEqual(3);
    expect(files.length).toBeGreaterThan(15);
    expect(standInRouteProblems(answered, served)).toEqual([]);

    // Each of them counts: without it in the service, the scan names it.
    for (const service of SERVICES) {
      for (const route of answered[service]) {
        const without = { ...served, [service]: served[service].filter((one) => one !== route) };
        expect(standInRouteProblems(answered, without).map((problem) => problem.split('`')[1])).toEqual([route]);
      }
    }
  });
});
