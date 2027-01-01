import sharp from 'sharp'; import { readFileSync } from 'node:fs'; import { createHash } from 'node:crypto';
const O = process.argv[2]; const raw = (r, n) => sharp(`${O}/${r}/${n}.png`).removeAlpha().raw().toBuffer();
const cmp = (a, b) => { let n = 0, mx = 0; for (let i = 0; i < a.length; i += 3) { const d = Math.max(...[0, 1, 2].map((k) => Math.abs(a[i + k] - b[i + k]))); if (d) n++; if (d > mx) mx = d; } return `${n} (max ${mx})`; };
const n = 'chrome-phone-light-reduced-fade'; const base = await raw('before1', n);
for (const r of ['before', 'after']) { const o = []; for (let i = 1; i <= 8; i++) o.push(cmp(base, await raw(r + i, n))); console.log(n, r, 'vs before1:', o.join(', ')); }
for (const w of ['phone', 'desktop']) for (const s of ['light', 'dark']) { const m = `webm-${w}-${s}-motion-playing`; const b = await raw('before1', m); const j = (r) => JSON.parse(readFileSync(`${O}/${r}/${m}.json`));
  console.log(m, 'src', j('before1').state.src, j('after1').state.src, '| A/A', cmp(b, await raw('before2', m)), '| A/B', cmp(b, await raw('after1', m)), cmp(b, await raw('after2', m)), '| state', JSON.stringify(j('before1').state) === JSON.stringify(j('after1').state), '| events', j('before1').log.map((e) => e[0]).join() === j('after1').log.map((e) => e[0]).join()); }
