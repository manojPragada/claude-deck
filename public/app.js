// Claude Deck client. No framework — one WS to the server, one DOM subtree per chat.
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const icon = (id) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const u = document.createElementNS('http://www.w3.org/2000/svg', 'use'); u.setAttribute('href', '#i-' + id); s.appendChild(u); return s; };
let CFG = { home: '', cwd: '' };
const short = (p) => (p || '').replace(CFG.home, '~');
const base = (p) => short(p).split(/[\\/]/).filter(Boolean).pop() || '~';
const fmtSize = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

// ---------- markdown (sanitized: this origin can drive a shell, so never trust rendered HTML) ----------
const md = (t) => DOMPurify.sanitize(marked.parse(t || '', { gfm: true }), { USE_PROFILES: { html: true } });
const hl = (root) => root.querySelectorAll('pre code').forEach((c) => { try { hljs.highlightElement(c); } catch {} });
const fixLinks = (root) => root.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noreferrer noopener'; });

// ---------- state ----------
const chats = new Map(); // sid -> Chat
let active = null; // sid or null (null = "new chat" draft)
const draft = { cwd: null, model: '', mode: 'default' };
let ws, pastCache = [];
const waiting = []; // callbacks awaiting `created`

const MODELS = [['', 'Default model'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
const MODES = [['default', 'Ask first', 'Prompts before edits and commands'], ['acceptEdits', 'Auto-accept edits', 'File edits go through, commands still ask'], ['plan', 'Plan only', 'Claude plans, changes nothing'], ['bypassPermissions', 'Bypass all', 'No prompts — use with care']];

class Chat {
  constructor(sid, summary) {
    Object.assign(this, { sid, summary, cards: new Map(), cur: null, streamed: new Set(), running: false, needs: 0, slash: [], model: summary.model, history: [], hi: -1, mode: summary.mode || 'default', startedAt: 0, label: 'Thinking…', lastAttach: null, title: null });
    this.root = el('div', 'sess'); $('#msgs').appendChild(this.root);
  }
}

// ---------- websocket ----------
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = async () => {
    const { live } = await api('/api/sessions');
    for (const s of live) if (!chats.has(s.id)) send({ type: 'attach', sid: s.id });
    refresh();
  };
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.type === 'created') {
      const c = new Chat(d.sid, d.summary); chats.set(d.sid, c); waiting.shift()?.(c); show(c.sid); refresh();
    } else if (d.type === 'replay') {
      let c = chats.get(d.sid); if (!c) { c = new Chat(d.sid, d.summary); chats.set(d.sid, c); }
      for (const ev of d.events) handle(c, ev, true);
      finishReplay(c); if (active == null && !draftTouched) show(c.sid); refresh();
    } else if (d.type === 'event') { const c = chats.get(d.sid); if (c) handle(c, d.ev, false); }
    else if (d.type === 'error') banner(d.text);
  };
  ws.onclose = () => setTimeout(connect, 1200);
}
const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
const api = async (u) => (await fetch(u)).json();
function banner(t) { const c = chats.get(active); (c ? c.root : $('#welcome')).appendChild(el('div', 'msg err', t)); }

// ---------- sidebar ----------
let draftTouched = false, recentLimit = 10;
const folds = JSON.parse(localStorage.getItem('deck.folds') || '{}');
async function refresh() {
  const { live, past } = await api('/api/sessions'); pastCache = past;
  const L = $('#chatList'); const keep = L.scrollTop; L.innerHTML = '';
  const liveIds = new Set(live.map((s) => chats.get(s.id)?.claudeSessionId || s.claudeSessionId).filter(Boolean));
  const group = (key, label, count) => {
    const closed = folds[key]; const h = el('button', 'grp' + (closed ? ' closed' : '')); h.append(el('span', 'chev', '▾'), el('span', null, label), el('span', 'cnt', String(count)));
    const body = el('div', 'grp-body'); body.hidden = !!closed;
    h.onclick = () => { folds[key] = !folds[key]; localStorage.setItem('deck.folds', JSON.stringify(folds)); h.classList.toggle('closed', folds[key]); body.hidden = folds[key]; };
    L.append(h, body); return body;
  };
  if (live.length) {
    const B = group('open', 'Open', live.length);
    for (const s of live) {
      const c = chats.get(s.id);
      const row = el('div', 'row' + (s.id === active ? ' active' : ''));
      const d = el('span', 'dot' + (c?.needs ? ' need' : (c?.running ?? s.running) ? ' run' : ''));
      const col = el('div'); col.style.minWidth = 0; col.append(el('div', 't', c?.title || base(s.cwd)), el('div', 's', short(s.cwd)));
      const x = el('button', 'icon x', ''); x.appendChild(icon('x')); x.title = 'Close chat';
      x.onclick = (e) => { e.stopPropagation(); send({ type: 'close', sid: s.id }); c?.root.remove(); chats.delete(s.id); if (active === s.id) newChat(); refresh(); };
      row.append(d, col, x); row.onclick = () => (chats.has(s.id) ? show(s.id) : send({ type: 'attach', sid: s.id })); B.appendChild(row);
    }
  }
  const rest = past.filter((p) => !liveIds.has(p.id));
  if (rest.length) {
    const B = group('recent', 'Recent', rest.length);
    for (const p of rest.slice(0, recentLimit)) {
      const row = el('div', 'row'); const col = el('div'); col.style.minWidth = 0; col.append(el('div', 't', p.title), el('div', 's', base(p.cwd) + ' · ' + ago(p.mtime)));
      row.appendChild(col); row.onclick = () => resume(p); B.appendChild(row);
    }
    if (rest.length > recentLimit) { const m = el('button', 'more', `Show more (${rest.length - recentLimit})`); m.onclick = () => { recentLimit += 15; refresh(); }; B.appendChild(m); }
    else if (recentLimit > 10 && rest.length > 10) { const m = el('button', 'more', 'Show less'); m.onclick = () => { recentLimit = 10; refresh(); }; B.appendChild(m); }
  }
  L.scrollTop = keep;
  // welcome: recent folders
  const F = $('#recentFolders'); F.innerHTML = '';
  const seen = new Set(); for (const p of past) { if (p.cwd && !seen.has(p.cwd) && seen.size < 5 && !p.cwd.startsWith('/private/tmp')) { seen.add(p.cwd); const b = el('button', 'chip'); b.append(icon('folder'), el('span', null, short(p.cwd))); b.onclick = () => { setDraft({ cwd: p.cwd }); $('#input').focus(); }; F.appendChild(b); } }
}
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd'; };
setInterval(() => document.visibilityState === 'visible' && refresh(), 8000);

function create(opts, cb) { waiting.push(cb); send({ type: 'create', ...opts }); }
function newChat() { active = null; draftTouched = true; document.querySelectorAll('.sess').forEach((e) => e.classList.remove('on')); $('#welcome').hidden = false; $('#title').textContent = 'New chat'; sync(); refresh(); $('#input').focus(); }
$('#newChat').onclick = newChat;
async function resume(p) {
  create({ cwd: p.cwd || CFG.cwd, resume: p.id, model: draft.model, permissionMode: draft.mode }, async (c) => {
    c.title = p.title; const { events } = await api('/api/transcript?id=' + p.id);
    for (const ev of events) handle(c, ev, true); finishReplay(c); c.root.appendChild(el('div', 'msg sys', '— earlier conversation —')); scroll(true);
  });
}
function show(sid) {
  active = sid; draftTouched = false; const c = chats.get(sid);
  document.querySelectorAll('.sess').forEach((e) => e.classList.remove('on')); c.root.classList.add('on'); $('#welcome').hidden = true;
  $('#title').textContent = c.title || base(c.summary.cwd); sync(); scroll(true); refresh(); $('#input').focus();
}

// ---------- header / composer chips / status ----------
function setDraft(p) { Object.assign(draft, p); draftTouched = true; sync(); }
function sync() {
  const c = chats.get(active); const cwd = c ? c.summary.cwd : draft.cwd || CFG.cwd;
  $('#folderLabel').textContent = short(cwd); $('#folderChip').disabled = !!c;
  $('#modelLabel').textContent = (MODELS.find((m) => m[0] === (c ? c.summary.model || '' : draft.model)) || ['', c?.model || 'Default model'])[1]; $('#modelChip').disabled = !!c;
  $('#modeLabel').textContent = MODES.find((m) => m[0] === (c ? c.mode : draft.mode))[1];
  const running = !!c?.running; const sb = $('#sendBtn');
  sb.classList.toggle('stop', running && !$('#input').value.trim() && !atts.length);
  sb.replaceChildren(icon(sb.classList.contains('stop') ? 'stop' : 'up'));
  $('#status').hidden = !running; if (running) tick();
  document.title = (c?.needs ? '● ' : running ? '… ' : '') + 'Claude Deck';
}
setInterval(() => { const c = chats.get(active); if (c?.running) tick(); }, 500);
function tick() { const c = chats.get(active); if (!c) return; $('#statusText').textContent = c.needs ? 'Waiting for your approval' : c.label; const s = Math.round((Date.now() - c.startedAt) / 1000); $('#statusTime').textContent = s ? s + 's' : ''; }

// popover menu
const pop = $('#pop');
function menu(anchor, items, { input } = {}) {
  pop.innerHTML = ''; pop.hidden = false;
  if (input) { const i = el('input'); i.placeholder = input.placeholder; i.spellcheck = false; i.onkeydown = (e) => { if (e.key === 'Enter' && i.value.trim()) { input.onSubmit(i.value.trim()); pop.hidden = true; } }; pop.appendChild(i); setTimeout(() => i.focus(), 0); }
  for (const it of items) { const d = el('div', 'mi' + (it.sel ? ' sel' : '')); d.append(it.label); if (it.sub) d.appendChild(el('small', null, it.sub)); d.onclick = () => { pop.hidden = true; it.run(); }; pop.appendChild(d); }
  const r = anchor.getBoundingClientRect(); pop.style.left = Math.max(8, Math.min(r.left, innerWidth - 380)) + 'px'; pop.style.bottom = (innerHeight - r.top + 8) + 'px'; pop.style.top = 'auto';
}
document.addEventListener('mousedown', (e) => { if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('.chip')) pop.hidden = true; });
$('#folderChip').onclick = (e) => {
  const recent = [...new Set(pastCache.map((p) => p.cwd).filter(Boolean))].slice(0, 8);
  menu(e.currentTarget, recent.map((r) => ({ label: short(r), sel: r === (draft.cwd || CFG.cwd), run: () => setDraft({ cwd: r }) })), { input: { placeholder: 'Type a path, press Enter', onSubmit: (v) => setDraft({ cwd: v }) } });
};
$('#modelChip').onclick = (e) => menu(e.currentTarget, MODELS.map(([v, l]) => ({ label: l, sel: v === draft.model, run: () => setDraft({ model: v }) })));
$('#modeChip').onclick = (e) => {
  const c = chats.get(active);
  menu(e.currentTarget, MODES.map(([v, l, sub]) => ({ label: l, sub, sel: v === (c ? c.mode : draft.mode), run: () => { if (c) { c.mode = v; send({ type: 'set_mode', sid: c.sid, mode: v }); } else setDraft({ mode: v }); sync(); } })));
};

// ---------- scrolling ----------
const msgs = $('#msgs'); let stick = true;
msgs.addEventListener('scroll', () => { stick = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 120; $('#jump').hidden = stick; });
function scroll(force) { if (force || stick) { msgs.scrollTop = msgs.scrollHeight; stick = true; $('#jump').hidden = true; } }
$('#jump').onclick = () => scroll(true);

// ---------- event handling ----------
function finishReplay(c) { hl(c.root); fixLinks(c.root); scroll(true); }
function handle(c, ev, replay) {
  switch (ev.type) {
    case 'system':
      if (ev.subtype === 'init') {
        c.model = ev.model; c.claudeSessionId = ev.session_id; c.mode = ev.permissionMode || c.mode;
        c.slash = [...(ev.slash_commands || []), ...(ev.skills || [])].filter((v, i, a) => a.indexOf(v) === i);
        if (c.sid === active) sync();
      }
      break;
    case 'stream_event': if (!replay && !ev.parent_tool_use_id) onStream(c, ev.event); break;
    case 'assistant': onAssistant(c, ev, replay); break;
    case 'user': onUser(c, ev, replay); break;
    case 'control_request': if (ev.request?.subtype === 'can_use_tool') onPerm(c, ev); break;
    case 'deck_perm_resolved': {
      const p = c.root.querySelector(`[data-req="${ev.request_id}"]`); if (p) { p.classList.add('done'); p.querySelector('h4').textContent += ev.allow ? ' — allowed' : ' — denied'; }
      c.needs = Math.max(0, c.needs - 1); c.label = 'Working…'; if (c.sid === active) sync(); refresh(); break;
    }
    case 'deck_user': c.running = true; c.startedAt = Date.now(); c.label = 'Thinking…'; addUser(c, ev, replay); if (!c.title) { c.title = ev.text.slice(0, 48); if (c.sid === active) $('#title').textContent = c.title; } sync(); refresh(); break;
    case 'result': {
      c.running = false; c.cur = null; c.root.querySelectorAll('.md.live').forEach((n) => n.classList.remove('live'));
      const bits = [ev.is_error ? 'Error' : null, ev.duration_ms && (ev.duration_ms / 1000).toFixed(1) + 's', ev.total_cost_usd != null && '$' + ev.total_cost_usd.toFixed(3)].filter(Boolean);
      if (bits.length) c.root.appendChild(el('div', 'result-line', bits.join(' · ')));
      hl(c.root); fixLinks(c.root); if (c.sid === active) sync(); if (document.hidden) notify('Claude finished', c.title || base(c.summary.cwd)); refresh(); scroll(); break;
    }
    case 'deck_stderr': if (ev.text.trim()) c.root.appendChild(el('div', 'msg err', ev.text.trim().slice(0, 600))); break;
    case 'deck_error': c.root.appendChild(el('div', 'msg err', ev.text)); break;
    case 'deck_exit': c.running = false; c.root.appendChild(el('div', 'msg err', `The claude process ended (${ev.code ?? ev.signal}). Start a new chat to continue.`)); if (c.sid === active) sync(); refresh(); break;
  }
}
const notify = (t, b) => { try { if (Notification.permission === 'granted') new Notification(t, { body: b }); } catch {} };

function addUser(c, ev, replay) {
  const d = el('div', 'msg user');
  const a = !replay && c.lastAttach; c.lastAttach = null;
  if (a?.length || ev.files?.length || ev.images) {
    const box = el('div', 'bubble-att');
    if (a) { for (const x of a) { if (x.kind === 'image') { const i = el('img'); i.src = x.url; box.appendChild(i); } else box.appendChild(fileChip(x.name)); } }
    else { (ev.files || []).forEach((n) => box.appendChild(fileChip(n))); if (ev.images) box.appendChild(fileChip(`${ev.images} image${ev.images > 1 ? 's' : ''}`)); }
    d.appendChild(box);
  }
  if (ev.text) d.appendChild(document.createTextNode(ev.text));
  c.root.appendChild(d); scroll(true);
}
const fileChip = (name) => { const f = el('span', 'fchip'); f.append(icon('file'), el('span', null, name)); return f; };

// streaming (live only; replay renders from full `assistant` events)
function onStream(c, e) {
  if (e.type === 'message_start') { c.cur = { id: e.message.id, blocks: {} }; c.streamed.add(e.message.id); return; }
  if (!c.cur) return;
  if (e.type === 'content_block_start') {
    const cb = e.content_block, b = { type: cb.type, text: '', json: '' };
    if (cb.type === 'text') { b.el = el('div', 'msg md live'); c.root.appendChild(b.el); c.label = 'Writing…'; }
    else if (cb.type === 'thinking') { b.el = el('details', 'think'); b.el.open = true; b.el.appendChild(el('summary', null, 'Thinking')); b.body = el('div', 'tbody'); b.el.appendChild(b.body); c.root.appendChild(b.el); c.label = 'Thinking…'; }
    else if (cb.type === 'tool_use') { b.card = makeCard(c, cb.id, cb.name, {}); c.label = 'Using ' + cb.name + '…'; }
    c.cur.blocks[e.index] = b; scroll();
  } else if (e.type === 'content_block_delta') {
    const b = c.cur.blocks[e.index]; if (!b) return; const d = e.delta;
    if (d.type === 'text_delta') { b.text += d.text; frame(b, () => { b.el.innerHTML = md(b.text); fixLinks(b.el); }); }
    else if (d.type === 'thinking_delta') { b.text += d.thinking; b.body.textContent = b.text; }
    else if (d.type === 'input_json_delta') { b.json += d.partial_json; frame(b, () => { const p = tryJson(b.json); if (p) fillCard(c, b.card, p); }); }
    scroll();
  } else if (e.type === 'content_block_stop') {
    const b = c.cur.blocks[e.index]; if (!b) return;
    if (b.type === 'text') { b.el.classList.remove('live'); b.el.innerHTML = md(b.text); hl(b.el); fixLinks(b.el); }
    if (b.type === 'thinking') { b.el.open = false; b.el.querySelector('summary').textContent = 'Thought'; }
    if (b.type === 'tool_use') { const p = tryJson(b.json); if (p) fillCard(c, b.card, p); }
  }
}
const frame = (b, fn) => { if (b.raf) return; b.raf = requestAnimationFrame(() => { b.raf = 0; fn(); scroll(); }); };
const tryJson = (t) => { try { return JSON.parse(t || '{}'); } catch { return null; } };

function onAssistant(c, ev, replay) {
  const m = ev.message; if (!m || !Array.isArray(m.content)) return;
  if (ev.parent_tool_use_id) { subEvent(c, ev.parent_tool_use_id, m.content); return; }
  const streamed = !replay && c.streamed.has(m.id);
  for (const b of m.content) {
    if (b.type === 'tool_use') { fillCard(c, c.cards.get(b.id) || makeCard(c, b.id, b.name, b.input), b.input); }
    else if (!streamed) {
      if (b.type === 'text' && b.text?.trim()) { const d = el('div', 'msg md'); d.innerHTML = md(b.text); c.root.appendChild(d); if (!replay) { hl(d); fixLinks(d); } }
      else if (b.type === 'thinking' && b.thinking) { const d = el('details', 'think'); d.append(el('summary', null, 'Thought'), el('div', 'tbody', b.thinking)); c.root.appendChild(d); }
    }
  }
  scroll();
}
function onUser(c, ev, replay) {
  const k = ev.message?.content; if (ev.parent_tool_use_id) return;
  if (typeof k === 'string') { if (replay && !k.startsWith('<') && !ev.isMeta) addUser(c, { text: k }, true); return; }
  if (!Array.isArray(k)) return;
  for (const b of k) { if (b.type === 'tool_result') attachResult(c, b); else if (b.type === 'text' && replay && !b.text.startsWith('<')) addUser(c, { text: b.text }, true); }
}
function subEvent(c, parentId, content) {
  const card = c.cards.get(parentId); if (!card) return;
  let box = card.querySelector('.sub-events'); if (!box) { box = el('div', 'sub-events'); card.querySelector('.cb').appendChild(box); }
  for (const b of content) if (b.type === 'tool_use') box.appendChild(el('div', null, `↳ ${b.name} ${summarize(b.name, b.input)}`));
}

// ---------- tool cards ----------
const VERB = { Bash: 'Ran', Read: 'Read', Write: 'Wrote', Edit: 'Edited', MultiEdit: 'Edited', Glob: 'Searched files', Grep: 'Searched', WebFetch: 'Fetched', WebSearch: 'Searched web', Task: 'Agent', Agent: 'Agent', TodoWrite: 'Plan', Skill: 'Skill' };
function summarize(name, i = {}) {
  switch (name) {
    case 'Bash': return i.description || i.command || '';
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit': return short(i.file_path || i.notebook_path || '');
    case 'Glob': return i.pattern || ''; case 'Grep': return `${i.pattern || ''}${i.path ? ' in ' + short(i.path) : ''}`;
    case 'WebFetch': return i.url || ''; case 'WebSearch': return i.query || ''; case 'Task': case 'Agent': return i.description || '';
    case 'TodoWrite': return `${(i.todos || []).length} items`; case 'Skill': return i.skill || '';
  }
  const v = Object.values(i).find((x) => typeof x === 'string'); return v ? String(v).slice(0, 100) : '';
}
function makeCard(c, id, name, input) {
  const card = el('div', 'card'); card.dataset.tool = name; card.dataset.id = id;
  const h = el('div', 'ch'); h.append(el('span', 'tn', VERB[name] || name.replace(/^mcp__/, '').replace(/__/g, ' · ')), el('span', 'ts', ''), el('span', 'st run', 'running'));
  h.onclick = () => card.classList.toggle('open'); card.append(h, el('div', 'cb'));
  c.root.appendChild(card); c.cards.set(id, card); card.input = input || {}; return card;
}
const fp = (path) => { const a = el('span', 'fp', short(path)); a.title = 'Open in preview'; a.onclick = (e) => { e.stopPropagation(); openPreview(path); }; return a; };
function diffEl(o, n) { const pre = el('pre', 'diff'); if (o) String(o).split('\n').forEach((l) => pre.appendChild(el('span', 'd', '- ' + l))); String(n ?? '').split('\n').forEach((l) => pre.appendChild(el('span', 'a', '+ ' + l))); return pre; }
function fillCard(c, card, input) {
  card.input = input; const name = card.dataset.tool; card.querySelector('.ts').textContent = summarize(name, input);
  const body = card.querySelector('.cb'); let main = body.querySelector('.main'); if (!main) { main = el('div', 'main'); body.prepend(main); } main.innerHTML = '';
  if (name === 'Bash' && input.command) main.appendChild(el('pre', 'cmd', input.command));
  else if (name === 'Edit' && input.file_path) { main.append(fp(input.file_path), diffEl(input.old_string, input.new_string)); }
  else if (name === 'MultiEdit' && input.file_path) { main.appendChild(fp(input.file_path)); (input.edits || []).forEach((e) => main.appendChild(diffEl(e.old_string, e.new_string))); }
  else if (name === 'Write' && input.file_path) { const L = String(input.content || '').split('\n'); main.append(fp(input.file_path), el('pre', null, L.slice(0, 14).join('\n') + (L.length > 14 ? '\n…' : ''))); }
  else if (name === 'Read' && input.file_path) main.appendChild(fp(input.file_path));
  else if (name === 'TodoWrite' && input.todos) { const ul = el('ul', 'todo'); for (const t of input.todos) ul.appendChild(el('li', t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'prog' : '', (t.status === 'completed' ? '☑ ' : t.status === 'in_progress' ? '▶ ' : '☐ ') + (t.content || t.subject || ''))); main.appendChild(ul); card.classList.add('open'); }
  else if ((name === 'Task' || name === 'Agent') && input.prompt) main.appendChild(el('pre', null, input.prompt));
  else if (Object.keys(input).length) main.appendChild(el('pre', null, JSON.stringify(input, null, 2)));
  if (name === 'Edit' || name === 'MultiEdit') card.classList.add('open');
}
function attachResult(c, b) {
  const card = c.cards.get(b.tool_use_id); if (!card) return;
  const bad = !!b.is_error, st = card.querySelector('.st'); st.className = 'st ' + (bad ? 'bad' : 'ok'); st.textContent = bad ? 'failed' : 'done';
  const res = el('div', 'res' + (bad ? ' bad' : '')); const parts = Array.isArray(b.content) ? b.content : [{ type: 'text', text: String(b.content ?? '') }]; let text = '';
  for (const p of parts) { if (p.type === 'text') text += p.text + '\n'; else if (p.type === 'image' && p.source?.data) { const i = el('img', 'rimg'); i.src = `data:${p.source.media_type};base64,${p.source.data}`; res.appendChild(i); } }
  text = text.trim(); if (text) res.prepend(el('pre', null, text.length > 6000 ? text.slice(0, 6000) + `\n… (${text.length - 6000} more chars)` : text));
  if (res.childNodes.length) card.querySelector('.cb').appendChild(res); if (bad) card.classList.add('open');
  const name = card.dataset.tool, f = card.input?.file_path;
  if (!bad && f && ['Write', 'Edit', 'MultiEdit'].includes(name)) { if (previewPath === f) reloadPreview(); else if ($('#autoPrev').checked && /\.(html?|svg|png|jpe?g|gif|webp|md)$/i.test(f)) openPreview(f); }
}

// ---------- permissions ----------
function onPerm(c, ev) {
  const r = ev.request, input = r.input || {}; c.needs++;
  const box = el('div', 'perm'); box.dataset.req = ev.request_id; box.appendChild(el('h4', null, `Claude wants to use ${r.display_name || r.tool_name}`));
  if (r.description && r.description !== input.command) box.appendChild(el('div', 'muted', r.description));
  if (r.tool_name === 'AskUserQuestion' && input.questions) {
    const answers = {};
    for (const q of input.questions) { const w = el('div', 'q'); w.appendChild(el('div', null, q.question)); const o = el('div', 'opts'); for (const op of q.options || []) { const b = el('button', null, op.label); b.title = op.description || ''; b.onclick = () => { answers[q.question] = op.label; o.querySelectorAll('button').forEach((x) => x.classList.remove('sel')); b.classList.add('sel'); }; o.appendChild(b); } w.appendChild(o); box.appendChild(w); }
    const a = el('div', 'actions'); const ok = el('button', 'allow', 'Submit'); ok.onclick = () => reply(c, ev, true, { updatedInput: { ...input, answers } }); a.appendChild(ok); box.appendChild(a);
  } else {
    if (r.tool_name === 'Bash') box.appendChild(el('pre', 'cmd', input.command || ''));
    else if (r.tool_name === 'Edit') box.append(fp(input.file_path), diffEl(input.old_string, input.new_string));
    else if (r.tool_name === 'Write') box.append(fp(input.file_path), el('pre', null, String(input.content || '').slice(0, 1500)));
    else box.appendChild(el('pre', null, JSON.stringify(input, null, 2).slice(0, 1500)));
    if (r.blocked_path) box.appendChild(el('div', 'muted', 'Path: ' + r.blocked_path));
    const a = el('div', 'actions'); const allow = el('button', 'allow', 'Allow'); allow.onclick = () => reply(c, ev, true); a.appendChild(allow);
    const rule = (r.permission_suggestions || []).find((x) => x.type === 'addRules');
    if (rule) { const b = el('button', null, 'Always allow'); b.title = rule.rules?.[0]?.ruleContent || rule.rules?.[0]?.toolName || ''; b.onclick = () => reply(c, ev, true, { updatedPermissions: [rule] }); a.appendChild(b); }
    const mode = (r.permission_suggestions || []).find((x) => x.type === 'setMode');
    if (mode) { const b = el('button', null, 'Auto-accept edits'); b.onclick = () => reply(c, ev, true, { updatedPermissions: [mode] }); a.appendChild(b); }
    const deny = el('button', 'deny', 'Deny'); deny.onclick = () => reply(c, ev, false); a.appendChild(deny); box.appendChild(a);
  }
  c.root.appendChild(box); stick = true; scroll(true); if (c.sid === active) sync(); refresh(); if (document.hidden) notify('Claude needs approval', r.tool_name);
}
const reply = (c, ev, allow, extra) => send({ type: 'perm', sid: c.sid, request_id: ev.request_id, allow, extra });

// ---------- attachments ----------
let atts = []; // {kind:'image'|'file', name, size, url?, data?, media_type?, path?, uploading}
const IMG = /^image\/(png|jpe?g|gif|webp)$/;
function addFiles(files) {
  for (const f of files) {
    const a = { name: f.name || 'pasted-image.png', size: f.size, kind: IMG.test(f.type) ? 'image' : 'file', uploading: true }; atts.push(a);
    if (a.kind === 'image') {
      const r = new FileReader(); r.onload = () => { a.url = r.result; a.data = r.result.split(',')[1]; a.media_type = f.type; a.uploading = false; drawAtt(); }; r.readAsDataURL(f);
    } else {
      fetch('/api/upload?name=' + encodeURIComponent(a.name), { method: 'POST', body: f }).then((r) => r.json()).then((j) => { a.path = j.path; a.uploading = false; drawAtt(); }).catch(() => { atts = atts.filter((x) => x !== a); drawAtt(); banner('Upload failed: ' + a.name); });
    }
  }
  drawAtt();
}
function drawAtt() {
  const box = $('#attach'); box.innerHTML = '';
  for (const a of atts) {
    const d = el('div', 'att' + (a.uploading ? ' up' : ''));
    if (a.kind === 'image' && a.url) { const i = el('img'); i.src = a.url; d.appendChild(i); } else { const ic = el('div', 'ic'); ic.appendChild(icon('file')); d.appendChild(ic); }
    const nm = el('div', 'nm'); nm.append(a.name, el('small', null, a.uploading ? 'adding…' : fmtSize(a.size))); d.appendChild(nm);
    const x = el('button'); x.appendChild(icon('x')); x.title = 'Remove'; x.onclick = () => { atts = atts.filter((q) => q !== a); drawAtt(); }; d.appendChild(x); box.appendChild(d);
  }
  sync();
}
$('#attachBtn').onclick = () => $('#filePick').click();
$('#filePick').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; $('#input').focus(); };
$('#input').addEventListener('paste', (e) => { const fs = [...e.clipboardData.files]; if (fs.length) { e.preventDefault(); addFiles(fs); } });
let dragN = 0;
addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { dragN++; $('#drop').hidden = false; } });
addEventListener('dragleave', () => { dragN = Math.max(0, dragN - 1); if (!dragN) $('#drop').hidden = true; });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; $('#drop').hidden = true; if (e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]); });

// ---------- composer ----------
const input = $('#input');
const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 240) + 'px'; };
input.addEventListener('input', () => { autosize(); slash(); sync(); });
input.addEventListener('keydown', (e) => {
  const m = $('#slashMenu');
  if (!m.hidden) {
    const items = [...m.children]; let i = items.findIndex((x) => x.classList.contains('on'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[i]?.classList.remove('on'); i = (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; items[i].classList.add('on'); items[i].scrollIntoView({ block: 'nearest' }); return; }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); input.value = '/' + items[Math.max(i, 0)].textContent + ' '; m.hidden = true; return; }
    if (e.key === 'Escape') { m.hidden = true; return; }
  }
  const c = chats.get(active);
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  else if (e.key === 'Escape' && c?.running) send({ type: 'interrupt', sid: c.sid });
  else if (e.key === 'ArrowUp' && !input.value && c?.history.length) { c.hi = Math.min(c.hi + 1, c.history.length - 1); input.value = c.history[c.history.length - 1 - c.hi]; }
});
function slash() {
  const c = chats.get(active), m = $('#slashMenu'), v = input.value;
  if (!c || !v.startsWith('/') || v.includes(' ')) { m.hidden = true; return; }
  const hits = c.slash.filter((s) => s.toLowerCase().includes(v.slice(1).toLowerCase())).slice(0, 40); m.innerHTML = '';
  hits.forEach((s, i) => { const d = el('div', 'mi' + (i ? '' : ' on'), s); d.onclick = () => { input.value = '/' + s + ' '; m.hidden = true; input.focus(); }; m.appendChild(d); }); m.hidden = !hits.length;
}
function submit() {
  const text = input.value.trim(); const c = chats.get(active);
  if (c?.running && !text && !atts.length) { send({ type: 'interrupt', sid: c.sid }); return; }
  if ((!text && !atts.length) || atts.some((a) => a.uploading)) return;
  const payload = { text, images: atts.filter((a) => a.kind === 'image').map((a) => ({ media_type: a.media_type, data: a.data })), files: atts.filter((a) => a.kind === 'file').map((a) => ({ name: a.name, path: a.path })) };
  const shown = atts.slice();
  input.value = ''; atts = []; drawAtt(); autosize(); $('#slashMenu').hidden = true; stick = true;
  const go = (chat) => { chat.history.push(text); chat.hi = -1; chat.lastAttach = shown; send({ type: 'send', sid: chat.sid, ...payload }); };
  if (c) go(c); else create({ cwd: draft.cwd || CFG.cwd, model: draft.model, permissionMode: draft.mode }, go);
  if (Notification.permission === 'default') Notification.requestPermission();
}
$('#sendBtn').onclick = submit;
addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'k') { e.preventDefault(); newChat(); } if ((e.metaKey || e.ctrlKey) && e.key === 'b') { e.preventDefault(); toggleSidebar(); } });

// ---------- sidebar / panel toggles ----------
const app = $('#app');
function toggleSidebar(force) { const closed = force ?? !app.classList.contains('sb-closed'); app.classList.toggle('sb-closed', closed); $('#sbOpen').hidden = !closed; setTimeout(fit, 260); }
$('#sbToggle').onclick = () => toggleSidebar(true); $('#sbOpen').onclick = () => toggleSidebar(false);
function openPane(on = true) { app.classList.toggle('pane-open', on); setTimeout(fit, 260); }
$('#paneToggle').onclick = () => openPane(!app.classList.contains('pane-open'));
$('#paneClose').onclick = () => openPane(false);

document.querySelectorAll('#tabs > button[data-tab]').forEach((b) => (b.onclick = () => tab(b.dataset.tab)));
function tab(n) {
  openPane(true);
  document.querySelectorAll('#tabs > button[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === n));
  document.querySelectorAll('.pane-body').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + n));
  if (n === 'files') loadDir($('#filesDir').value || cwdNow());
  if (n === 'term') { if (!term) startTerm('shell'); else setTimeout(fit, 50); }
}
const cwdNow = () => chats.get(active)?.summary.cwd || draft.cwd || CFG.cwd;

// preview
let previewPath = null, showSrc = false;
async function openPreview(p) { previewPath = p; showSrc = false; tab('preview'); await renderPreview(); }
const reloadPreview = () => previewPath && renderPreview();
$('#prevReload').onclick = reloadPreview;
$('#prevSrc').onclick = () => { showSrc = !showSrc; $('#prevSrc').textContent = showSrc ? 'Rendered' : 'Source'; renderPreview(); };
async function renderPreview() {
  const p = previewPath, body = $('#prevBody'); $('#prevPath').textContent = '‎' + short(p);
  const ext = (p.match(/\.[^./]+$/) || [''])[0].toLowerCase(), raw = '/api/raw?path=' + encodeURIComponent(p), sc = body.scrollTop; body.innerHTML = '';
  if (!showSrc && /^\.html?$/.test(ext)) { const f = el('iframe'); f.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals'); f.src = '/site/' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/') + '?t=' + Date.now(); body.appendChild(f); return; }
  if (!showSrc && /^\.(png|jpe?g|gif|webp|svg|bmp|ico)$/.test(ext)) { const i = el('img'); i.src = raw + '&t=' + Date.now(); body.appendChild(i); return; }
  if (ext === '.pdf') { const f = el('iframe'); f.src = raw; body.appendChild(f); return; }
  const r = await api('/api/file?path=' + encodeURIComponent(p));
  if (r.error) return body.appendChild(el('div', 'empty', r.error)); if (r.tooLarge) return body.appendChild(el('div', 'empty', 'File too large to preview')); if (r.text == null) return body.appendChild(el('div', 'empty', 'Binary file'));
  if (ext === '.md' && !showSrc) { const d = el('div', 'md'); d.innerHTML = md(r.text); hl(d); fixLinks(d); body.appendChild(d); }
  else { const pre = el('pre', 'src'), code = el('code'); code.textContent = r.text; if (hljs.getLanguage(ext.slice(1))) code.className = 'language-' + ext.slice(1); pre.appendChild(code); body.appendChild(pre); try { hljs.highlightElement(code); } catch {} }
  body.scrollTop = sc;
}

// files
async function loadDir(dir) {
  const r = await api('/api/tree?dir=' + encodeURIComponent(dir)); if (r.error) return;
  $('#filesDir').value = r.dir; $('#filesUp').dataset.parent = r.parent; const L = $('#filesList'); L.innerHTML = '';
  for (const e of r.entries) { const it = el('div', 'fi', (e.dir ? '▸ ' : '   ') + e.name); it.onclick = () => (e.dir ? loadDir(r.dir + '/' + e.name) : openPreview(r.dir + '/' + e.name)); L.appendChild(it); }
}
$('#filesUp').onclick = (e) => loadDir(e.currentTarget.dataset.parent);
$('#filesDir').onkeydown = (e) => e.key === 'Enter' && loadDir(e.target.value);

// terminal
let term, tws, fitAddon;
function startTerm(kind) {
  if (tws) try { tws.close(); } catch {} if (term) term.dispose(); $('#termHost').innerHTML = '';
  term = new Terminal({ fontFamily: 'ui-monospace, Menlo, Consolas, "Cascadia Mono", "DejaVu Sans Mono", monospace', fontSize: 13, cursorBlink: true, theme: { background: '#000000' } });
  fitAddon = new FitAddon.FitAddon(); term.loadAddon(fitAddon); term.open($('#termHost')); fit();
  const c = chats.get(active), q = new URLSearchParams({ cwd: cwdNow(), cmd: kind === 'claude' ? 'claude' : 'shell' }); if (kind === 'claude' && c?.claudeSessionId) q.set('resume', c.claudeSessionId);
  tws = new WebSocket(`ws://${location.host}/term?${q}`);
  tws.onopen = () => { fit(); term.focus(); }; tws.onmessage = (m) => term.write(m.data); tws.onclose = () => term.write('\r\n\x1b[2m[terminal closed]\x1b[0m\r\n');
  term.onData((d) => tws.readyState === 1 && tws.send(d)); term.onResize(({ cols, rows }) => tws.readyState === 1 && tws.send('\u0001' + JSON.stringify({ cols, rows })));
}
function fit() { try { fitAddon?.fit(); } catch {} }
$('#termShell').onclick = () => startTerm('shell'); $('#termClaude').onclick = () => startTerm('claude'); new ResizeObserver(fit).observe($('#termHost'));

// web
$('#webGo').onclick = () => {
  let u = $('#webUrl').value.trim(); if (!u) return; if (!/^https?:/.test(u)) u = 'http://' + u; let url; try { url = new URL(u); } catch { return; }
  if (url.port === location.port && /^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return banner('Refusing to frame the Deck itself'); $('#webFrame').src = u;
};
$('#webUrl').onkeydown = (e) => e.key === 'Enter' && $('#webGo').click();

// resizable panel
(() => {
  const sp = $('#split'); let drag = false;
  sp.onmousedown = (e) => { e.preventDefault(); drag = true; app.classList.add('dragging'); document.body.style.userSelect = 'none'; document.querySelectorAll('iframe').forEach((f) => (f.style.pointerEvents = 'none')); };
  addEventListener('mouseup', () => { if (!drag) return; drag = false; app.classList.remove('dragging'); document.body.style.userSelect = ''; document.querySelectorAll('iframe').forEach((f) => (f.style.pointerEvents = '')); fit(); });
  addEventListener('mousemove', (e) => { if (!drag) return; const w = Math.min(Math.max(innerWidth - e.clientX, 380), innerWidth - 520); document.documentElement.style.setProperty('--pane-open', w + 'px'); });
})();

// ---------- boot ----------
if (/Electron/.test(navigator.userAgent)) document.documentElement.classList.add('electron', /Mac/.test(navigator.platform || navigator.userAgent) ? 'mac' : 'other');
(async () => { CFG = await api('/api/config'); draft.cwd = CFG.cwd; sync(); connect(); })();
