import sharp from 'sharp';
// cmp.mjs <dir> <crop top px> a:b ...  counts pixels that differ, below the crop
const [dir, top, ...pairs] = process.argv.slice(2);
for (const p of pairs) { const [a, b] = await Promise.all(p.split(':').map((n) => sharp(`${dir}/${n}.png`).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  let n = 0, mx = 0, tot = 0; const w = a.info.width; for (let i = +top * w * 3; i < a.data.length; i += 3) { tot++; const d = Math.max(...[0, 1, 2].map((k) => Math.abs(a.data[i + k] - b.data[i + k]))); if (d) n++; if (d > mx) mx = d; }
  console.log(p, `${n}/${tot} (max ${mx})`); }
