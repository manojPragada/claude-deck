# Claude Deck

A local desktop and browser interface for the **Claude Code CLI**. It gives you a proper chat UI — live streaming, tool cards, diffs, permission buttons, file attachments, a preview panel and an embedded terminal — while the actual work is still done by the real `claude` process on your machine.

It is not a separate AI client. There is no API key to configure and nothing is sent anywhere except by Claude Code itself.

## What you get

- **Live streaming** of text and thinking as it is generated, a status line ("Writing…", "Using Bash…", elapsed time) and a stop button.
- **Tool activity as quiet one-liners** that expand to show the command, output, or a diff for edits.
- **Permission prompts as buttons** — Allow, Always allow, Auto-accept edits, Deny — plus multiple-choice questions from Claude.
- **Attachments** — paperclip, drag-and-drop, or paste. Images go to Claude directly; other files (CSV, PDF, code…) are saved to `~/.claude-deck/uploads/` and Claude reads them from there.
- **Preview panel** — HTML (sandboxed), images, PDF, markdown and highlighted source. It opens automatically when Claude writes one of those files and reloads when it changes. Also a file browser and a **Web** tab for framing your local dev servers.
- **Embedded terminal** — a real shell, or the full Claude Code TUI, in the chat's folder.
- **Chats persist** across reloads, and past Claude Code sessions are listed so you can resume them.
- Slash-command autocomplete, input history (↑), notifications when a run finishes or needs approval.

## Platform support

| | macOS | Linux | Windows |
|---|---|---|---|
| Run from source (`npm start`) | yes | yes | yes |
| Desktop app | `.dmg` / `.app` | `.AppImage` / `.tar.gz` | installer `.exe` / `.zip` |
| Embedded terminal | zsh/bash | `$SHELL` (bash/zsh/fish…) | PowerShell |
| Global show/hide hotkey | `Alt+Space` | `Ctrl+Alt+Space` | `Ctrl+Alt+Space` |
| Shortcuts use | `⌘` | `Ctrl` | `Ctrl` |

Status: developed and tested by hand on macOS (Apple Silicon). The Linux and Windows code paths are implemented and are exercised by the CI workflow in `.github/workflows/build.yml`, which runs the smoke test (`npm run smoke`) and builds the desktop app on all three systems. Treat Linux and Windows as newly supported until you've run them on your own machine, and please report anything that breaks.

## Quick start (all platforms)

**1. Install the prerequisites**

- **Node.js 20 or newer** — <https://nodejs.org> (or your package manager / nvm).
- **The Claude Code CLI, installed and logged in.** Install it from the Claude Code docs, or with npm:
  ```bash
  npm install -g @anthropic-ai/claude-code
  claude          # run once to log in, then exit
  ```
- **Linux only:** build tools, because the terminal module (`node-pty`) has no prebuilt Linux binary and compiles on install.
  - Debian/Ubuntu: `sudo apt install build-essential python3`
  - Fedora: `sudo dnf install gcc-c++ make python3`
  - Arch: `sudo pacman -S base-devel python`
- **Windows only:** Windows 10 version 1809 or newer (needed for the terminal). No compiler is needed. Claude Code has its own Windows requirements (for example Git for Windows) — follow its docs.
- **macOS:** nothing extra.

**2. Get the code and start it**

macOS / Linux (bash, zsh):
```bash
git clone <your-repo-url> claude-deck && cd claude-deck
npm install
npm start
```

Windows (PowerShell):
```powershell
git clone <your-repo-url> claude-deck; cd claude-deck
npm install
npm start
```

Then open **http://localhost:4317**.

**3. Optional settings** (environment variables)

| Variable | Meaning | Default |
|---|---|---|
| `PORT` | Port to listen on | `4317` |
| `DECK_CWD` | Default folder for new chats | your home folder |
| `CLAUDE_BIN` | Full path to the `claude` executable, if it isn't found automatically | auto-detected |

Setting them:
```bash
# macOS / Linux
PORT=4400 DECK_CWD=~/projects npm start
```
```powershell
# Windows PowerShell
$env:PORT = 4400; $env:DECK_CWD = "$HOME\projects"; npm start
```
```bat
:: Windows cmd
set PORT=4400 && npm start
```

**Shortcuts:** `Enter` send · `Shift+Enter` newline · `Esc` stop · `Cmd/Ctrl+K` new chat · `Cmd/Ctrl+B` toggle sidebar.

## Run it as a desktop app

The desktop app is the same UI in an Electron window. Because the terminal uses a native module, **build the app on the operating system you want to run it on** (or let CI build all three — see below).

```bash
npm install
npm run dist:mac      # macOS   -> dist/Claude Deck-<ver>-mac-<arch>.dmg and .zip
npm run dist:win      # Windows -> dist/Claude Deck-<ver>-win-<arch>.exe (installer) and .zip
npm run dist:linux    # Linux   -> dist/Claude Deck-<ver>-linux-<arch>.AppImage and .tar.gz
```

For a quick unpacked build to try locally, run `npm run dist` instead (macOS: `dist/mac-arm64/Claude Deck.app`, or `dist/mac/` on Intel). To run the Electron window straight from source without packaging, use `npm run electron`.

**macOS**
- Open the `.dmg` and drag **Claude Deck** to Applications, or open the `.app` directly.
- The app is not notarized. One you built yourself opens normally; one downloaded from elsewhere needs right-click → **Open** the first time.

**Windows**
- Run the installer `.exe` (you can choose the install folder), or unzip the `.zip` and run `Claude Deck.exe`.
- The installer is unsigned, so SmartScreen may warn: click **More info → Run anyway**.

**Linux**
- AppImage: `chmod +x "Claude Deck-*.AppImage" && ./Claude\ Deck-*.AppImage`.
  - On Ubuntu 22.04+ it needs FUSE 2: `sudo apt install libfuse2`. Or skip FUSE with `./Claude\ Deck-*.AppImage --appimage-extract-and-run`.
  - If it exits with a sandbox error, run it once with `--no-sandbox` or enable unprivileged user namespaces for your distro.
- `.tar.gz`: extract and run the `claude-deck` binary inside.

**Build all three in the cloud:** push to GitHub and the **build** workflow produces a macOS, Linux and Windows artifact on every push (Actions tab → run → Artifacts). You can also start it manually with *Run workflow*.

Desktop-app notes:
- GUI apps don't inherit your terminal's `PATH`. On macOS and Linux the app asks your login shell for it at launch, which is how it finds `claude`, `node`, `npx` and your MCP servers' tools. On Windows the normal `PATH` is used. If `claude` still isn't found, set `CLAUDE_BIN`.
- The global hotkey shows/hides the window from anywhere (`Alt+Space` on macOS, `Ctrl+Alt+Space` on Linux/Windows).
- If a server is already running on the port (for example from `npm start`), the app reuses it instead of starting a second one.
- Only one copy of the app runs at a time; opening it again focuses the existing window.

## How it connects to Claude in your terminal

There is nothing to pair or log in to. When you start a chat, the Deck server runs the same binary you use in your terminal as a child process:

```text
claude -p --input-format stream-json --output-format stream-json \
       --verbose --include-partial-messages \
       --permission-prompt-tool stdio \
       [--model …] [--permission-mode …] [--resume <id>] --add-dir ~/.claude-deck/uploads
```

```text
Browser / Electron window  <── WebSocket ──>  Deck server (Node)  <── stdin/stdout JSON lines ──>  claude CLI
                                                     │
                                                     └── PTY (node-pty) ──> shell or claude TUI  (Terminal tab)
```

- **Same identity and config.** Because it is the genuine CLI, it uses your existing login, `~/.claude` settings, CLAUDE.md files, memory, skills, plugins, hooks and MCP servers. Whatever works in your terminal works here.
- **Streaming.** The CLI's `stream-json` mode emits one JSON event per line (text deltas, tool calls, tool results, final result). The server forwards them to the UI, which renders them live.
- **Permissions.** With `--permission-prompt-tool stdio` the CLI sends a `can_use_tool` request instead of blocking on a terminal prompt. The UI shows it as buttons and writes the answer back on stdin.
- **Sessions.** Each chat is one long-lived `claude` process, so it keeps context and survives a reload. Past sessions are read from `~/.claude/projects/*.jsonl` and resumed with `--resume`, so chats started in a terminal show up here and the other way round.
- **Terminal tab.** A separate PTY running a shell or the interactive `claude` TUI in the same folder, for anything the structured UI doesn't cover.

`stream-json` is the CLI's own protocol and may change between versions. Event handling lives in `public/app.js` (`handle`, `onStream`, `onAssistant`) and process wiring in `server/index.mjs` (`Session`).

## Security

This app can run commands as you, so treat it like a terminal.

- The server binds to `127.0.0.1` only and rejects requests whose `Host` or `Origin` isn't `localhost`/`127.0.0.1` on its port, which blocks cross-site and DNS-rebinding attempts. **Do not expose the port** to a network or tunnel.
- Rendered markdown is sanitized with DOMPurify. Previewed HTML runs in an iframe sandboxed **without** same-origin access, so it can't reach the Deck's API.
- Permission mode defaults to "Ask first". "Bypass all" turns prompts off — use it deliberately.
- Attachments are stored unencrypted in `~/.claude-deck/uploads/` and are not deleted automatically.

## Project layout

```text
server/index.mjs     HTTP + WebSocket server, claude process manager, PTY, upload/file APIs
public/              index.html, style.css, app.js — no framework, no build step
electron/main.cjs    desktop wrapper (PATH fix, single instance, global hotkey)
scripts/fix-pty.mjs  postinstall: restores node-pty's spawn-helper exec bit
scripts/smoke.mjs    cross-platform self-check (used by CI)
.github/workflows/   builds and smoke-tests on macOS, Linux and Windows
```

## Troubleshooting

- **Terminal tab says `posix_spawnp failed` (macOS/Linux)** — run `node scripts/fix-pty.mjs` (it runs automatically on `npm install`).
- **`npm install` fails building `node-pty` (Linux)** — install the build tools listed in Quick start.
- **Terminal doesn't open on Windows** — you need Windows 10 1809+ (ConPTY). Update Windows or use the browser version with an external terminal.
- **"Failed to start claude"** — set `CLAUDE_BIN` to the full path (`which claude` on macOS/Linux, `where.exe claude` on Windows). npm installs on Windows create `claude.cmd`; that's handled automatically.
- **Nothing happens after sending** — run `claude` in a terminal and make sure you are logged in.
- **Port in use** — start with another port: `PORT=4400 npm start` (PowerShell: `$env:PORT=4400; npm start`).
- **Run the self-check** — `npm run smoke` starts a temporary server and tests the UI, API, preview paths, uploads and the terminal. It doesn't need the `claude` CLI.
