import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Every text field takes `pinFieldDirection` (#509 device run, finding 5):
 * empty, its placeholder sits on the interface's side; typed, the words
 * take their own script's. A field left to the platform put the Urdu
 * sheet's placeholders at the left on iOS, and split them on Android (a
 * password field is left to right there whatever the layout).
 *
 * A file that renders `<TextInput` must call `pinFieldDirection(` and spread
 * its result into the field.
 */

const ROOT = resolve(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [path] : [];
  });
}

export function fieldProblems(text: string): string[] {
  if (!/<TextInput\b/.test(text)) return [];
  const problems: string[] = [];
  if (!/pinFieldDirection\(/.test(text)) problems.push('renders a TextInput without pinFieldDirection');
  else if (!/\.\.\.\w+\.props/.test(text) || !/\w+\.style\b/.test(text)) problems.push("does not apply the pin's props and style");
  return problems;
}

describe('text fields', () => {
  const files = ['app', 'components'].flatMap((dir) => sources(join(ROOT, dir)));
  const withFields = files.filter((file) => /<TextInput\b/.test(readFileSync(file, 'utf8')));

  it('every field takes pinFieldDirection', () => {
    expect(
      withFields.flatMap((file) => fieldProblems(readFileSync(file, 'utf8')).map((p) => `${relative(ROOT, file)}: ${p}`)),
    ).toEqual([]);
    // Not vacuous: the composer, the sign-in field and the search field.
    expect(withFields.map((file) => relative(ROOT, file)).sort()).toEqual([
      'components/AuthField.tsx',
      'components/ChatInput.tsx',
      'components/SearchField.tsx',
    ]);
  });

  it('FAILS on a field without the pin; passes the near miss with it', () => {
    expect(fieldProblems('<TextInput value={v} style={styles.input} />')).toEqual([
      'renders a TextInput without pinFieldDirection',
    ]);
    expect(
      fieldProblems('const pin = pinFieldDirection(v, dir);\n<TextInput {...pin.props} style={[styles.input, pin.style]} />'),
    ).toEqual([]);
  });
});
