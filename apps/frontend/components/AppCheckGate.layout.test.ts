import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Where the root layout mounts the gate and the notice (#530), read from its
 * source, since the layout needs its whole provider tree to render. The gate
 * must hold EVERYTHING inside the auth provider: whatever stood beside it
 * would stay on screen, and could be on top, while the app is blocked.
 */
const layout = readFileSync(resolve(__dirname, '../app/_layout.tsx'), 'utf8');

const gateHoldsAll = (source: string) =>
  /<((?:Route)?AuthProvider)\b[^>]*>\s*<AppCheckGate>[\s\S]*<\/AppCheckGate>\s*<\/\1>/.test(source);
/** What dresses the window itself has to follow the mode under a blocking screen too. */
const chromeAboveGate = (source: string) =>
  /<WebManners \/>\s*<NativeChrome \/>[\s\S]*<AppCheckGate>/.test(source);
const noticeInFrame = (source: string) =>
  /<PaperBackground\b[\s\S]*<UpdateNotice \/>\s*<\/PaperBackground>/.test(source);

describe('app/_layout.tsx', () => {
  it('mounts the gate directly inside the auth provider, around everything else in it', () => {
    expect(gateHoldsAll(layout)).toBe(true);
    expect(layout.match(/<AppCheckGate>/g)).toHaveLength(1);
  });

  it('mounts the window\'s chrome above the gate, once', () => {
    expect(chromeAboveGate(layout)).toBe(true);
    expect(layout.match(/<NativeChrome \/>/g)).toHaveLength(1);
  });

  it('mounts the update notice in the app frame', () => {
    expect(noticeInFrame(layout)).toBe(true);
    expect(layout.match(/<UpdateNotice \/>/g)).toHaveLength(1);
  });

  it('the scans can fail: something beside the gate, the notice in the root, the chrome inside', () => {
    expect(chromeAboveGate(layout.replace('<NativeChrome />', '').replace('<AppCheckGate>', '<AppCheckGate><NativeChrome />'))).toBe(false);
    expect(gateHoldsAll(layout.replace('</AppCheckGate>', '</AppCheckGate><Beside />'))).toBe(false);
    expect(gateHoldsAll(layout.replace('<AppCheckGate>', '<Beside /><AppCheckGate>'))).toBe(false);
    expect(noticeInFrame(layout.replace('<UpdateNotice />', '').replace('<ToastStack />', '<ToastStack /><UpdateNotice />'))).toBe(false);
  });
});
