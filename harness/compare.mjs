import sharp from 'sharp'; import { readdirSync, readFileSync } from 'node:fs'; import path from 'node:path';
const O = process.argv[2];
const raw = (r, n) => sharp(path.join(O, r, n + '.png')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const cmp = (a, b) => { if (a.info.width !== b.info.width || a.info.height !== b.info.height) return 'SIZE'; let n = 0, mx = 0; for (let i = 0; i < a.data.length; i += 3) { const d = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2])); if (d) n++; if (d > mx) mx = d; } return `${n}/${a.data.length / 3} (max ${mx})`; };
const J = (r, n) => JSON.parse(readFileSync(path.join(O, r, n + '.json')));
const names = readdirSync(path.join(O, 'after')).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4));
console.log('name | before vs before again | before vs after | state same | events same | control: before rest vs before this');
await Promise.all(names.map(async (n) => {
  const [b, b2, a] = await Promise.all(['before', 'before2', 'after'].map((r) => raw(r, n)));
  const rest = n.startsWith('chrome-') ? await raw('before', n.replace(/[^-]+$/, 'rest')) : null;
  const jb = J('before', n), ja = J('after', n); const ev = (j) => j.log.map((e) => e[0]).join(',');
  console.log(n, '|', cmp(b, b2), '|', cmp(b, a), '|', JSON.stringify(jb.state) === JSON.stringify(ja.state), '|', ev(jb) === ev(ja) || `\n   ${ev(jb)}\n   ${ev(ja)}`, '|', rest ? cmp(rest, b) : '-');
}));
for (const n of ['chrome-phone-light-motion-playing', 'chrome-desktop-dark-motion-fade', 'chromium-phone-light-motion-playing']) for (const r of ['before', 'after']) console.log(r, n, JSON.stringify(J(r, n)));
