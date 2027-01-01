import { test, chromium, type Browser } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { Backend } from '../e2e/servers/backend';
import { listen } from '../e2e/servers/listen';
import { Site } from '../e2e/servers/site';
import { API, AUTH, PORTS, SITE } from '../e2e/addresses.mjs';

const OUT = process.env.OUT!;
const app = path.resolve(__dirname, '..');
type Job = { run: string; engine: string; width: string; scheme: 'light' | 'dark'; reduced: boolean; moment: string };

function inPage({ moment, reduced, webm }: { moment: string; reduced: boolean; webm: boolean }) {
  const w = window as any;
  Math.random = () => 0.42;
  w.__log = []; w.__done = false;
  const t0 = performance.now();
  const say = (e: string) => w.__log.push([e, Math.round(performance.now() - t0)]);
  if (moment === 'rest' && reduced) w.requestIdleCallback = () => 1;
  if (webm) { const c = HTMLMediaElement.prototype.canPlayType; HTMLMediaElement.prototype.canPlayType = function (t) { return t.includes('mp4') ? '' : c.call(this, t); }; }
  const P = HTMLMediaElement.prototype as any;
  let frozen = false;
  for (const m of ['play', 'pause']) {
    const real = P[m];
    P[m] = function () { if (frozen) return m === 'play' ? Promise.resolve() : undefined; say(m); return real.call(this); };
  }
  const ct = Object.getOwnPropertyDescriptor(P, 'currentTime')!;
  Object.defineProperty(P, 'currentTime', { get: ct.get, set(v) { if (!frozen) say('seek ' + v); ct.set!.call(this, v); } });
  const rp = Object.getOwnPropertyDescriptor(P, 'playbackRate')!;
  Object.defineProperty(P, 'playbackRate', { get: rp.get, set(v) { say('rate ' + v); rp.set!.call(this, v); } });
  const pauseRaw = P.pause;
  async function freeze(layer: HTMLElement, fade: any, at: { fade: number; drift: number; clip: number }) {
    const v = layer.querySelector('video') as any;
    if (v) { v.pause(); }
    frozen = true;
    for (const a of document.getAnimations() as any[]) {
      if (a === fade) { a.pause(); a.currentTime = at.fade; }
      else if (layer.contains(a.effect.target)) { a.pause(); a.currentTime = at.drift; }
      else if (a.effect.getComputedTiming().iterations === Infinity) { a.pause(); a.currentTime = 0; }
      else a.finish();
    }
    if (v) await new Promise<void>((r) => { v.requestVideoFrameCallback(() => r()); v.addEventListener('seeked', () => setTimeout(r, 400), { once: true }); v.currentTime = at.clip; });
    await new Promise((r) => setTimeout(r, 300));
    const cs = getComputedStyle(layer);
    w.__state = { opacity: cs.opacity, mask: cs.maskImage, blend: cs.mixBlendMode, filter: cs.filter, clip: v ? ct.get!.call(v) : null, src: v ? v.currentSrc.split('/').pop() : null, rate: v?.playbackRate, drift: getComputedStyle(layer.firstElementChild!).transform };
    w.__done = true;
  }
  let seen = false;
  const tick = () => {
    for (const a of document.getAnimations() as any[]) {
      const el = a.effect?.target as HTMLElement;
      if (!seen && a.transitionProperty === 'opacity' && el?.querySelector('[src*="ambient-shadow"],video')) {
        seen = true; say('arrival ' + a.effect.getComputedTiming().duration + ' ' + a.effect.getComputedTiming().easing);
        if (moment === 'fade') void freeze(el, a, { fade: 600, drift: 5000, clip: 0.5 });
        else if (moment === 'playing') a.finished.then(() => setTimeout(() => freeze(el, null, { fade: 0, drift: 9000, clip: 3 }), 700));
        return;
      }
    }
    if (!seen) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

async function shoot(browser: Browser, j: Job) {
  const phone = j.width === 'phone';
  const ctx = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, deviceScaleFactor: phone ? 2 : 1,
    colorScheme: j.scheme, reducedMotion: j.reduced ? 'reduce' : 'no-preference', locale: 'en-US', serviceWorkers: 'block',
  });
  await ctx.addCookies([{ name: 'rev', value: j.run.replace(/\d+$/, ''), url: SITE }]);
  await ctx.route((u) => ![SITE, API, AUTH].includes(u.origin), (r) => r.abort());
  if (j.moment === 'rest') await ctx.route(/ambient-shadow.*\.(mp4|webm)/, () => {});
  await ctx.addInitScript(inPage, { moment: j.moment, reduced: j.reduced, webm: j.engine === 'webm' });
  const page = await ctx.newPage();
  await page.goto(SITE);
  if (j.moment === 'rest') await page.waitForTimeout(4000);
  else await page.waitForFunction(() => (window as any).__done, null, { timeout: 25_000 });
  const name = [j.engine, j.width, j.scheme, j.reduced ? 'reduced' : 'motion', j.moment].join('-');
  mkdirSync(path.join(OUT, j.run), { recursive: true });
  await page.screenshot({ path: path.join(OUT, j.run, name + '.png') });
  const info = await page.evaluate(() => ({ state: (window as any).__state, log: (window as any).__log }));
  writeFileSync(path.join(OUT, j.run, name + '.json'), JSON.stringify(info));
  await ctx.unrouteAll({ behavior: 'ignoreErrors' });
  await ctx.close();
}

test('shots', async () => {
  const sites: Record<string, Site> = { before: new Site(path.join(app, 'dist-before')), after: new Site(path.join(app, 'dist-after')) };
  const backend = new Backend();
  const close = [
    await listen('site', PORTS.site, (q, s) => sites[/rev=(\w+)/.exec(q.headers.cookie ?? '')![1]].handle(q, s)),
    await listen('api', PORTS.api, backend.api), await listen('auth', PORTS.auth, backend.auth),
  ];
  const browsers: Record<string, Browser> = { chrome: await chromium.launch({ channel: 'chrome' }), chromium: await chromium.launch() };
  const jobs: Job[] = [];
  for (let i = 1; i <= 8; i++) for (const r of ['before', 'after']) jobs.push({ run: r + i, engine: 'chrome', width: 'phone', scheme: 'light', reduced: true, moment: 'fade' });
  for (let i = 1; i <= 2; i++) for (const r of ['before', 'after']) for (const width of ['phone', 'desktop']) for (const scheme of ['light', 'dark'] as const) jobs.push({ run: r + i, engine: 'webm', width, scheme, reduced: false, moment: 'playing' });
  const failed: string[] = [];
  const total = jobs.length;
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) { const k = j; await shoot(browsers.chrome, k).catch((e) => failed.push(JSON.stringify(k) + ' ' + String(e).slice(0, 200))); }
  }));
  console.log(`\nshot ${total - failed.length} of ${total}`); failed.forEach((f) => console.log(f));
  for (const b of Object.values(browsers)) await b.close();
  for (const c of close) await c();
});
