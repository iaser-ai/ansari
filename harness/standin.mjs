import http from 'node:http'; import { appendFileSync } from 'node:fs';
const t0 = Date.now(); const log = (s) => appendFileSync(process.argv[2], `${Date.now()} ${s}\n`);
for (const port of [4731, 4732]) http.createServer((q, s) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => {
  log(q.url === '/__log' ? 'L ' + b : `R ${port} ${q.method} ${q.url}`);
  s.setHeader('content-type', 'application/json'); s.end(q.url.includes('app-check') ? JSON.stringify({ maintenance_mode: false, update_available: false, force_update_required: false }) : '{}'); }); }).listen(port, '127.0.0.1');
