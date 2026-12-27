import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import project from '../plugins/crash-reporting/project.json';
import { projectProblems } from './check-sentry-project.mjs';

// Made from Sentry's documented example and its serializer, with the values that
// the project must have. The rules have the form that Sentry's settings page
// writes. Not recorded from the real project: nobody here has access to it.
const ANSWER = readFileSync(new URL('../tests/fixtures/sentry-project.json', import.meta.url), 'utf8');
const LIST = JSON.parse(readFileSync(new URL('./sentry-project/rules.json', import.meta.url), 'utf8'));

const answer = (change = () => {}) => {
  const value = JSON.parse(ANSWER);
  change(value);
  return value;
};
/** The same with a change to the deletion rules, which Sentry keeps as a text. */
const rules = (change) =>
  answer((value) => {
    const config = JSON.parse(value.relayPiiConfig);
    change(config);
    value.relayPiiConfig = JSON.stringify(config);
  });
const problems = (value) => projectProblems(value, project);

describe('the list', () => {
  it('names nothing that the owner decided to keep', () => {
    expect(LIST.remove.filter((selector) => /locale|timezone|permissions/.test(selector))).toEqual([]);
    // Nor a part of the report that holds them, or the stack traces, tags and update.
    for (const whole of ['**', 'contexts', 'contexts.**', 'contexts.device', 'contexts.device.**', 'contexts.app', 'contexts.app.**', 'exception.**', 'tags.**']) {
      expect(LIST.remove).not.toContain(whole);
    }
  });

  it.each(['contexts.device.boot_time', 'contexts.device.name'])('names %s', (selector) => {
    expect(LIST.remove).toContain(selector);
  });

  it('does not filter the releases of this app', () => {
    const { ios, android, version } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo;
    // As Sentry compares: a star is any text, and the whole release must fit.
    const filtered = (release) => LIST.releases.some((filter) => new RegExp(`^${filter.split('*').map((part) => part.replace(/[^\w]/g, '\\$&')).join('.*')}$`, 'i').test(release));
    for (const id of [ios.bundleIdentifier, android.package]) {
      expect(filtered(`${id}@${version}+1`)).toBe(false);
      // The control: the legacy app's are, by the same reading.
      for (const old of ['1.0.0+1', '2.3.4+56', '3.5.0+1']) expect(filtered(`${id}@${old}`)).toBe(true);
    }
  });

  it('has no selector twice', () => {
    expect(new Set(LIST.remove).size).toBe(LIST.remove.length);
  });
});

describe('the comparison', () => {
  it('finds nothing when all is as listed', () => {
    expect(problems(answer())).toEqual([]);
  });

  it('does not mind other numbers or another order of the rules', () => {
    const value = rules((config) => {
      const selectors = Object.keys(config.applications).reverse();
      config.rules = Object.fromEntries(selectors.map((_, i) => [`${i + 40}`, { redaction: { method: 'remove' }, type: 'anything' }]));
      config.applications = Object.fromEntries(selectors.map((selector, i) => [selector, [`${i + 40}`]]));
      config.vars = { hashKey: null };
    });
    expect(problems(value)).toEqual([]);
  });

  it.each(LIST.remove)('finds that the rule for %s is missing', (selector) => {
    const value = rules((config) => {
      delete config.rules[config.applications[selector][0]];
      delete config.applications[selector];
    });
    expect(problems(value)).toEqual([`missing rule: remove anything from ${JSON.stringify(selector)}`]);
  });

  it.each([null, ''])('finds every rule missing when there is none: %j', (none) => {
    const found = problems(answer((value) => (value.relayPiiConfig = none)));
    expect(found).toHaveLength(LIST.remove.length);
    expect(found.every((line) => line.startsWith('missing rule: '))).toBe(true);
  });

  it.each([
    ['another method', (config) => (config.rules['4'].redaction.method = 'mask'), 'mask anything'],
    ['another type', (config) => (config.rules['4'].type = 'email'), 'remove email'],
    ['another option', (config) => (config.rules['4'].pattern = 'x'), 'remove anything, with more options'],
    ['another option of the method', (config) => (config.rules['4'].redaction.text = 'x'), 'remove anything, with more options'],
    ['no method', (config) => delete config.rules['4'].redaction, 'something unknown'],
    // As a text these two would read like the right ones.
    ['a method that is a list', (config) => (config.rules['4'].redaction.method = ['remove']), 'something unknown'],
    ['a type that is a list', (config) => (config.rules['4'].type = ['anything']), 'something unknown'],
    ['a second rule', (config) => config.applications["contexts.'user info'"].push('5'), 'remove anything + remove anything'],
    ['a rule that is not there', (config) => (config.applications["contexts.'user info'"] = ['@email:mask']), 'built-in @email:mask'],
  ])('finds a changed rule: %s', (_name, change, what) => {
    expect(problems(rules(change)).filter((line) => !line.startsWith('rule without a place'))).toEqual([
      `changed rule: ${JSON.stringify(what)} instead of "remove anything" from "contexts.'user info'"`,
    ]);
  });

  it('finds a rule whose place lost its number', () => {
    expect(problems(rules((config) => (config.applications.extra = [])))).toEqual([
      'missing rule: remove anything from "extra"',
      'rule without a place: "remove anything", number "10"',
    ]);
  });

  it('finds an added rule', () => {
    expect(problems(rules((config) => (config.applications['tags.**'] = ['0'])))).toEqual([
      'rule that is not on the list: "remove anything" from "tags.**"',
    ]);
  });

  it('finds an unknown part of the rules', () => {
    expect(problems(rules((config) => (config.later = {})))).toEqual(['unknown part of the deletion rules: "later"']);
  });

  it.each(['scrubIPAddresses', 'dataScrubber', 'dataScrubberDefaults'])('finds %s off', (name) => {
    expect(problems(answer((value) => (value[name] = false)))).toEqual([`${name} is off, and must be on`]);
  });

  it.each([[1, 'is 1'], [-1, 'is -1'], [null, "follows the organization's setting"]])('finds raw crashes kept as attachments: %j', (value, text) => {
    expect(problems(answer((v) => (v.storeCrashReports = value)))).toEqual([`storeCrashReports ${text}, and must be 0`]);
  });

  it('finds that it was given another project than the one that builds report to', () => {
    expect(problems(answer((value) => (value.id = '42')))).toEqual([`the project's id is "42", and builds report to the project "${project.id}"`]);
    expect(problems(answer((value) => delete value.id))).toEqual(['the answer lacks the setting id, or has it in another form']);
  });

  it('finds a field that the scrubbers must leave alone', () => {
    expect(problems(answer((value) => (value.safeFields = ['email'])))).toEqual([
      'entry of safeFields that is not on the list: "email"',
    ]);
  });

  it('finds a missing and an added release filter', () => {
    const value = answer((v) => (v.options['filters:releases'] = 'chat.ansari.app@1.*\r\n\nchat.ansari.app@3.*\nchat.ansari.app@4.*\n'));
    expect(problems(value)).toEqual([
      'missing release filter: "chat.ansari.app@2.*"',
      'release filter that is not on the list: "chat.ansari.app@4.*"',
    ]);
    expect(problems(answer((v) => (v.options['filters:releases'] = '')))).toHaveLength(3);
  });

  it.each([...Object.keys(LIST.settings), 'relayPiiConfig'])('fails when the answer lacks %s, or has it in another form', (name) => {
    const line = `the answer lacks the setting ${name}, or has it in another form`;
    expect(problems(answer((value) => delete value[name]))).toEqual([line]);
    expect(problems(answer((value) => (value[name] = { other: 1 })))).toEqual([line]);
  });

  it.each([
    ['the filter', (value) => delete value.options['filters:releases']],
    ['the options', (value) => delete value.options],
    ['a text', (value) => (value.options['filters:releases'] = ['chat.ansari.app@1.*'])],
  ])('fails when the answer lacks %s of the releases', (_name, change) => {
    expect(problems(answer(change))).toEqual(['the answer lacks the setting filters:releases, or has it in another form']);
  });

  it.each(['{', '[]', 'null', '7'])('fails when the rules are not readable: %s', (text) => {
    expect(problems(answer((value) => (value.relayPiiConfig = text)))).toEqual([
      'the deletion rules (relayPiiConfig) are not readable',
    ]);
  });

  it.each(['{"rules":[]}', '{"applications":[]}', '{"applications":{"extra":"0"}}', '{"applications":{"extra":[0]}}'])(
    'fails when the rules have another form: %s',
    (text) => {
      expect(problems(answer((value) => (value.relayPiiConfig = text)))).toEqual([
        'the deletion rules (relayPiiConfig) have another form than expected',
      ]);
    },
  );

  it.each([null, [], 'x', {}, answer((value) => (value.slug = 'another'))])('fails for an answer of something else', (value) => {
    expect(problems(value)).toEqual(['the answer is not that of the project "ansari-app"']);
  });
});

describe('the script', () => {
  const TOKEN = 'made-up-read-token-534-not-a-secret';
  const script = fileURLToPath(new URL('./check-sentry-project.mjs', import.meta.url));
  let server;
  let url;
  let reply;
  let asked;

  beforeAll(async () => {
    server = createServer((request, response) => {
      asked.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
      reply(response);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  /** The committed project, at the server of this test. */
  const HERE = () => ({ SENTRY_ORG: project.organization, SENTRY_PROJECT: project.project, SENTRY_URL: url, SENTRY_DSN_PROJECT: `${project.ingest}/${project.id}` });
  const run = (respond, env = {}) => {
    asked = [];
    reply = respond;
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        [script],
        { env: { PATH: process.env.PATH, ...HERE(), SENTRY_READ_TOKEN: TOKEN, ...env } },
        (error, stdout, stderr) => resolve({ status: error ? error.code : 0, output: stdout + stderr }),
      );
    });
  };
  const send = (status, body, headers) => (response) => response.writeHead(status, headers).end(body);
  const leaks = (output) => output.includes(TOKEN);

  it('passes, reads one address with the token, and does not show it', async () => {
    const result = await run(send(200, ANSWER));
    expect(result).toEqual({
      status: 0,
      output: 'check-sentry-project: ansari-project-llc/ansari-app is as listed: 14 deletion rules, 5 settings, 3 release filters\n',
    });
    expect(asked).toEqual([{ method: 'GET', url: '/api/0/projects/ansari-project-llc/ansari-app/', authorization: `Bearer ${TOKEN}` }]);
  });

  it('asks for the project of a self-hoster', async () => {
    const own = JSON.stringify(answer((value) => Object.assign(value, { slug: 'mine', id: '7' })));
    const result = await run(send(200, own), { SENTRY_ORG: 'us', SENTRY_PROJECT: 'mine', SENTRY_URL: `${url}/sentry`, SENTRY_DSN_PROJECT: 'sentry.example/7' });
    expect(result.status).toBe(0);
    expect(asked[0].url).toBe('/sentry/api/0/projects/us/mine/');
  });

  const echo = JSON.stringify({ detail: TOKEN });
  it.each([
    ['a difference', send(200, JSON.stringify(answer((value) => (value.scrubIPAddresses = false)))), 'scrubIPAddresses is off'],
    ['a refused token', send(401, echo), 'status 401'],
    ['a missing right', send(403, echo), 'status 403'],
    ['another address', send(302, echo, { Location: '/elsewhere' }), 'status 302'],
    ['a broken answer', send(200, `{"${TOKEN}`), 'could not be read'],
    ['an answer that says something else', send(200, echo), 'not that of the project'],
    ['rules that cannot be read', send(200, JSON.stringify(answer((value) => (value.relayPiiConfig = TOKEN)))), 'not readable'],
    ['a connection that ends', (response) => response.destroy(), 'could not be reached'],
  ])('fails on %s and does not show the token', async (_name, respond, text) => {
    const result = await run(respond);
    expect(result.status).toBe(1);
    expect(result.output).toContain(text);
    expect(leaks(result.output)).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it.each([
    ['no token', { SENTRY_READ_TOKEN: ' ' }, 'unset or empty'],
    ['a token with a line break', { SENTRY_READ_TOKEN: `${TOKEN}\n${TOKEN}` }, 'a sign that no token has'],
    ['an address without encryption', { SENTRY_URL: 'http://sentry.example/' }, 'begins with https://'],
    ['no address', { SENTRY_URL: TOKEN }, 'begins with https://'],
    ['an address alone', { SENTRY_ORG: '', SENTRY_PROJECT: '', SENTRY_DSN_PROJECT: '' }, 'go together'],
  ])('asks nobody with %s, and does not show the token', async (_name, env, text) => {
    const result = await run(send(200, ANSWER), env);
    expect(result.status).toBe(1);
    expect(result.output).toContain(text);
    expect(leaks(result.output)).toBe(false);
    expect(asked).toEqual([]);
  });

  it('the search for the token finds one that is shown', async () => {
    const shown = answer((value) => (value.safeFields = [TOKEN]));
    expect(leaks((await run(send(200, JSON.stringify(shown)))).output)).toBe(true);
  });
});
