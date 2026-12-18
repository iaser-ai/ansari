// Pins for the EAS build profiles (#499). `preview-simulator` was added so a
// build can be installed on the iOS Simulator; it must stay `preview` in every
// other respect (channel, environment, distribution), and a dispatch of it must
// never reach the production GitHub Environment.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './scan';

type Profile = {
  extends?: string;
  environment?: string;
  channel?: string;
  distribution?: string;
  ios?: Record<string, unknown>;
  [key: string]: unknown;
};

const read = (rel: string) => readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const eas = JSON.parse(read('apps/frontend/eas.json')) as { build: Record<string, Profile> };

/** The `options:` list under a workflow_dispatch input. */
function choices(workflow: string, input: string): string[] {
  const block = workflow.split(new RegExp(`\\n\\s+${input}:\\n`))[1];
  if (block === undefined) throw new Error(`no input ${input}`);
  const options = block.split(/\n\s+options:\n/)[1] ?? '';
  const out: string[] = [];
  for (const line of options.split('\n')) {
    const match = /^\s+- (\S+)\s*$/.exec(line);
    if (!match) break;
    out.push(match[1]);
  }
  return out;
}

describe('EAS build profiles', () => {
  it('are the five known ones', () => {
    expect(Object.keys(eas.build)).toEqual(['development', 'preview', 'preview-simulator', 'production-internal', 'production']);
  });

  it('preview-simulator is preview built for the iOS Simulator, and nothing else', () => {
    expect(eas.build['preview-simulator']).toEqual({ extends: 'preview', ios: { simulator: true } });
    expect(eas.build.preview).toEqual({ environment: 'preview', channel: 'preview', distribution: 'internal' });
  });

  it.each(['.github/workflows/eas-build.yml', 'apps/frontend/.eas/workflows/build.yml'])(
    '%s offers exactly the profiles in eas.json',
    (file) => {
      expect(choices(read(file), 'profile')).toEqual(Object.keys(eas.build));
    },
  );

  it('the dispatcher maps preview-simulator to the preview Environment, never production', () => {
    const line = read('.github/workflows/eas-build.yml')
      .split('\n')
      .find((l) => /^\s+environment:/.test(l));
    expect(line).toBeDefined();
    const expression = /\$\{\{(.*)\}\}/.exec(line ?? '')?.[1] ?? '';
    // Evaluate the `a && 'x' || b && 'y' || 'z'` expression for each profile.
    const environmentOf = (profile: string): string => {
      const js = expression
        .replace(/inputs\.profile/g, JSON.stringify(profile))
        .replace(/'([^']*)'/g, (_, s: string) => JSON.stringify(s));
      // Only literals, ==, &&, || and parentheses remain.
      if (!/^[\s"\w\-=&|()]*$/.test(js)) throw new Error(`unexpected expression: ${js}`);
      return new Function(`return (${js});`)() as string;
    };
    expect(environmentOf('development')).toBe('development');
    expect(environmentOf('preview')).toBe('preview');
    expect(environmentOf('preview-simulator')).toBe('preview');
    expect(environmentOf('production-internal')).toBe('production');
    expect(environmentOf('production')).toBe('production');
  });
});
