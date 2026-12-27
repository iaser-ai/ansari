import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

// The issue forms and CONTRIBUTING.md are the public front door. GitHub silently
// falls back to a blank issue when a form is invalid, and nothing else in CI
// reads these files — so these tests are the only thing that notices a broken
// form or a security link that drifted to a public channel.
//
// The file also holds the record of which CI checks `develop` requires (issue
// #462) and the tests that keep it in step: with the workflows (every job is on
// one side of the record; no job works on legacy/), with CONTRIBUTING.md and
// with RELEASE.md, which both state the list.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const templateDir = resolve(repoRoot, '.github/ISSUE_TEMPLATE');
const ADVISORY_URL = 'https://github.com/iaser-ai/ansari/security/advisories/new';

type Field = {
  type: string;
  id?: string;
  attributes?: { label?: string; options?: string[] };
  validations?: { required?: boolean };
};
type Form = { name: string; description: string; body: Field[] };

const loadForm = (file: string): Form => parse(readFileSync(resolve(templateDir, file), 'utf8'));
const inputs = (form: Form) => form.body.filter((f) => f.type !== 'markdown');
const requiredIds = (form: Form) =>
  inputs(form)
    .filter((f) => f.validations?.required === true)
    .map((f) => f.id);

// GitHub's heading anchor: lowercase, punctuation dropped, spaces to hyphens.
const slug = (heading: string) =>
  heading
    .replace(/^#+\s*/, '')
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');

// The checks branch protection requires on `develop`, and the jobs that run on
// pull requests without being required. A test cannot read branch
// protection, so THIS LIST IS THE RECORD: it is what
//   gh api repos/iaser-ai/ansari/branches/develop/protection/required_status_checks
// returned on 2026-12-02 (issue #462). When the rule changes, change this list
// in the same pull request; the tests below then fail until CONTRIBUTING.md and
// RELEASE.md say the same. The list can drift from branch protection without
// any test failing: only running that command again shows it.
const REQUIRED_ON_DEVELOP = [
  'gitleaks (secret scan)',
  'api (lint, typecheck, test, build)',
  'auth (lint, typecheck, test, build)',
  'frontend (lint, typecheck)',
  'eval (lint, typecheck, test)',
  'repo scans (lint, typecheck, test)',
  'whatsapp service (lint, typecheck, test, build)',
];
// The one job of `mcp.yml`, of `api-image.yml` and of `frontend-e2e.yml`. Each
// runs only on pull requests that touch its paths; a required check that never
// reports would leave every other pull request pending.
const RUN_BUT_NOT_REQUIRED = [
  'MCP application',
  'API image (upload stage reaches Sentry)',
  'frontend end-to-end (Playwright)',
];
// Both documents also say this of the required checks; the CI workflows block
// below checks that it is true.
const EVERY_JOB_OF_CI = /which are every job of\s+`\.github\/workflows\/ci\.yml`/;
const recordedSplit = { required: [...REQUIRED_ON_DEVELOP].sort(), notRequired: [...RUN_BUT_NOT_REQUIRED].sort() };

// The events a workflow's `on:` names. GitHub accepts one name, a list of
// names, or a map keyed by name.
const triggers = (on: unknown): string[] => {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  return Object.keys((on ?? {}) as object);
};

// The name of every job a pull request can start: the jobs of each workflow
// with a `pull_request` trigger (today ci.yml, mcp.yml, api-image.yml and
// frontend-e2e.yml; the EAS workflows are started by hand).
const emittedChecks = (): string[] => {
  const dir = resolve(repoRoot, '.github/workflows');
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => parse(readFileSync(resolve(dir, f), 'utf8')) as { on: unknown; jobs: Record<string, { name: string }> })
    .filter((workflow) => triggers(workflow.on).includes('pull_request'))
    .flatMap((workflow) => Object.values(workflow.jobs).map((j) => j.name));
};

// A document's passage, on one line: from the line that starts with `opening`
// to the next list item or block quote at any indent, or a blank line.
const passageFrom = (doc: string, opening: string) => {
  const lines = doc.split('\n');
  const start = lines.findIndex((l) => l.startsWith(opening));
  expect(start, `no passage opening with "${opening}"`).toBeGreaterThanOrEqual(0);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^\s*(- |> |$)/.test(l));
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join(' ').replace(/\s+/g, ' ');
};

// The check names a passage puts on each side of the split. It must say "not
// required" exactly once: names before those words are the ones it calls
// required, names after are the rest.
const checksNamed = (doc: string, opening: string) => {
  const passage = passageFrom(doc, opening);
  const sides = passage.split('not required');
  expect(sides.length, 'the passage must say "not required" exactly once').toBe(2);
  // The count the passage states is the length of the record, in words.
  const count = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][REQUIRED_ON_DEVELOP.length];
  expect(sides[0], `the passage must say "${count}" required checks`).toMatch(new RegExp(`\\b${count}\\b[^.]*\\bchecks\\b`));
  const known = [...REQUIRED_ON_DEVELOP, ...RUN_BUT_NOT_REQUIRED, ...emittedChecks()];
  const names = (text: string) => [...new Set(known)].filter((check) => text.includes(`\`${check}\``)).sort();
  return { required: names(sides[0]), notRequired: names(sides[1]) };
};

describe('issue forms', () => {
  it('are YAML forms, not prose templates', () => {
    const files = readdirSync(templateDir).sort();
    expect(files).toEqual(['bug_report.yml', 'config.yml', 'feature_request.yml']);
  });

  it.each(['bug_report.yml', 'feature_request.yml'])('%s satisfies the GitHub form schema basics', (file) => {
    const form = loadForm(file);
    expect(form.name).toBeTruthy();
    expect(form.description).toBeTruthy();
    // GitHub rejects a form with no non-markdown field, duplicate ids, or duplicate labels.
    expect(inputs(form).length).toBeGreaterThan(0);
    const ids = inputs(form).map((f) => f.id);
    const labels = inputs(form).map((f) => f.attributes?.label);
    expect(ids.every(Boolean)).toBe(true);
    expect(labels.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('bug report requires what is needed to reproduce and correlate logs', () => {
    const form = loadForm('bug_report.yml');
    expect(requiredIds(form)).toEqual(['what-happened', 'expected', 'steps', 'surface', 'when']);
    const surface = form.body.find((f) => f.id === 'surface');
    expect(surface?.type).toBe('dropdown');
    expect(surface?.attributes?.options).toEqual(['askansari.ai (web)', 'Mobile app', 'API', 'Self-hosted']);
    // Browser/OS is only relevant for some surfaces, so it must stay optional.
    expect(requiredIds(form)).not.toContain('environment');
  });

  it('feature request requires the problem, not the solution', () => {
    const form = loadForm('feature_request.yml');
    expect(requiredIds(form)).toEqual(['problem', 'who', 'alternatives']);
  });

  it('config keeps blank issues open and routes security privately', () => {
    const config = parse(readFileSync(resolve(templateDir, 'config.yml'), 'utf8'));
    expect(config.blank_issues_enabled).toBe(true);
    const links: { name: string; url: string; about: string }[] = config.contact_links;
    expect(links.every((l) => l.name && l.url && l.about)).toBe(true);
    expect(links.find((l) => /security/i.test(l.name))?.url).toBe(ADVISORY_URL);
    expect(links.some((l) => /question/i.test(l.name))).toBe(true);
  });

  it('config contact links are all https, the only scheme GitHub serves', () => {
    const config = parse(readFileSync(resolve(templateDir, 'config.yml'), 'utf8'));
    const links: { name: string; url: string }[] = config.contact_links;
    // GitHub drops a non-https link (mailto: included) from the chooser without
    // any error, so a link that parses fine here can still never be shown (#261).
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.url, `GitHub will drop "${link.name}"`).toMatch(/^https:\/\//);
    }
  });

  it('the general-question link lands on the section that gives the email address', () => {
    const config = parse(readFileSync(resolve(templateDir, 'config.yml'), 'utf8'));
    const links: { name: string; url: string }[] = config.contact_links;
    const url = new URL(links.find((l) => /question/i.test(l.name))!.url);
    // The file read below is the one the URL names, so moving it breaks this test.
    const prefix = '/iaser-ai/ansari/blob/develop/';
    expect(url.pathname.startsWith(prefix), url.pathname).toBe(true);
    const lines = readFileSync(resolve(repoRoot, url.pathname.slice(prefix.length)), 'utf8').split('\n');
    const start = lines.findIndex((l) => /^#+ /.test(l) && slug(l) === url.hash.slice(1));
    expect(start, `no heading for ${url.hash}`).toBeGreaterThanOrEqual(0);
    // The section ends at the next heading of the same or a higher level.
    const depth = lines[start].match(/^#+/)![0].length;
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => new RegExp(`^#{1,${depth}} `).test(l));
    const section = (end === -1 ? rest : rest.slice(0, end)).join('\n');
    expect(section).toContain('info@iaser.ai');
  });
});

describe('CONTRIBUTING.md', () => {
  const doc = readFileSync(resolve(repoRoot, 'CONTRIBUTING.md'), 'utf8');

  it('sends security reports to private vulnerability reporting', () => {
    expect(doc).toContain(ADVISORY_URL);
  });

  it('only links to repo files that exist', () => {
    const targets = [...doc.matchAll(/\]\((?!https?:|#|mailto:)([^)#]+)/g)].map((m) => m[1]);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      expect(existsSync(resolve(repoRoot, target)), `broken link: ${target}`).toBe(true);
    }
  });

  it('names required CI checks that the workflow actually emits', () => {
    // Every job is on exactly one side of the recorded split, so a job that is
    // added or renamed fails here until the record and the documents say which.
    expect([...emittedChecks()].sort()).toEqual([...REQUIRED_ON_DEVELOP, ...RUN_BUT_NOT_REQUIRED].sort());
    expect(checksNamed(doc, '- CI must be green before a PR can merge')).toEqual(recordedSplit);
    expect(doc).toMatch(EVERY_JOB_OF_CI);
  });

  it('only names secret-scan files that exist', () => {
    for (const file of ['.gitleaksignore', '.gitleaks.toml', '.github/scripts/gitleaks-scan.sh']) {
      expect(existsSync(resolve(repoRoot, file)), `missing: ${file}`).toBe(true);
    }
    expect(doc).toContain('`.gitleaksignore`');
    expect(doc).toContain('`.gitleaks.toml`');
    // The documented PR scan range must match what the scan script actually builds.
    expect(doc).toContain('`origin/develop..HEAD`');
    expect(readFileSync(resolve(repoRoot, '.github/scripts/gitleaks-scan.sh'), 'utf8')).toContain('range="${base}..HEAD"');
  });

  it('keeps the recommended Developing-with-Codev section, and README points at it', () => {
    // README strongly recommends Codev and sends fork contributors here; the
    // section must survive edits and keep saying so.
    expect(doc).toMatch(/^### Developing with Codev \(strongly recommended\)$/m);
    expect(doc).toContain('We strongly recommend developing with [Codev](https://github.com/cluesmith/codev)');
    const readme = readFileSync(resolve(repoRoot, 'README.md'), 'utf8');
    expect(readme).toContain('CONTRIBUTING.md#developing-with-codev-strongly-recommended');
    expect(readme).toMatch(/strongly\s+recommended/);
  });

  it('targets develop and mentions git add -A only to discourage it', () => {
    expect(doc).toMatch(/target `develop`/);
    const lines = doc.split('\n').filter((l) => l.includes('git add -A'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/don't|never|not/i);
  });
});

describe('CI workflows', () => {
  it('reads a pull_request trigger in each shape GitHub accepts', () => {
    expect(triggers('pull_request')).toEqual(['pull_request']);
    expect(triggers(['push', 'pull_request'])).toEqual(['push', 'pull_request']);
    expect(triggers({ pull_request: { paths: ['apps/**'] }, push: null })).toEqual(['pull_request', 'push']);
    expect(triggers(parse('on: [push, pull_request]').on)).toContain('pull_request');
    expect(triggers(parse('on: pull_request').on)).toContain('pull_request');
    expect(triggers(parse('on:\n  workflow_dispatch:\n').on)).not.toContain('pull_request');
  });

  it('ci.yml holds exactly the required checks, as both documents say', () => {
    // CONTRIBUTING.md and RELEASE.md say the required checks are every job of
    // ci.yml. A job added there without being required makes that sentence
    // false: this fails, and both documents need rewording.
    const ci = parse(readFileSync(resolve(repoRoot, '.github/workflows/ci.yml'), 'utf8'));
    const ciJobs = Object.values(ci.jobs as Record<string, { name: string }>).map((j) => j.name);
    expect(ciJobs.sort()).toEqual(recordedSplit.required);
  });

  it('have no job that builds, lints or tests the old projects under legacy/ (owner, 2026-12-02; #462)', () => {
    const dir = resolve(repoRoot, '.github/workflows');
    const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
    expect(files).toContain('ci.yml');
    // Comments may still say what a job once checked; a path in a step, a
    // working directory or a trigger filter may not. The stripping is not
    // YAML-aware: it also cuts at a `#` inside a quoted string, so a legacy/
    // path after one on the same line would be missed.
    const namesLegacy = (text: string) => /\blegacy\//.test(text.replace(/#.*$/gm, ''));
    expect(namesLegacy('        working-directory: legacy/whatsapp')).toBe(true);
    expect(namesLegacy('  # the Python service in legacy/whatsapp')).toBe(false);
    for (const file of files) {
      expect(namesLegacy(readFileSync(resolve(dir, file), 'utf8')), file).toBe(false);
    }
  });
});

describe('RELEASE.md', () => {
  const doc = readFileSync(resolve(repoRoot, 'RELEASE.md'), 'utf8');
  const OPENING = '- **`develop`** is the integration branch';

  it('names the same required CI checks on develop as the record', () => {
    expect(checksNamed(doc, OPENING)).toEqual(recordedSplit);
    expect(doc).toMatch(EVERY_JOB_OF_CI);
  });

  it('is read up to the indented block quote, not through it', () => {
    // The note on renaming a job follows the paragraph as an indented block
    // quote. It is not part of what the paragraph states about the split.
    expect(doc).toContain('  > **Renaming a job, or changing which checks are required.**');
    expect(passageFrom(doc, OPENING)).not.toContain('Renaming a job');
    const sample = ['- one `a`', '  two', '  > quoted', '- next'].join('\n');
    expect(passageFrom(sample, '- one')).toBe('- one `a` two');
    expect(passageFrom(['- one', '  two', '', '  three'].join('\n'), '- one')).toBe('- one two');
  });
});
