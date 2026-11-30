// Desktop shell: starts the Deck server in-process (or reuses one already running) and opens it in a window.
const { app, BrowserWindow, shell, globalShortcut } = require('electron');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const PORT = process.env.PORT || 4317;
app.setName('Claude Deck');

const IS_MAC = process.platform === 'darwin', IS_WIN = process.platform === 'win32';

// A double-clicked app (macOS Finder, Linux launcher) doesn't inherit the terminal PATH, so `claude`, `node`, `npx`
// etc. wouldn't be found. Ask the user's login shell for its PATH once at startup. Windows GUI apps already get the real PATH.
function fixPath() {
  if (IS_WIN) return;
  try {
    const sh = process.env.SHELL || '/bin/sh';
    const fish = /fish$/.test(sh);
    const cmd = fish ? 'printf "__P__%s__P__" (string join : $PATH)' : 'printf "__P__%s__P__" "$PATH"';
    const out = execFileSync(sh, ['-ilc', cmd], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = out.match(/__P__([\s\S]*?)__P__/);
    if (m && m[1]) process.env.PATH = [...new Set([...m[1].split(':'), ...(process.env.PATH || '').split(':')])].filter(Boolean).join(':');
  } catch {}
}

if (!app.requestSingleInstanceLock()) { app.quit(); } else {
  let win;
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

  async function start() {
    fixPath();
    const up = await fetch(`http://localhost:${PORT}/api/config`).then((r) => r.ok).catch(() => false);
    if (!up) { process.env.PORT = String(PORT); await import(pathToFileURL(path.join(__dirname, '..', 'server', 'index.mjs')).href); }
    win = new BrowserWindow({ width: 1500, height: 920, minWidth: 760, minHeight: 520, title: 'Claude Deck', backgroundColor: '#17171a', autoHideMenuBar: !IS_MAC, ...(IS_MAC ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 } } : {}), webPreferences: { contextIsolation: true } });
    win.loadURL(`http://localhost:${PORT}`);
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`http://localhost:${PORT}`)) { e.preventDefault(); shell.openExternal(url); } });
    globalShortcut.register(IS_MAC ? 'Alt+Space' : 'Control+Alt+Space', () => { if (win.isVisible() && win.isFocused()) win.hide(); else { win.show(); win.focus(); } });
  }

  app.whenReady().then(start);
  app.on('activate', () => { if (win) { win.show(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => globalShortcut.unregisterAll());
}
