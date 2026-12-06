# terminice

A chat client for Claude Code and OpenCode.

Drives either service over its own structured streaming protocol and renders the
conversation as Markdown, with a rich composer that writes the Markdown for you.

---

## What it does

- **Chat transcript** — Claude's replies rendered as Markdown with highlighted code,
  per-turn streaming, and a running session cost.
- **Approvals in the GUI** — anything Claude wants to do that needs permission arrives as
  a card with Allow / Always / Deny. Interactive questions arrive as cards with buttons
  and tick boxes; choosing an option selects it, and the button at the foot of the card
  sends the answers. `n` opens a notes pane beside a choice, which is sent with the
  answer. In the notes pane Enter chooses the focused option and `Ctrl+Enter` starts a new
  line — the *Enter key* setting is about the composer, not about answering a question.
- **Tool calls you can open** — every call shows the command and the first couple of lines
  it printed; expanding it reveals the exact input, the whole output and any hook that ran
  around it, with inputs and file output drawn in the file's own syntax. Cards take a focus
  ring, by keyboard or mouse, and **Expand all** opens every
  one at once. A call that changed a file shows its patch with the additions and removals
  tinted, the old lines beside the new ones wherever the card is wide enough for two
  columns and one column where it is not — and *Edit diffs* in the settings can ask for one
  column always.
- **Subagents get their own card** — when Claude delegates, the agent's conversation is
  nested inside the call that spawned it rather than interleaved with the main one, where
  it would read as things Claude never said. Collapsed by default; opening it shows what
  the agent said and did, then the report it handed back.
- **Reasoning, kept out of the way** — the thinking behind a reply is recorded above it,
  collapsed to its opening line. While a turn is still running, the wait shows how many
  reasoning tokens have been spent so far.
- **Plans get their own approval** — leaving plan mode is not a generic tool approval. The
  plan is shown in its own pane beside the transcript rather than repeated in the card, which
  offers *Start on this plan* and *Keep planning*; declining says why, so Claude revises
  rather than retries. See [Reading a plan](#reading-a-plan).
- **One window, told apart from the others** — every instance wears its own pastel window
  bar and names itself after its session, so several open at once are not a guessing game.
  See [The window bar](#the-window-bar).
- **Slash menu** — `/` opens a filterable list of all 74 commands, with real pickers for
  models, effort, permissions, MCP servers and Claude's own settings.
- **`@` file mentions** — two characters after an `@` open a menu of matching files, built
  from the service's own index where it has one — Claude Code's, or git for OpenCode, with a
  bounded walk only where git has nothing to say — so it agrees with what the terminal offers.
- **Dictation** — hold the space bar for half a second and speak. The spaces the hold typed
  are taken back and the words land where the caret was, punctuated and capitalised. The
  engine is Whisper, running on this machine: nothing is sent anywhere.
- **Fast mode** — while it is serving, the composer turns orange and carries a flame. See
  below for why it is normally off.
- **Rich composer** — bold, italic, strikethrough, inline code, fenced code blocks,
  bulleted and numbered lists, all with keyboard shortcuts, plus auto-pairing brackets
  and file-drop.
- **Copy a code block** — every fenced block in the transcript carries a copy button in its
  top right corner, which puts the code on the clipboard and turns into a tick for two
  seconds. What it copies is the code the message wrote, not the markup it was highlighted
  into, and without the newline the renderer puts after the last line.
- **Formatting that reads the document** — the toolbar reflects the Markdown around the
  caret, so it shows what is actually there rather than only a pending toggle.
- **Context from the CLI itself** — the header percentage is what `/context` reports, not
  a ratio computed here. Compaction shows a bar above the composer while it runs, then
  reports how much it freed. The bar does not track a percentage, because the CLI does not
  report one — see below.
- **The path follows the session, not the launch directory.** The CLI repeats its `init`
  event when the working directory changes, so the header updates when Claude moves — a
  turn later, since `init` opens a turn rather than firing the moment `cd` runs. `!`
  commands run where the session actually is rather than where it started.

## Architecture

| Layer | Choice |
|---|---|
| Shell | Tauri 2 — native window, system webview (WebView2 on Windows) |
| Backend | Rust, spawning `claude` over stream-json or `opencode acp` over the Agent Client Protocol |
| Composer | CodeMirror 6, Markdown as the source of truth |
| Transcript | `react-markdown` + `remark-gfm`, sanitised, `rehype-highlight` |

### Backends

The first launch asks which service to drive; **Settings → Startup service** can
choose a default so it does not ask. The service name in the title bar opens a
switcher, and switching asks for confirmation because it starts a new session in
the other service. The current session is saved by the service and appears in
the recent-sessions list.

Claude Code is driven over its long-lived stream-json control channel. OpenCode
is driven over ACP (`opencode acp`), a newline-delimited JSON-RPC protocol over
stdin and stdout. Both are presented through the same session API, so the
transcript, composer, approvals and settings are shared.

Three decisions are load-bearing; the reasoning is recorded in [CLAUDE.md](CLAUDE.md).

**Claude is driven over its structured protocol, never by scraping a TUI.** A terminal
stream has no message boundaries — it is a screen state that gets redrawn — and Claude
Code ships near-daily, so any parser keyed on rendered bytes is a standing liability.

**This is a chat client, not a terminal.** An earlier version wrapped a PTY in xterm.js
beside the chat. It was removed deliberately: a half-built terminal emulator was paying
for ConPTY packaging and an escape-sequence attack surface without earning it.

**The composer sends literal Markdown.** The rich view is a rendering of the same bytes,
so what the transcript shows is what was sent.

### How a Claude Code message flows

```
composer (Markdown) → send_claude_line → claude stdin   (NDJSON)
claude stdout       → applyClaudeLine   → chat transcript
```

One long-lived `claude` process serves every turn. Alongside the transcript runs a
**control channel** on the same stdin and stdout: the host sends
`{"type":"control_request", …}` and the CLI answers `control_response`, while the CLI
sends `can_use_tool` and `request_user_dialog` the other way. That channel is what makes
approvals, the command catalogue and the context reading possible.

The session is started with `--permission-prompt-tool stdio`. Without it the CLI has
nobody to ask, so anything that would prompt is silently **denied** rather than offered.

### How an OpenCode message flows

```
composer (Markdown) → session/prompt → opencode acp stdin   (JSON-RPC)
opencode acp stdout → session/update → applyAcpUpdate → chat transcript
```

One long-lived `opencode acp` process serves a session. Permissions, questions,
compaction, usage, commands and child sessions all arrive as `session/update`
notifications on the same channel; the client answers `session/request_permission`
and `elicitation/create` requests. OpenCode keeps its own session history, and
`session/load` replays it when a recent session is reopened.

---

## Prerequisites

| Requirement | Notes |
|---|---|
| **Node.js 20+** and **pnpm** | Frontend build |
| **Rust** (stable) | `rustup` — installs per-user, no admin needed |
| **MSVC C++ Build Tools** | **Required on Windows.** Rust's default host triple is `x86_64-pc-windows-msvc`, which needs `link.exe` |
| **CMake and LLVM** | **Only to build from source.** The speech engine compiles whisper.cpp and generates its bindings with bindgen, which loads libclang |
| **WebView2 runtime** | Preinstalled on Windows 11 |
| **Claude Code CLI** | Required for the Claude Code backend |
| **OpenCode CLI** | Required for the OpenCode backend; `opencode auth login` first |

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools `
  --override "--quiet --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Then `rustup component add rustfmt` if you want `cargo fmt`.

### Building the speech engine needs cmake and libclang

`whisper-rs-sys` builds whisper.cpp through the `cmake` crate and generates its bindings
with `bindgen`, which loads **libclang** at build time. Neither is on `PATH` by default:
cmake ships inside Visual Studio's BuildTools, and there is usually no LLVM install at all.

Either of these satisfies it:

- `python -m pip install --user libclang` — 26 MB, user-scoped, no administrator, removed
  again with `pip uninstall libclang`. It lands in
  `%APPDATA%\Python\Python3xx\site-packages\clang\native`.
- `winget install --id LLVM.LLVM -e` — the full toolchain, machine-wide, administrator.

`.cargo/config.toml` names both `LIBCLANG_PATH` and `CMAKE` so a plain `cargo build` works
with no shell setup. Delete the `LIBCLANG_PATH` line only if LLVM is installed properly,
since `C:\Program Files\LLVM` is one of the directories bindgen finds on its own. This is
the one part of the build that can fail for a reason that has nothing to do with the code.

### Windows toolchain note

Rust on Windows does not ship a linker. Compiling is two stages — source to object files,
then objects to an executable — and the second uses `link.exe` from the MSVC build tools.
Without it, `cargo` fails with `linker link.exe not found` before compiling anything.

This repository also contains `.cargo/config.toml` working around a second problem: on
this machine the Windows SDK records `ProductVersion = 10.0.26100` in the registry while
the directory on disk is `10.0.26100.0`. rustc derives its library search path from that
registry value, so it points somewhere that does not exist. The link then succeeds for
`kernel32.lib`, `ntdll.lib`, `userenv.lib` and `ws2_32.lib` — MSVC ships its own copies —
and fails on `dbghelp.lib`, which it does not, producing a confusing
`LNK1181: cannot open input file 'dbghelp.lib'` for a file that is present and intact.

Setting `LIB` to the real SDK directories resolves it, which is what the config does. If
the SDK is ever repaired, delete that file — the path is hardcoded and will not follow an
SDK upgrade.

## Getting started

```bash
pnpm install
pnpm app          # dev: Vite + the Tauri shell with hot reload
```

### Commands

| Command | What it does |
|---|---|
| `pnpm app` | Run the app in development with hot reload |
| `pnpm app:build` | Produce a distributable bundle |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm lint` | Biome lint and format check over the whole project |
| `pnpm lint:fix` | The same, applying every fix it can |
| `pnpm format` | `biome format --write` |
| `pnpm test` | Vitest over `src/` — linting runs first, via `pretest` |
| `pnpm test:watch` | Vitest in watch mode |
| `cd src-tauri && cargo test` | Rust unit tests |

`pnpm app:build` leaves a portable `terminice.exe` in `src-tauri/target/release/` — about
3.4 MB with nothing beside it, because the frontend is compiled in and the window is the
system's own webview — alongside a WiX MSI and an NSIS setup in `bundle/`. The NSIS setup
is the one to install: it installs per-user, needs no admin rights, and adds itself to
`PATH`.

### Configuration

Settings live in `~/.config/terminice-settings.json`, written by the settings menu.
Missing or malformed values fall back to defaults, and keys from older versions are
ignored, so a hand-edited file cannot stop the app from starting.

The file is also watched: edit it while the window is open — a cost rate, a font family — and
the window takes up what you wrote within a second, rather than holding a copy from startup and
writing it back over yours.

| Key | Values | Default | Meaning |
|---|---|---|---|
| `enterBehaviour` | `send` \| `newline` | `send` | What Enter does in the composer |
| `theme` | `dark` \| `light` | `dark` | Colour scheme |
| `defaultBackend` | `ask` \| `claude` \| `opencode` | `ask` | Which service a window starts with, or ask at launch |
| `voiceEnabled` | `true` \| `false` | `false` | Whether holding the space bar dictates |
| `nodeVersionManager` | `true` \| `false` | `true` | Ask fnm or nvm where node is, when it is not on `PATH` |
| `inputCostPerMillion` | number | `0` | Dollars per million input tokens, for a model the CLI cannot price |
| `outputCostPerMillion` | number | `0` | Dollars per million output tokens, same model |
| `cacheReadCostPerMillion` | number | `0` | Dollars per million tokens read from the prompt cache |
| `cacheWriteCostPerMillion` | number | `0` | Dollars per million tokens written to the prompt cache |

| Variable | Effect |
|---|---|
| `TERMINICE_CLAUDE_BINARY` | Full path to the `claude` executable, when it is not on `PATH` |
| `TERMINICE_OPENCODE_BINARY` | Full path to the `opencode` executable, when it is not on `PATH` |

### Logging

The application writes a log to `logs/terminice.log`, beside the executable and next to
`sessions/`. A development build logs everything from `trace` upwards; a released build
logs errors only. The level is chosen at launch:

```bash
terminice.exe --log-level debug
```

The same flag works from a terminal, a shortcut, or the `Target` field of a `.lnk`. It
takes `trace`, `debug`, `info`, `warn`, `error` or `off`, and `--log-level=debug` is
accepted as well. The file is appended to and rotated to `terminice.1.log` once it passes
4 MB, so it can be left on a machine that is meant to collect one.

Every error in the transcript has an **Open logs** button, and **Settings → View logs**
opens the same folder. The window's own lines travel to the same file as the backend's, so
one log covers a whole session.

### Node and version managers

A Start-menu launch inherits Explorer's environment, which has never run your shell
profile — so `node` can be missing even though a version manager is installed. When node is
not already on `PATH`, terminice asks the manager:

- **fnm** — `fnm env --json`; its multishell goes at the front of `PATH`.
- **nvm for Windows** — the symlink its `settings.txt` names, which is the directory
  `nvm use` repoints. A normal install needs nothing here: that symlink is already on the
  system `PATH`, so a Start-menu launch sees whichever version is selected.
- **nvm (macOS/Linux)** — `$NVM_DIR/alias/default` and the matching directory under
  `versions/node`. The original nvm changes only the shell's own `PATH` and uses no
  symlink, so another process has to rebuild the path from what is on disk.

What is found goes to Claude's tools and to `!` commands alike. A launch from a terminal
already has node, and is left exactly as it was. A per-project `.nvmrc`/`.node-version` is
not applied — select the version with your manager and it applies to the whole app.

The lookup can be turned off under **Settings → Node lookup**; a machine that would rather
the app never went looking keeps exactly the environment it was launched with.

#### What a session cost

The header shows the cost Claude Code reports, which is the real cost for Anthropic's own
models. For anything else it is not: a model served through a proxy has no published price,
and the CLI still reports a figure for it — one it flags with `hasUnknownModelCost` in its own
records. Measured against ~100 of those records, that fallback works out at roughly
$5.60/Mtok in and $25/Mtok out, which is not any real tier and is not what the proxy charges.

So a model the CLI cannot price is costed here instead, from the tokens each message reports,
at the rates in the settings — and shown as `≈$1.23` rather than `$1.230` to say which of the
two it is. With no rates given, such a session reports its cost as `cost —` rather than being
shown a number nobody is charged.

---

## The window bar

The window draws no decorations of its own: the bar across the top is the application's,
which is what lets it wear a colour per instance. Every window claims a pastel when it starts,
and the claim is exclusive across every running instance — so several projects open at once
are told apart at a glance, in the taskbar and in a screenshot.

The claim is a loopback port, one per colour, held open for the life of the process. Binding
one is atomic across processes and the operating system releases it the moment the process
ends, so an instance that is killed rather than closed leaves nothing to clean up. An instance
that finds all sixteen taken is drawn in the first colour rather than unstyled.

The bar carries the three window controls, and is dragged or double-clicked to move or
maximise the window. It also names the session: `terminice - <the first thing you asked>`.
Snap Layouts' hover flyout is the one thing this gives up — dragging to a screen edge,
`Win`+arrow and `Win`+`Z` all still work.

### Reading a plan

While a plan is waiting to be approved it is shown beside the transcript as well as on the
card, because the card has the buttons and not the room. It opens at four tenths of the width
of the chat area and the full height of it, so it never covers the composer.

Its edge can be dragged, or moved with the left and right arrow keys once it has the keyboard.
The rail on its right is what it collapses into: one press puts the plan aside and leaves the
icon, another brings it back. Approving or rejecting the plan takes both away, since there is
no longer a plan waiting on anything.

---

## The composer

| Shortcut | Action |
|---|---|
| `Enter` | Sends, unless *Enter key* is set to new line |
| `Shift+Enter` | Inserts a newline |
| `Ctrl+Enter` | Always sends |
| `Tab` | Indents a list item; anywhere else it leaves the composer for the Send button |
| `Shift+Tab` | Outdents a list item; anywhere else it leaves for the formatting toolbar above |
| `Ctrl+M` | **Cycles the permission mode** (Ask → Plan → Accept edits → Auto → Don't ask), from anywhere in the window |
| `Ctrl+P` | Shows the message as Markdown, and takes you back to editing it |
| `↑` / `↓` | At the very start or very end of the message, steps back and forward through prompts you have already sent |
| `Ctrl+]` / `Ctrl+[` | Indent / outdent the line, and list items with it |
| `Esc` | Clears the composer; pressed again, stops a running turn |
| `Ctrl+B` | Bold |
| `Ctrl+I` | Italic |
| `Ctrl+E` | Inline code |
| `Ctrl+Shift+X` | Strikethrough |
| `Ctrl+>` | Quote |
| `Hold Space` | Dictates, while dictation is switched on |
| `F6` | Puts the keyboard in the composer, from anywhere |
| `F11` / `Ctrl+Shift+F` | Gives the composer the whole window, hiding the chat; sending puts it back |
| `Ctrl+↑` / `Ctrl+↓` | Steps through the messages you sent; past the last one it goes to the end of the chat and puts the caret back in the composer |
| `Alt+S` | Turns on subagent navigation; `↑` and `↓` step through the subagents and `Esc` leaves it |

(The same list is in the app, under **Settings → Keyboard shortcuts**, written for whichever
platform it is running on.)

(`⌘` in place of `Ctrl` on macOS.) The browser keeps F11 for its own full screen, so
`Ctrl+Shift+F` is the binding that always reaches the page; F11 works where it gets through.
`Ctrl+M` is the mode switch, so indenting moved to
`Ctrl+]` — and Tab leaves the composer rather than inserting a tab, since the one place a
tab is structure rather than whitespace is a list item, where Tab still indents it.

**Prompt recall.** `↑` at the very start of a message steps back through what you have
already sent, and `↓` steps forward again; once browsing, the arrows keep stepping
whatever the caret is doing. The caret lands at the **start** of each recalled prompt, so
a recalled command reads without its menu springing open — the menu waits until the caret
is actually past the `/`. Editing a recalled prompt ends the browsing, and the arrows go
back to moving within what you are writing. Stepping past the newest entry gives you back
whatever you were half-way through typing, so browsing never costs a draft. Commands run
from the `/` menu go into the same history as the composer's own.

**Formatting buttons.** With a selection they apply to it; with nothing selected they
*arm* a style, so the next character typed is wrapped. Pressing the same style again
closes it, and anything left open is closed on send. Selecting text that is already
styled **removes** the style rather than adding a second pair of markers.

**The buttons show three states.** They read the Markdown around the caret, so they light
up inside styled text and show a dashed outline when a selection is only partly styled.
Just past a closing marker they read as off, because that is where typing really is
unstyled — inserting markers there would merge two runs into one.

**Margins matter.** Markdown will not open or close emphasis against whitespace, so
`**This is a test **` is literal asterisks and not bold at all. Markers are therefore
placed around the text *between* a selection's surrounding whitespace, and typing a space
while a style is armed leaves it armed rather than opening against the space.

**Lists.** Enter continues a list in the style it was started with, keeping the bullet
character and delimiter and renumbering ordered runs. Enter on an empty item ends the
list. Backspace at the start of an item clears its marker, or outdents it first when
nested.

**Other behaviours.** Brackets, quotes and backticks pair themselves; typing an opening
bracket over a selection wraps it. Asterisks pair only mid-word, so starting a bullet
with `*` still works. Dropping files inserts their paths, and two characters after an `@`
open the file menu — `Enter` or `Tab` takes the highlighted one, replacing what was typed
after the `@` and leaving the rest of the message alone. User messages render with
single newlines preserved.

**Sending mid-turn.** A message sent while a turn is running waits above the composer
rather than joining the transcript, because the conversation has not reached it yet. It
drops into the transcript where it was sent from once the turn ends. The `×` beside it
takes it back out of the queue before it runs — if the CLI has already picked it up, the
message stays, since the model has read it by then, and the app says what happened either
way.

## Slash commands

Type `/` as the first character and a menu opens under the composer — above it when there
is no room below. Typing filters **globally and fuzzily**, not by prefix, so `/cmp` offers
`/compact` and `/mcp`, and `/cimpct` still finds `/compact`. The closest match is selected,
so Enter usually takes what you meant; arrows move, and clicking works too.

Every one of the CLI's 74 commands is listed, including the ones that refuse to run
outside a terminal — those fail with the CLI's own message rather than being hidden here.

`Enter` runs the highlighted entry. `Tab` puts it in the composer instead, so you can add
arguments before sending it.

Entries that need more than a yes/no open a **submenu**: the parent closes, the submenu
takes its place, and its header names the parent with *esc to go back*. Real pickers are
built for:

| Command | Picker built from |
|---|---|
| `/model` | The CLI's `models[]`, with descriptions, and the current one marked |
| `/effort` | The levels the current model advertises |
| `/config` | Every key `/config` documents, with its legal values |
| `/mcp` | Live server list from `mcp_status` |
| `/context` | The CLI's own category breakdown, with token counts |
| `/output-style`, `/color` | The values the CLI lists for each |
| `/plugins`, `/skills` | What the CLI announced it had loaded |
| `/resume` | Past transcripts for this directory, newest first |

Two entries are terminice's own, not the CLI's: **Terminice settings** (theme, Enter key —
a separate file from Claude's settings) and **`/resume`**.

Changing the model or the permission mode goes over the control channel rather than being
sent as a `/config …` message. That distinction matters: a message changes the setting
without anything telling the app it happened, so the header would have kept showing the
old value.

The command catalogue, the model list and the context breakdown all come from the CLI's
`initialize` response rather than being hardcoded, so a new command or model appears here
without a code change.

### Sessions

`/resume` reopens a past transcript and replays it — messages, tool cards, and subagent
cards with the agents' own transcripts, read from the files the CLI keeps beside the
session. A session that was left
**waiting on a prompt** is kept alive rather than closed, and reopening it re-sends
`initialize`, which makes the CLI hand the outstanding request back — so the card
reappears and can still be answered. Resuming from a transcript after the app has
restarted genuinely cannot restore a pending prompt: the CLI does not persist those
across processes, and the app says so rather than pretending.

## Local commands
Typing `!` at the start of a message runs the rest in your shell instead of sending it to
Claude — the same idea as `!` in Claude Code's terminal UI. The composer's outline turns
bright green and thickens while it holds a command, and the `!` is spaced away from what
follows.

The command runs in bash, appears in the transcript with its output, and is handed to
Claude wrapped as `<bash-input>` and `<bash-stdout>`/`<bash-stderr>` — the same tags Claude
Code uses — so the model reads it the way it always has.

One addition: a `<bash-exit-code>` alongside them. Claude Code's own wrapper stops at the
output, which leaves success and failure to be inferred from whether stderr happens to be
empty — a command can fail silently and look identical to one that worked. With the code
present, the model reports "failed (exit 1)" and "succeeded (exit 0)" correctly, including
across several commands in one message.

**It travels with your next message rather than being sent on its own.** Running `!ls`
should not make Claude reply, and a user message is what starts a turn; the output waits
until you next say something, which is when Claude would have seen it anyway.

This is terminice's own implementation, because the CLI does not offer one. Verified by
sending `!ls tools` over stream-json: it reached the model as literal text, and Claude
decided for itself to call the Bash tool — the prefix means nothing on that channel. There
is no control request for running a command either; `bash`, `run_bash`, `execute_bash`,
`shell`, `run_command` and `execute_command` are each rejected as unsupported subtypes.
The `!` prefix is handled by the terminal UI itself, so doing it here means doing it
ourselves.

## Dictation

Hold the **space bar** for half a second and the composer starts listening; let go, and what
you said is put in where the caret was. A shorter tap is an ordinary space with no round trip
in the way of it: the first press is let through and the spaces it repeats are taken back
when the hold is recognised. Only the spaces *that press* typed are taken back — a space typed
deliberately before the hold is left alone, or the dictated words would run into the word
before them.

The caret says which part of it you are in: three upright bars while the microphone is open,
moving with your voice; three lines lying down while the words are being worked out; nothing
at all otherwise. A break in the speech collapses the bars, which falls out of the level
going to nothing rather than being a rule of its own.

**Nothing leaves the machine.** The engine is `whisper.cpp`, compiled into the app and run on
this processor, and the model is the only thing fetched: 142 MB of `ggml-base.en.bin` into
`~/.config/terminice/`, downloaded by the Rust side rather than the webview, from Hugging
Face, when you press the button in the settings. It is written to a `.part` file and renamed
only once it is whole. The `.en` means English-only; the `SpeechEngine` trait it sits behind
is what makes a second model or a second engine a small change.

Two things that decision rules out. The webview's own `SpeechRecognition` is not used: in
Chromium it is a thin client to a remote Google service, which is exactly the third party
this is here to avoid. And a streaming recogniser is not used, because a batch one is the
better fit — hold-to-talk gives the utterance a beginning and an end, so the whole clip is
available to the decoder, including the end, which is what makes Whisper as accurate as it
is and what gives punctuated, capitalised text for nothing.

It is **off by default**, because it changes what the space bar does.

Two platform traps come with a microphone. On Windows, with *Settings → Privacy & security →
Microphone → Let desktop apps access your microphone* off, a recording is a stream of
**zeros and no error at all** — the app says so rather than silently returning nothing. On
macOS the bundle's `Info.plist` needs `NSMicrophoneUsageDescription`; on Linux, a running
PipeWire or PulseAudio holds the ALSA `default` device, so cpal needs its
`pipewire`/`pulseaudio` features there.

## Known limitations

- **The OpenCode backend hides the Claude-only features rather than faking them.**
  Hooks, fast mode, prompt suggestions, MCP/plugin listing and Claude's five
  permission modes are not exposed by ACP, so those controls are absent while
  OpenCode is active. OpenCode's agent modes (Build, Plan) appear in the mode
  picker instead.
- **OpenCode's `@` suggestions come from terminice's own index.** ACP has no
  file-suggestion method, so `files.rs` uses `git ls-files` with a directory
  walk as the fallback.
- **OpenCode queued messages are kept by terminice.** ACP accepts one prompt at
  a time, so a message sent mid-turn waits here and is handed over when the
  current turn ends.
- **OpenCode plans appear in the transcript, not as an approval gate.** ACP
  reports a plan as an update, so there is no Start/Keep-planning card.
- **The context bar uses the used/size figures OpenCode reports.** The category
  breakdown is Claude Code's own `/context` reading.
- **OpenCode sessions are named by the service.** Claude Code transcripts carry a
  `slug` in newer versions; older transcripts have none and fall back to the
  first prompt.

- **Fast mode is off unless your organisation allows it.** `/fast` refuses in a session
  driven over stream-json until that session opts in, so the app passes
  `--settings {"fastMode":true}` at launch. That only clears the SDK's own gate: an
  organisation's policy still overrides it, and the CLI's reason changes from
  `sdk_opt_in_required` to `preference`. Opting in cannot force it on. On the machine this
  was built on the account is blocked by policy, so the composer stays its normal colour
  and the reason is available on hover whenever it is on.
- **Subagent output is only forwarded because a flag asks for it.** `--forward-subagent-text`
  is passed for every session, and it multiplies stream volume: a subagent's reasoning is
  forwarded too. A session that never delegates pays nothing for it.
- **Prompt suggestions are nearly always absent.** The app asks for them with
  `--prompt-suggestions`, and the CLI answers with a `prompt_suggestion` message only when
  its own rollout has the feature switched on for the account — on this machine
  `prompt_suggestion_generate` sits at `0.01`. The app renders one whenever it arrives, but
  most sessions will never see one, and that is the CLI's decision rather than a fault here.
- **Reasoning is only as present as the model makes it.** The blocks arrive and are shown,
  but how much they contain is the provider's business: the same session can return a full
  chain of thought on one turn and an empty block on the next.
- **`!` commands need bash.** Claude Code runs them in bash, so terminice does too, looking
  on `PATH` first and then in the usual Git for Windows locations — including the per-user
  install under `%LOCALAPPDATA%\Programs\Git`, which is not always on `PATH`. The `bash.exe`
  that Windows ships in `System32` for WSL is passed over: it runs commands inside Linux,
  and starting that distribution can wait indefinitely where virtualisation is not allowed.
  Without any bash, it falls back to `cmd`, where shell syntax will not work the way you
  expect.
- **A `!` command runs until it finishes.** There is no timeout. A command that never
  returns leaves its card showing `running…`, and Stop is the way out of it.
- **The compaction bar cannot show real progress.** Verified by logging every event during
  a compaction: the CLI emits `system/status` with `status: "compacting"` when it starts and
  `system/compact_boundary` when it ends, with nothing in between. There is no percentage
  to draw, so the bar slides rather than filling, and the label shows the token count from
  the last context reading — the only figure that is actually known while it runs.
- **MCP servers are read-only.** The CLI rejects `toggle_mcp_server` as an unsupported
  control subtype (verified), so servers can be listed and reconnect/enable/disable issued
  for *all* of them via `/mcp`, but not toggled individually.
- **Four commands are terminal-only.** `focus` and `plugin` refuse cleanly; `doctor` and
  the interactive parts of `mcp` and `config` need a real terminal. They are listed and
  will say so when run. Note that the CLI's `terminal_slash_commands` list is a *hint, not
  the truth* — it marks `color` and `reload-plugins` as terminal-only, and both work.
- **The model name and cost appear after the first reply**, because the CLI only
  announces them once it has work to do.
- **One session at a time.** No tabs. At most three finished sessions are kept loaded.
- **Hook events carry no tool-use id**, so a hook is attributed to the newest unfinished
  call with a matching name. With parallel tool calls that can be the wrong card; the chip
  names the hook itself so the guess is inspectable.
- **How you get a `terminice` command depends on the platform.** The app opens the
  directory given as `argv[1]` when that is a directory, then the working directory, so
  `terminice` from inside a project opens that project. A working directory that is the
  application's own folder — which is what a Start menu or desktop shortcut gives, since a
  shortcut created without a working directory of its own starts the process where the
  executable lives — opens the **home directory** instead, because the install folder is
  nowhere anyone wants to work.
  - **Windows** — the NSIS installer is per-user, so it asks for no admin rights, installs
    under `%LOCALAPPDATA%\terminice`, and appends that to your `PATH`. The uninstaller
    takes it back off.
  - **Linux** — the `.deb` and `.rpm` put the binary in `/usr/bin`, which is already on
    `PATH`. Nothing to configure.
  - **macOS** — nothing is added. The `.app` goes to `/Applications` and a command needs a
    symlink into `/usr/local/bin`, which is not created for you.
- **Every invocation is a new instance.** Nothing wraps the binary, so `terminice` in a
  second terminal opens a second window rather than handing the directory to the running
  one. That is deliberate.
- **MCP servers cannot ask for input.** An `elicitation` request has no card, so it is
  refused with the reason rather than left hanging — a control request the CLI is blocked on
  has to be answered one way or the other.
- **Images are not supported.** The CLI's stream-json takes text; image input needs the
  Agent SDK rather than the CLI.
- **Dictation is unproven on a real voice.** Everything around it is tested, but it was
  built on a machine with no microphone, so capture, accuracy and how half a second feels
  are all untried. `HOLD_TO_TALK_MS` in `src/lib/voiceHold.ts` is the number to turn, and
  the model is chosen in `src-tauri/src/speech.rs`.
- **Remote and cloud sessions are not supported.** `remote_control_available` is `false`
  on the machine this was written against, so nothing was built for them.

## Roadmap

**Transcript virtualisation** is the one thing planned and deliberately not built. The
wasteful half was fixed: `patchState` skips the write when a reducer hands back the state it
was given, and the pane memoises its rows, which over a captured stream of 1,282 events took
row renders from 1,282 to 3. What is left is node count alone, and nobody has measured
whether that is a problem — so the honest position is to measure a long session's render
time before building anything. If it does turn out to be needed it is not a drop-in:
auto-scroll, find-in-page and anchoring all break under a window, and these entries have
variable, user-controlled heights.

Beyond that:

1. **CLI launcher** — a shim on `PATH` that hands the working directory to a running
   instance over a socket, so every invocation is not a new window.
2. **Conversation branching** — edit an earlier turn and re-run from there.
3. **Dictation beyond English** — the `SpeechEngine` trait exists for it, and nothing else
   would have to change.

## Layout

```
assets/logo/             logo master and icon sources
src/                     frontend (React + TypeScript)
  components/            presentational components
  hooks/                 session lifecycle and the control protocol
  lib/                   pure helpers: formatting, lists, protocol decoding, fuzzy match
  types.ts               shared types
src-tauri/src/
  lib.rs                 app wiring and the command registry
  claude.rs              the Claude session over stream-json
  sessions.rs            stored transcripts, for /resume
  settings.rs            persisted user settings
  startup.rs             the directory to open in
  path.rs                PATH lookup
  home.rs                home directory
```
