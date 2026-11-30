// node-pty ships a `spawn-helper` binary that can lose its exec bit on install (posix_spawnp failed). Restore it.
import fs from 'node:fs';
import path from 'node:path';
const walk = (d) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name === 'spawn-helper') fs.chmodSync(p, 0o755); } } catch {} };
walk(path.resolve('node_modules', 'node-pty'));
