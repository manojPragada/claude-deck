// Cross-platform smoke test: starts the server, checks the UI + API, a /site preview path, and a real PTY round trip.
// Does not need the `claude` CLI. Run: node scripts/smoke.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4390 + Math.floor(Math.random() * 50);
const base = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'deck smoke '));            // space in the path on purpose
fs.writeFileSync(path.join(tmp, 'page.html'), '<h1 id="x">smoke-ok</h1>');
const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

const srv = spawn(process.execPath, [path.join(root, 'server', 'index.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
const done = (code) => { try { srv.kill(); } catch {} try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} process.exit(code); };
await new Promise((res, rej) => { srv.stdout.on('data', (d) => /running at/.test(String(d)) && res()); srv.on('exit', () => rej(new Error('server exited'))); setTimeout(() => rej(new Error('server start timeout')), 10000); }).catch((e) => { console.log('FAIL  ' + e.message); done(1); });

const get = async (u, init) => { const r = await fetch(base + u, init); return { status: r.status, text: await r.text() }; };
try {
  const cfg = await get('/api/config'); check('api/config', cfg.status === 200 && JSON.parse(cfg.text).home === os.homedir());
  check('index.html', (await get('/')).text.includes('Claude Deck'));
  for (const v of ['xterm.js', 'marked.js', 'purify.js', 'hljs.js']) check('vendor/' + v, (await get('/vendor/' + v)).status === 200);
  const evil = await new Promise((r) => http.get({ host: '127.0.0.1', port: PORT, path: '/', headers: { host: 'evil.example' } }, (x) => { x.resume(); r(x.statusCode); }).on('error', () => r(0)));
  check('foreign Host rejected', evil === 403);
  // /site path handling incl. Windows drive letters and spaces — same URL construction as the client
  const fileUrl = '/site/' + path.join(tmp, 'page.html').replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  const site = await get(fileUrl); check('preview /site path', site.status === 200 && site.text.includes('smoke-ok'), fileUrl);
  const up = await get('/api/upload?name=' + encodeURIComponent('a b.txt'), { method: 'POST', body: 'hello' });
  check('upload', up.status === 200 && fs.readFileSync(JSON.parse(up.text).path, 'utf8') === 'hello');
  const tree = JSON.parse((await get('/api/tree?dir=' + encodeURIComponent(tmp))).text); check('file tree', tree.entries.some((e) => e.name === 'page.html'));

  await new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${PORT}/term?cwd=${encodeURIComponent(tmp)}&cmd=shell`, { headers: { origin: base } });
    let out = '', fin = false; const t = setTimeout(() => { if (fin) return; fin = true; check('terminal (PTY) round trip', false, JSON.stringify(out.slice(-120))); resolve(); }, 12000);
    ws.on('open', () => setTimeout(() => ws.send(process.platform === 'win32' ? 'Write-Output ("PTY_OK_" + (6*7))\r' : 'echo PTY_OK_$((6*7))\n'), 1500));
    ws.on('message', (d) => { out += d; if (!fin && /PTY_OK_42/.test(out.replace(/.*(echo|Write-Output).*/g, ''))) { fin = true; clearTimeout(t); check('terminal (PTY) round trip', true); ws.close(); resolve(); } });
  });
} catch (e) { check('unexpected error', false, e.message); }
done(results.every(Boolean) ? 0 : 1);
