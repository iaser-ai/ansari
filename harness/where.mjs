import sharp from 'sharp'; const [dir, x, y, out] = process.argv.slice(2);
const [a, b] = await Promise.all([x, y].map((n) => sharp(`${dir}/${n}.png`).removeAlpha().raw().toBuffer({ resolveWithObject: true }))); const w = a.info.width, h = a.info.height;
let x0 = w, x1 = 0, y0 = h, y1 = 0; const hist = {}; const rows = {};
for (let i = 0; i < w * h; i++) { const d = Math.max(...[0, 1, 2].map((k) => Math.abs(a.data[i * 3 + k] - b.data[i * 3 + k]))); if (!d) continue; const X = i % w, Y = (i / w) | 0; x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); hist[d] = (hist[d] || 0) + 1; const r = ((Y / 100) | 0) * 100; rows[r] = (rows[r] || 0) + 1; }
console.log('bbox', x0, y0, x1, y1, 'levels', JSON.stringify(hist), 'rows', JSON.stringify(rows));
if (out) await sharp({ create: { width: 1400, height: y1 - y0 + 1 > 900 ? 900 : y1 - y0 + 41, channels: 3, background: '#fff' } }).png().toFile(out);
