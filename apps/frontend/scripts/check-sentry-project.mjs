/**
 * Compares the settings of the Sentry project with the list in the repository,
 * scripts/sentry-project/rules.json (#534). It only reads:
 *
 *   SENTRY_READ_TOKEN=… node scripts/check-sentry-project.mjs
 *
 * What a native crash must not keep is deleted by rules in Sentry's settings,
 * which no review sees. So this is run before every release, once a week, and
 * after a change in the project. Any difference fails, in both directions, and
 * so does an answer that lacks a setting.
 *
 * The token needs `project:read` and nothing else. It comes from the environment
 * of this one run: not from a file, not from EAS. It is never printed, and
 * neither is an answer or the text of an error, which could quote it.
 *
 * It also holds that the project is the one that the phones' builds may report
 * to (plugins/crash-reporting/project.json). A self-hoster names their own with
 * the same four variables as for a build.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { sentryProject } from '../plugins/crash-reporting/sentry-project.js';

const LIST = JSON.parse(readFileSync(new URL('./sentry-project/rules.json', import.meta.url), 'utf8'));
const RELEASES = 'filters:releases';
const TIMEOUT_MS = 30_000;

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isTexts = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
/** Quoted, so that a strange name cannot pass for a line of this script. */
const show = (value) => JSON.stringify(value);

/** What a rule does, in the words of Sentry's own settings; `remove anything` is ours. */
function action(rule) {
  if (!isObject(rule) || !isObject(rule.redaction) || !isTexts([rule.type, rule.redaction.method])) return 'something unknown';
  const plain = Object.keys(rule).length === 2 && Object.keys(rule.redaction).length === 1;
  return `${rule.redaction.method} ${rule.type}${plain ? '' : ', with more options'}`;
}
const REMOVE = 'remove anything';

/** Differences in the deletion rules, by selector: Sentry numbers the rules itself. */
function ruleProblems(text, selectors) {
  let config = { rules: {}, applications: {} };
  // Without any rule, Sentry gives null or an empty text.
  if (text !== null && text !== '') {
    try {
      config = JSON.parse(text);
    } catch {
      return ['the deletion rules (relayPiiConfig) are not readable'];
    }
    if (!isObject(config)) return ['the deletion rules (relayPiiConfig) are not readable'];
  }
  const { rules = {}, applications = {}, vars: _vars, ...others } = config;
  if (!isObject(rules) || !isObject(applications) || !Object.values(applications).every(isTexts)) {
    return ['the deletion rules (relayPiiConfig) have another form than expected'];
  }

  const problems = Object.keys(others).map((name) => `unknown part of the deletion rules: ${show(name)}`);
  const used = new Set();
  const found = new Map();
  for (const [selector, ids] of Object.entries(applications)) {
    ids.forEach((id) => used.add(id));
    // An id without a rule here is one of Sentry's built-in rules.
    if (ids.length) found.set(selector, ids.map((id) => (Object.hasOwn(rules, id) ? action(rules[id]) : `built-in ${id}`)).join(' + '));
  }
  for (const selector of selectors) {
    const what = found.get(selector);
    if (what === undefined) problems.push(`missing rule: ${REMOVE} from ${show(selector)}`);
    else if (what !== REMOVE) problems.push(`changed rule: ${show(what)} instead of ${show(REMOVE)} from ${show(selector)}`);
  }
  for (const [selector, what] of found) {
    if (!selectors.includes(selector)) problems.push(`rule that is not on the list: ${show(what)} from ${show(selector)}`);
  }
  for (const id of Object.keys(rules)) {
    if (!used.has(id)) problems.push(`rule without a place: ${show(action(rules[id]))}, number ${show(id)}`);
  }
  return problems;
}

/** Missing and added entries of a list whose order means nothing. */
function listProblems(what, found, wanted) {
  return [
    ...wanted.filter((item) => !found.includes(item)).map((item) => `missing ${what}: ${show(item)}`),
    ...found.filter((item) => !wanted.includes(item)).map((item) => `${what} that is not on the list: ${show(item)}`),
  ];
}

/**
 * @param {unknown} answer Sentry's answer for the project
 * @param {{ project: string, id: string }} asked the project that was asked for
 * @returns {string[]} every difference, by name; none when all is as listed
 */
export function projectProblems(answer, { project, id }, list = LIST) {
  if (!isObject(answer) || answer.slug !== project) return [`the answer is not that of the project ${show(project)}`];
  const problems = [];
  const lacks = (name) => problems.push(`the answer lacks the setting ${name}, or has it in another form`);

  if (typeof answer.id !== 'string') lacks('id');
  else if (answer.id !== id) problems.push(`the project's id is ${show(answer.id)}, and builds report to the project ${show(id)}`);

  for (const [name, wanted] of Object.entries(list.settings)) {
    const value = answer[name];
    if (Array.isArray(wanted)) {
      if (isTexts(value)) problems.push(...listProblems(`entry of ${name}`, value, wanted));
      else lacks(name);
    } else if (typeof wanted === 'number') {
      // Null is Sentry's way to say that the organization decides, which is not known here.
      if (value !== null && typeof value !== 'number') lacks(name);
      else if (value !== wanted) problems.push(`${name} ${value === null ? "follows the organization's setting" : `is ${value}`}, and must be ${wanted}`);
    } else if (typeof value !== 'boolean') lacks(name);
    else if (value !== wanted) problems.push(`${name} is ${value ? 'on' : 'off'}, and must be ${wanted ? 'on' : 'off'}`);
  }

  const rules = answer.relayPiiConfig;
  if (rules === null || typeof rules === 'string') problems.push(...ruleProblems(rules, list.remove));
  else lacks('relayPiiConfig');

  const releases = isObject(answer.options) ? answer.options[RELEASES] : undefined;
  if (typeof releases !== 'string') lacks(RELEASES);
  else {
    const patterns = releases.split('\n').map((line) => line.trim()).filter(Boolean);
    problems.push(...listProblems('release filter', patterns, list.releases));
  }
  return problems;
}

/** The project to ask for; the text of its errors is ours and shows no value. */
function askedProject(env) {
  try {
    return sentryProject(env);
  } catch (error) {
    throw new Refused(error.message);
  }
}

function projectUrl({ url, organization, project }) {
  const base = new URL(url);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return new URL(`api/0/projects/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/`, base);
}

/** Only errors of this class are shown with their text: it is written here. */
class Refused extends Error {}

async function read(url, token) {
  let response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      // A renamed project answers with another address. The list is for this one.
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Refused('Sentry could not be reached. Nothing was compared.');
  }
  if (response.status !== 200) {
    throw new Refused(`Sentry answered with the status ${response.status}. Nothing was compared.`);
  }
  try {
    return await response.json();
  } catch {
    throw new Refused('The answer of Sentry could not be read. Nothing was compared.');
  }
}

async function main(env) {
  const token = env.SENTRY_READ_TOKEN?.trim();
  if (!token) throw new Refused('SENTRY_READ_TOKEN is unset or empty.');
  // fetch would quote it in its error.
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Refused('SENTRY_READ_TOKEN holds a sign that no token has.');
  const asked = askedProject(env);
  const name = `${asked.organization}/${asked.project}`;

  const problems = projectProblems(await read(projectUrl(asked), token), asked);
  if (problems.length) {
    throw new Refused(`${name} differs from scripts/sentry-project/rules.json:\n${problems.map((line) => `  - ${line}`).join('\n')}`);
  }
  console.log(
    `check-sentry-project: ${name} is as listed: ${LIST.remove.length} deletion rules, ` +
      `${Object.keys(LIST.settings).length} settings, ${LIST.releases.length} release filters`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await main(process.env);
  } catch (error) {
    console.error(`check-sentry-project: ${error instanceof Refused ? error.message : 'failed for an unknown reason. Nothing was compared.'}`);
    process.exitCode = 1;
  }
}
