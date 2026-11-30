// Claude Deck — local server. Spawns the real `claude` CLI (stream-json) and a PTY, bridges both to the browser.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import pty from 'node-pty';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4317);
const HOST = '127.0.0.1';
const IS_WIN = process.platform === 'win32';

// Find the CLI even when launched from a GUI (no shell PATH): env override, then PATH, then common install dirs.
function resolveClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const h = os.homedir();
  const dirs = [...(process.env.PATH || process.env.Path || '').split(path.delimiter),
    path.join(h, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(h, '.claude', 'local'), path.join(h, '.npm-global', 'bin'), path.join(h, '.bun', 'bin'),
    ...(IS_WIN ? [process.env.APPDATA && path.join(process.env.APPDATA, 'npm'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'claude')] : [])].filter(Boolean);
  const exts = IS_WIN ? ['.exe', '.cmd', '.bat'] : [''];
  for (const d of dirs) for (const e of exts) {
    const f = path.join(d, 'claude' + e);
    try { if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return 'claude';
}
const CLAUDE_BIN = resolveClaude();

// Windows .cmd/.bat shims (npm installs) can't be spawned directly; route them through cmd.exe with safe quoting.
const quoteWin = (a) => (/[\s"&|<>^()%!]/.test(a) ? '"' + a.replace(/"/g, '\\"') + '"' : a);
const isShim = (bin) => IS_WIN && /\.(cmd|bat)$/i.test(bin);
function shimArgs(bin, args) { return ['/d', '/s', '/c', '"' + [bin, ...args].map(quoteWin).join(' ') + '"']; }
function launch(bin, args, opts) {
  if (isShim(bin)) return spawn(process.env.COMSPEC || 'cmd.exe', shimArgs(bin, args), { ...opts, windowsVerbatimArguments: true });
  return spawn(bin, args, opts);
}
function ptyCommand(bin, args) { return isShim(bin) ? [process.env.COMSPEC || 'cmd.exe', shimArgs(bin, args)] : [bin, args]; }
function shellCommand() {
  if (IS_WIN) return ['powershell.exe', []];
  const sh = process.env.SHELL || (fs.existsSync('/bin/zsh') ? '/bin/zsh' : fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh');
  return [sh, ['-l']];
}
const HOME = os.homedir();
const UPLOADS = path.join(HOME, '.claude-deck', 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf',
  '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

// Vendor assets served straight from node_modules (no bundler).
const VENDOR = {
  '/vendor/xterm.js': '@xterm/xterm/lib/xterm.js',
  '/vendor/xterm.css': '@xterm/xterm/css/xterm.css',
  '/vendor/addon-fit.js': '@xterm/addon-fit/lib/addon-fit.js',
  '/vendor/marked.js': 'marked/lib/marked.umd.js',
  '/vendor/hljs.js': '@highlightjs/cdn-assets/highlight.min.js',
  '/vendor/purify.js': 'dompurify/dist/purify.min.js',
  '/vendor/hljs.css': 'highlight.js/styles/github-dark.css',
};

// ---------- security: localhost only, same-origin only ----------
function hostOk(req) {
  const h = (req.headers.host || '').toLowerCase();
  return h === `localhost:${PORT}` || h === `127.0.0.1:${PORT}`;
}
function originOk(req) {
  const o = req.headers.origin;
  if (!o) return true;
  return o === `http://localhost:${PORT}` || o === `http://127.0.0.1:${PORT}`;
}

// ---------- sessions (one `claude` process each; survive browser reloads) ----------
const sessions = new Map(); // sid -> Session

class Session {
  constructor(opts) {
    this.id = randomUUID();
    this.opts = opts;
    this.events = []; // replay buffer
    this.clients = new Set();
    this.running = false;
    this.exited = false;
    this.claudeSessionId = null;
    this.pendingPerms = new Map();
    this.spawn();
  }
  spawn() {
    const { cwd, model, permissionMode, resume, extraArgs } = this.opts;
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--permission-prompt-tool', 'stdio'];
    if (permissionMode) args.push('--permission-mode', permissionMode);
    if (model) args.push('--model', model);
    if (resume) args.push('--resume', resume);
    args.push('--add-dir', UPLOADS);
    if (extraArgs?.length) args.push(...extraArgs);
    const env = { ...process.env };
    delete env.CLAUDECODE;
    this.proc = launch(CLAUDE_BIN, args, { cwd: cwd || HOME, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    this.proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        this.onEvent(ev);
      }
    });
    this.proc.stderr.on('data', (d) => this.push({ type: 'deck_stderr', text: String(d) }));
    this.proc.on('error', (e) => this.push({ type: 'deck_error', text: `Failed to start claude: ${e.message}` }));
    this.proc.on('exit', (code, sig) => {
      this.exited = true; this.running = false;
      this.push({ type: 'deck_exit', code, signal: sig });
    });
  }
  onEvent(ev) {
    if (ev.type === 'system' && ev.subtype === 'init') this.claudeSessionId = ev.session_id;
    if (ev.type === 'control_request' && ev.request?.subtype === 'can_use_tool') this.pendingPerms.set(ev.request_id, ev);
    if (ev.type === 'result') this.running = false;
    // partial stream events are only useful live; keep buffer small by not storing deltas
    const isDelta = ev.type === 'stream_event' && ev.event?.type === 'content_block_delta';
    this.push(ev, !isDelta);
  }
  push(ev, store = true) {
    if (store) { this.events.push(ev); if (this.events.length > 5000) this.events.splice(0, 1000); }
    const msg = JSON.stringify({ type: 'event', sid: this.id, ev });
    for (const ws of this.clients) if (ws.readyState === 1) ws.send(msg);
  }
  write(obj) { if (!this.exited) this.proc.stdin.write(JSON.stringify(obj) + '\n'); }
  send(text, images = [], files = []) {
    const full = files.length ? `${text}\n\n[Attached files — read them as needed]\n${files.map((f) => '- ' + f.path).join('\n')}` : text;
    const content = images.length
      ? [...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } })), { type: 'text', text: full }]
      : full;
    this.running = true;
    this.push({ type: 'deck_user', text, images: images.length, files: files.map((f) => f.name) });
    this.write({ type: 'user', message: { role: 'user', content } });
  }
  control(request) { this.write({ type: 'control_request', request_id: randomUUID(), request }); }
  answer(requestId, allow, extra = {}) {
    const ev = this.pendingPerms.get(requestId);
    if (!ev) return;
    this.pendingPerms.delete(requestId);
    const response = allow
      ? { behavior: 'allow', updatedInput: extra.updatedInput ?? ev.request.input, ...(extra.updatedPermissions ? { updatedPermissions: extra.updatedPermissions } : {}) }
      : { behavior: 'deny', message: extra.message || 'Denied by user in Claude Deck' };
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    this.push({ type: 'deck_perm_resolved', request_id: requestId, allow });
  }
  stop() { try { this.proc.kill('SIGTERM'); } catch {} }
  summary() {
    return { id: this.id, cwd: this.opts.cwd, model: this.opts.model || null, running: this.running, exited: this.exited, claudeSessionId: this.claudeSessionId, title: this.title || null };
  }
}

// ---------- helpers ----------
function expand(p) { return p?.startsWith('~') ? path.join(HOME, p.slice(1)) : p; }
function json(res, code, obj) { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); }

function listPastSessions(limit = 40) {
  const base = path.join(HOME, '.claude', 'projects');
  const out = [];
  let dirs = []; try { dirs = fs.readdirSync(base); } catch { return out; }
  for (const d of dirs) {
    const dir = path.join(base, d);
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const full = path.join(dir, f);
      try { out.push({ file: full, id: f.replace('.jsonl', ''), mtime: fs.statSync(full).mtimeMs }); } catch {}
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, limit).map((s) => {
    let title = '', cwd = '';
    try {
      const fd = fs.openSync(s.file, 'r'); const b = Buffer.alloc(64 * 1024); const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd);
      for (const line of b.toString('utf8', 0, n).split('\n')) {
        if (!line) continue; let j; try { j = JSON.parse(line); } catch { continue; }
        if (j.cwd && !cwd) cwd = j.cwd;
        if (j.type === 'user' && !j.isMeta && !title) {
          const c = j.message?.content;
          const t = typeof c === 'string' ? c : c?.find?.((x) => x.type === 'text')?.text;
          if (t && !t.startsWith('<')) title = t.slice(0, 90);
        }
        if (title && cwd) break;
      }
    } catch {}
    return { id: s.id, mtime: s.mtime, title: title || '(untitled)', cwd };
  });
}

// Load a past transcript so a resumed session shows its history.
function readTranscript(id) {
  const base = path.join(HOME, '.claude', 'projects');
  for (const d of fs.readdirSync(base)) {
    const f = path.join(base, d, id + '.jsonl');
    if (fs.existsSync(f)) {
      return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
        .filter((j) => j && (j.type === 'user' || j.type === 'assistant') && !j.isMeta && !j.isSidechain);
    }
  }
  return [];
}

function listDir(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('.') || ['.env.example', '.gitignore'].includes(e.name))
    .filter((e) => !['node_modules', '__pycache__', 'vendor'].includes(e.name))
    .map((e) => ({ name: e.name, dir: e.isDirectory() }))
    .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
  return entries.slice(0, 500);
}

// ---------- HTTP ----------
const server = http.createServer(async (req, res) => {
  if (!hostOk(req) || !originOk(req)) { res.writeHead(403); return res.end('forbidden'); }
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (p === '/api/upload' && req.method === 'POST') {
      const name = path.basename(url.searchParams.get('name') || 'file').replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
      const dir = path.join(UPLOADS, `${Date.now()}`); fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, name); let n = 0; const out = fs.createWriteStream(dest);
      req.on('data', (c) => { n += c.length; if (n > 50 * 1024 * 1024) { req.destroy(); out.destroy(); } });
      req.pipe(out); out.on('finish', () => json(res, 200, { path: dest, name, size: n })); out.on('error', () => json(res, 500, { error: 'upload failed' }));
      return;
    }
    if (p === '/api/config') return json(res, 200, { home: HOME, cwd: process.env.DECK_CWD || HOME, port: PORT });
    if (p === '/api/sessions') return json(res, 200, { live: [...sessions.values()].map((s) => s.summary()), past: listPastSessions() });
    if (p === '/api/transcript') return json(res, 200, { events: readTranscript(url.searchParams.get('id')) });
    if (p === '/api/tree') {
      const dir = path.resolve(expand(url.searchParams.get('dir') || HOME));
      return json(res, 200, { dir, parent: path.dirname(dir), entries: listDir(dir) });
    }
    if (p === '/api/file' || p === '/api/raw') {
      const file = path.resolve(expand(url.searchParams.get('path') || ''));
      const st = fs.statSync(file);
      if (st.isDirectory()) return json(res, 400, { error: 'is a directory' });
      const ext = path.extname(file).toLowerCase();
      if (p === '/api/raw') {
        res.writeHead(200, { 'content-type': MIME[ext] || (ext === '.md' ? 'text/plain' : 'application/octet-stream'), 'cache-control': 'no-store' });
        return fs.createReadStream(file).pipe(res);
      }
      if (st.size > 2_000_000) return json(res, 200, { path: file, ext, size: st.size, tooLarge: true });
      const isText = !MIME[ext] || /^text|json|svg|javascript/.test(MIME[ext]);
      return json(res, 200, { path: file, ext, size: st.size, mtime: st.mtimeMs, text: isText ? fs.readFileSync(file, 'utf8') : null });
    }
    // Serve the previewed project's files so relative assets (css/js/img) in an HTML preview resolve.
    if (p.startsWith('/site/')) {
      const rest = decodeURIComponent(p.slice('/site/'.length));
      const file = path.resolve(/^[A-Za-z]:/.test(rest) ? rest : '/' + rest); // '/C:/Users/..' on Windows, '/tmp/..' elsewhere
      if (fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
        return fs.createReadStream(file).pipe(res);
      }
      res.writeHead(404); return res.end('not found');
    }
    if (VENDOR[p]) {
      const f = path.join(ROOT, 'node_modules', VENDOR[p]);
      res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'text/plain' });
      return fs.createReadStream(f).pipe(res);
    }
    // static
    let rel = p === '/' ? '/index.html' : p;
    const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

// ---------- WebSockets ----------
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  if (!hostOk(req) || !originOk(req)) { socket.destroy(); return; }
  const url = new URL(req.url, `http://${req.headers.host}`);
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (url.pathname === '/ws') handleControl(ws);
    else if (url.pathname === '/term') handleTerm(ws, url);
    else ws.close();
  });
});

function handleControl(ws) {
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const s = m.sid ? sessions.get(m.sid) : null;
    switch (m.type) {
      case 'create': {
        const cwd = path.resolve(expand(m.cwd || HOME));
        if (!fs.existsSync(cwd)) return ws.send(JSON.stringify({ type: 'error', text: `cwd not found: ${cwd}` }));
        const sess = new Session({ cwd, model: m.model || undefined, permissionMode: m.permissionMode || 'default', resume: m.resume || undefined });
        sessions.set(sess.id, sess);
        sess.clients.add(ws);
        ws.send(JSON.stringify({ type: 'created', sid: sess.id, summary: sess.summary() }));
        break;
      }
      case 'attach': if (s) { s.clients.add(ws); ws.send(JSON.stringify({ type: 'replay', sid: s.id, summary: s.summary(), events: s.events })); } break;
      case 'detach': s?.clients.delete(ws); break;
      case 'send': s?.send(m.text, m.images || [], m.files || []); break;
      case 'interrupt': s?.control({ subtype: 'interrupt' }); break;
      case 'set_mode': s?.control({ subtype: 'set_permission_mode', mode: m.mode }); break;
      case 'perm': s?.answer(m.request_id, !!m.allow, m.extra || {}); break;
      case 'close': if (s) { s.stop(); sessions.delete(s.id); } break;
    }
  });
  ws.on('close', () => { for (const s of sessions.values()) s.clients.delete(ws); });
}

function handleTerm(ws, url) {
  const cwd = path.resolve(expand(url.searchParams.get('cwd') || HOME));
  const wantClaude = url.searchParams.get('cmd') === 'claude';
  const [file, args] = wantClaude ? ptyCommand(CLAUDE_BIN, url.searchParams.get('resume') ? ['--resume', url.searchParams.get('resume')] : []) : shellCommand();
  const term = pty.spawn(file, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd: fs.existsSync(cwd) ? cwd : HOME, env: { ...process.env, TERM: 'xterm-256color' } });
  term.onData((d) => ws.readyState === 1 && ws.send(d));
  term.onExit(() => ws.close());
  ws.on('message', (raw) => {
    const s = String(raw);
    if (s[0] === '\u0001') { try { const { cols, rows } = JSON.parse(s.slice(1)); term.resize(cols, rows); } catch {} return; }
    term.write(s);
  });
  ws.on('close', () => { try { term.kill(); } catch {} });
}

server.listen(PORT, HOST, () => {
  console.log(`Claude Deck running at http://localhost:${PORT}`);
});
process.on('SIGINT', () => { for (const s of sessions.values()) s.stop(); process.exit(0); });
