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

## Quick start

Requirements: Node 20+, and the `claude` CLI installed and logged in (run `claude` once in a terminal to confirm).

```bash
npm install
npm start          # then open http://localhost:4317
```

Environment variables: `PORT` (default `4317`), `DECK_CWD` (default folder for new chats; defaults to your home), `CLAUDE_BIN` (path to the CLI if it is not found automatically).

Shortcuts: `Enter` send · `Shift+Enter` newline · `Esc` stop · `⌘K` new chat · `⌘B` toggle sidebar.

## Run it as a desktop app (macOS)

Build a standalone `Claude Deck.app`:

```bash
npm install
npm run dist
open "dist/mac-arm64/Claude Deck.app"     # Apple Silicon; the folder is mac/ on Intel
```

Drag the app into `/Applications` to keep it. For a shareable disk image use `npm run dist:dmg`. To run the Electron shell without packaging, use `npm run electron`.

Notes:
- The app is unsigned. A build you make yourself opens normally; one downloaded from elsewhere needs right-click → Open the first time.
- `Alt+Space` shows or hides the window from anywhere.
- GUI apps don't inherit your terminal's `PATH`, so on launch the app asks your login shell for it. That is how it finds `claude`, `node`, `npx` and the tools your MCP servers need. If `claude` still isn't found, set `CLAUDE_BIN`.
- If a dev server is already running on the port, the app reuses it instead of starting a second one.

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
```

## Troubleshooting

- **Terminal tab says `posix_spawnp failed`** — run `node scripts/fix-pty.mjs` (it runs on `npm install`).
- **"Failed to start claude"** — set `CLAUDE_BIN=/path/to/claude`.
- **Nothing happens after sending** — run `claude` in a terminal and make sure you are logged in.
- **Port in use** — start with `PORT=4400 npm start`.
