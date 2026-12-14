# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Commands

```bash
pnpm install
pnpm app                  # dev: Vite + Tauri shell with hot reload
pnpm app:build            # distributable bundle
pnpm typecheck            # tsc --noEmit — run this after every frontend change
pnpm build                # frontend assets only
pnpm lint                 # biome check — lints and formatting-checks the whole project
pnpm lint:fix             # the same, applying every fix it can
pnpm format               # biome format --write
pnpm test                 # vitest run — `pretest` runs `pnpm lint` first
pnpm test:watch           # vitest, in watch mode
cd src-tauri && cargo test
```

Always run `pnpm typecheck` after touching TypeScript. Biome is the linter and formatter
for everything it can parse — TypeScript, JSON and CSS — configured by `biome.json`. Rust
is outside its reach, so `src-tauri` is still governed by `cargo` and `cargo clippy`.

Tests are Vitest, colocated beside the file they cover as `*.test.ts` or `*.test.tsx`, and
run in jsdom. `src/test/setup.ts` loads the jest-dom matchers and the jsdom polyfills
CodeMirror needs; `src/test/tauriMock.ts` stands in for the Tauri IPC bridge and is
aliased as `@test/tauriMock`, so a test that needs IPC starts with:

```ts
vi.mock("@tauri-apps/api/core", () => import("@test/tauriMock"));
```

Commands are then answered with `routeInvoke("command_name", handler)`, and a Channel the
app created is driven with `sessionChannel().emit(event)`. Reach for a test double only
where the code actually crosses into Tauri; `src/lib` is mostly pure and needs none.

**`pool: "vmThreads"` in `vite.config.ts` is deliberate, and does not cost isolation.**
There are sixty-odd test files and a jsdom environment is a couple of seconds each to
build, which the default pool pays per file — it was most of the suite's wall clock, and
Vitest says so after every run. This pool builds one environment per worker and reuses it
for every file that worker runs, while each file still gets a fresh module registry, so
the `vi.mock` at the top of every file and the module state behind it stay that file's own.
Measured: 28s before, 11s after, and the suite passes in a shuffled order as well. Do not
"simplify" it to `isolate: false`, which is the other thing Vitest suggests and is a
genuinely different trade — that one shares module state between files.

## Architecture decisions — do not relitigate

These were settled after research and are load-bearing. If you think one is wrong, raise
it with the user rather than quietly changing it.

1. **Tauri, not Electron.** Electron bundles Chromium *and* Node. A Node runtime inside
   the app is exactly what the user is trying to escape: the whole point of terminice is
   that it has no opinion about which Node version a project uses. Tauri uses the system
   webview (WebView2 on Windows, already present) and a Rust backend that execs the
   `claude` CLI directly.

2. **No terminal pane — this is a chat client for Claude Code, not a terminal.** An
   earlier version wrapped a PTY in xterm.js alongside the chat. It was removed
   deliberately: the app is for driving agents, and a half-built terminal emulator was
   paying for `portable-pty`, ConPTY packaging and an escape-sequence attack surface
   without earning it. Do not reintroduce one without asking.

3. **Claude is driven over stream-json, never by scraping the TUI.** A terminal stream has
   no message boundaries — it is a screen state that gets redrawn — and Claude Code ships
   near-daily, so any parser keyed on rendered bytes is a standing liability. The CLI
   supports a long-lived bidirectional session (`--input-format stream-json`); that is
   what `claude.rs` uses.

4. **The session runs with `--permission-prompt-tool stdio`, and that flag is not
   optional.** Without it the CLI has nobody to ask, so every tool that would prompt is
   silently *denied* — writes fail and the agent says so in prose. The flag routes those
   decisions to us as `control_request` messages. Removing it disables approvals,
   `AskUserQuestion` and everything built on them.

5. **Everything interactive travels over the control channel.** `initialize` returns the
   command/model/agent catalogue; `get_context_usage` returns the context reading and its
   breakdown; `can_use_tool` asks for approval; `set_permission_mode`, `set_model`,
   `interrupt`, `mcp_status` and `get_usage` drive the session. Do not compute locally what
   the CLI already reports — the header percentage is the CLI's own `percentage`, not a
   ratio we derived, because the two disagree (the real window is smaller than
   `modelUsage.contextWindow`). The host-initiated subtypes the CLI accepts are a closed
   list — `initialize`, `file_suggestions`, `read_file`, `get_workspace_diff`,
   `get_context_usage`, `get_usage`, `mcp_status` — and anything else answers with a typed
   `{"subtype":"error","error":"Unsupported control request subtype: …"}` rather than
   hanging, so probing one is safe. `read_file` and `get_workspace_diff` are unused so far.

6. **A control request must always be answered.** The CLI blocks indefinitely on one, with
   no deadline, so a request we cannot render has to be refused explicitly
   (`enqueuePrompt` does this) rather than dropped.

7. **The composer sends literal Markdown.** The rich rendering is a view of the same
   bytes. Do not strip it to plain text — the agent understands Markdown, so `- item`
   becomes a real list.

8. **Never enable `rehype-raw`.** Model output is untrusted: prompt injection means a
   hostile repository can reach the renderer. `MessageBubble` sanitises with
   `rehype-sanitize`, and that ordering (sanitise, then highlight) is deliberate.

9. **The `!` shell prefix is terminice's own, and it has to be.** Verified: sending `!ls`
   over stream-json delivers the literal text to the model, which then decides for itself
   whether to call Bash — the CLI does not interpret the prefix on that channel, and no
   control request runs a command (`bash`, `run_bash`, `execute_bash`, `shell`,
   `run_command`, `execute_command` are all rejected). The terminal UI handles `!` itself,
   so parity means running the command here and handing Claude the result in the wrappers
   the CLI uses, `<bash-input>` and `<bash-stdout>`/`<bash-stderr>`.
   Deliberate addition: a `<bash-exit-code>`. Verified against real transcripts that the
   CLI sends no exit code and no extra message fields, which leaves failure to be inferred
   from an empty stderr — a command can fail quietly and look like one that worked. Do not
   remove it to "match the format"; it is the one thing here that is better than parity.

   **Re-checked against the binary, and the answer is still no — but for a reason worth
   writing down.** `claude.exe` does contain a `bash_command` frame with a `{uuid, command,
   cwd}` shape and a `runHeadlessBashCommand` function, which looks like the way in. It is
   not: every occurrence sits in the Remote Control / headless-cloud protocol, where a
   *cloud* session asks *this* computer to run something over the network. The message
   types the local `--input-format stream-json` channel accepts are a separate, closed list
   — `stream_event`, `tool_progress`, `tool_use_summary`, `rate_limit_event`,
   `prompt_suggestion`, `conversation_reset`, `command_lifecycle`, `transcript_mirror`,
   `auth_status`, `active_goal`, `autocompact_state`, `keep_alive`, `control_request`,
   `control_response`, `control_cancel_request` — and no control subtype in it runs a
   command. The terminal UI's own `!` handler (`tengu_input_bash`, which is what emits
   `<bash-stdout>`) is internal to the TUI and is not reachable from here.

   So `!` cannot share the shell the Bash tool uses, and that is the whole of what is
   missing: the command runs in a fresh `bash -c` in `shell.rs` rather than in the CLI's
   long-lived shell, so an `export` or a `cd` does not reach Claude's own tool calls, and a
   command that prompts on stdin gets EOF instead. The wrappers are right; the shell is not
   the same one.
- **A local command that leaves something running is over when the shell exits, not when its
  pipes close.** `Command::output()` waits for the child's stdout to reach end-of-file, and a
  process the command started in the background — `!code .`, `!pnpm dev`, anything with a `&`,
  even `(cmd &)` in a subshell — inherits those pipes and holds them open. Waiting for them is
  waiting for the *command's children*, which can be forever: measured, `echo plain` returned and
  `sleep 30 & echo backgrounded` never did. So `shell.rs` reads both streams on threads of their
  own, waits for the shell, and gives what is left in the pipe a quarter of a second to arrive.
  Do not put `output()` back, and do not "simplify" it to reading the pipes inline — the whole
  point is that reading is not the same wait as running. Two consequences worth knowing: a
  command's output is what it wrote *before* the shell exited, and the reader threads keep
  draining past the cap rather than closing the pipe, because a process left running that finds
  its reader gone blocks the moment the pipe fills — and killing what the reader started is not
  this application's business.
- **A local command streams, and Stop is a poll rather than a second handle on the child.** Every
  chunk of stdout and stderr arrives over a `Channel<ShellEvent>` as the reader threads read it,
  and an `exit` event ends the card. That is what makes a command that prints a URL and then waits
  — `aws sso login` is the one that found this — readable while it is stuck rather than only after
  it is killed. Stopping cannot come from another thread holding the `Child`: `wait()` borrows it
  mutably and blocks, so the runner polls `try_wait` every 50ms and kills the child itself when the
  flag `stop_shell_command` set is seen. The flag lives in `ShellCommands`, keyed by the id the
  frontend minted, and the entry is removed when the command ends. A reader thread stops *sending*
  once the shell has exited and the grace has passed, but keeps draining the pipe, for the same
  reason the old collector did: a background child that finds its reader gone blocks on a full
  pipe. A stopped command reports `stopped: true` and no code, because the code a killed shell
  hands back is an artefact of the kill.
- **The model and the card are fed differently, and the hook is where they part.** The card is
  updated per chunk through `withShellOutput`, which caps at `MAX_DISPLAY_OUTPUT` as it goes. The
  text handed to Claude is accumulated raw in the hook and capped with `capForModel` when the exit
  arrives, so the display cap cannot eat the model's 30,000 characters. Do not read the model's
  copy back out of the transcript entry.

## Backends

The window drives one of two services. The launch picker (unless `defaultBackend`
names one) chooses the first; the service name in the title bar is a switcher and
asks for confirmation before starting a new session in the other service.

- **Claude Code** — `src-tauri/src/claude.rs` spawns `claude` over its stream-json
  control channel. `useClaudeChat` and `claudeProtocol.ts` own that protocol.
- **OpenCode** — `src-tauri/src/opencode.rs` spawns `opencode acp` and pumps
  newline-delimited JSON-RPC. `src/lib/acp.ts` is the client,
  `src/lib/openCodeProtocol.ts` maps ACP `session/update` notifications into
  `ChatEntry[]`, and `useOpenCodeChat` owns the session.
- Both hooks return `AgentSession` from `src/hooks/agentSession.ts`;
  `useAgentChat` dispatches to the chosen one, and `AgentCapabilities` gates what
  a backend does not expose. The UI consumes the same `ChatState`/`ChatEntry`
  model for both.
- Session names come from the service: OpenCode's `session_info_update.title`,
  and Claude Code's transcript `slug` when the record carries one. Older Claude
  transcripts have no slug, so the first prompt is the fallback.
- `files.rs` supplies `@` suggestions for OpenCode because ACP has no
  file-suggestion method. **A new session is created by its first message.** `session/new` is a
  write to the service's own history, so a window that was only opened left a "New session"
  entry in the recent list and the `/resume` menu; `bootstrap` now stops after `initialize` and
  the session list, and `send` creates the session before starting the first turn. The model and
  mode are only known once a session exists, which is why the header's mode button is hidden
  while there is none. Queued messages are client-side for OpenCode because
  ACP accepts one prompt at a time, so a message that leaves the queue is moved to the end
  of the transcript as it is taken up: it was appended while the previous answer was still
  uncommitted, and its place is after that answer rather than before it. A turn ending
  leaves the rest queued — the opposite of Claude, whose CLI takes them all at the
  boundary — which is what `withAcpTurnOver` is for, and an interrupt or an exit drops them
  because they were never sent. OpenCode plans are transcript entries rather than an
  approval card, and its modes are the agent list, not Claude's five permission modes.
- **ACP names its tools its own way, and the cards only speak Claude's.** `read`, `edit`,
  `write`, `shell`, `grep` are normalised in `openCodeProtocol.ts` (`displayToolName`) to
  `Read`, `Edit`, `Write`, `Bash`, `Grep`, which is what the language lookup, the input
  renderers and the permission card key on. An ACP `title` that only repeats the tool's own
  name — including the display name resolved from a title-only call — is dropped rather than
  drawn twice, leaving the input summary as the title; a shell's title becomes the command,
  which is the one case where it says something the name does not. OpenCode names input files
  as `filePath`, which the shared input, detail and file-path readers all accept alongside
  Claude's snake_case keys. **An edit's result is the unified
  patch**, taken from `rawOutput.metadata.files[].patch` rather than from the content blocks:
  the content diff carries no hunk header, so the card would draw it as plain text instead of
  the two-column view. The content diff is the fallback, given a synthetic `@@` line so it is
  still recognised as a patch. A read's text opens with a line naming the file and range,
  which the header already says, so it is taken off before the code is highlighted.
- **An elicitation pairs each question with a `<key>_custom` field, and that field is not a
  question.** OpenCode sends a question as `q0` plus a `q0_custom` free-text field, which is
  where an answer of the reader's own is sent; `questionPrompt` leaves the latter out, so each
  question is drawn once instead of twice. The choices live under `oneOf` for a single answer
  and under `items.anyOf` for a tick-any one — both are read — with the option's label in
  `const`/`title` and its explanation in `description`, which is the subtitle. A question with
  no choices is free text and is drawn with only the typed-answer row, labelled "type an
  answer".

## Code style

- **Functional style.** Small functions with a single responsibility.
- **One function per file** where practical — see `src/lib/` and `src-tauri/src/path.rs`.
- **TSDoc on every exported function**, with `@param` and `@returns`, and `@throws` where
  relevant. Rust uses `///` doc comments the same way.
- **Document what a function does now, not what it used to do.** No "changed from X to Y".
- **Avoid inline comments.** If a line needs explaining, the explanation belongs in the
  function's TSDoc, or the code should be extracted into a named function. The narrow
  exception is an empty `catch` block, where a comment is the only way to say why
  swallowing is correct.

## Conventions

- **Frontend/Rust boundary:** every Tauri command takes and returns plain data. Commands
  live in `src-tauri/src/*.rs` and are registered in `lib.rs`; the only place that calls
  `invoke` is the hooks in `src/hooks/`.
- **Streaming:** Rust → frontend uses `tauri::ipc::Channel<T>` with a discriminated union
  tagged by `kind`. Keep those types in step with `src/types.ts`.
- **State:** Rust owns sessions in `Mutex<HashMap<String, Session>>`. The frontend never
  holds a PTY or child process, only a session id.
- **Commit to the current branch**, even `main`.

## Gotchas

- **`src-tauri` must not be watched by Vite.** It is excluded in `vite.config.ts`; removing
  that causes rebuild loops.
- **React StrictMode is deliberately absent** from `src/main.tsx`. Its double-invoked
  effects would spawn a second shell and a second Claude process on every mount.
- **`link.exe` is required on Windows.** Without the MSVC C++ build tools, `cargo` fails
  with `linker link.exe not found`. See the README.
- **The GNU toolchain is not an escape hatch — do not retry it.** `x86_64-pc-windows-gnu`
  looks promising because `rustup` bundles MinGW runtime libraries, but it is not
  self-contained. The `windows-sys` and `parking_lot_core` build scripts generate import
  libraries, which needs `dlltool`. `rust-mingw` *does* install `dlltool.exe` — but into
  `lib/rustlib/x86_64-pc-windows-gnu/bin/self-contained/`, which is not on `PATH`, so the
  first failure is `dlltool.exe: program not found`. Adding that directory to `PATH` only
  moves the problem: `dlltool` then fails with a `CreateProcess` error because it needs an
  assembler (`as.exe`) that is not shipped at all. A real MinGW-w64 binutils install is
  required either way, and Tauri is tested against MSVC — so install the Build Tools.

  Verified by attempting it: MSVC fails at the first link; GNU compiles ~30 crates and
  then fails in `windows-sys`.
- **`LIB` is set in `.cargo/config.toml` for a reason — do not delete it casually.** This
  machine's Windows SDK reports `ProductVersion = 10.0.26100` while the directory on disk
  is `10.0.26100.0`, so rustc computes a library path that does not exist and the link
  fails with `LNK1181: cannot open input file 'dbghelp.lib'`. The file is present and
  intact; the search path is wrong. The config points `LIB` at the real directories. It
  hardcodes an SDK version — if `cargo` starts failing after an SDK upgrade, update or
  remove that file rather than assuming the code broke.
- **A restarted session does not remember an unanswered prompt.** Verified: kill the CLI
  while it is waiting on `can_use_tool`, resume it with `--resume`, and both
  `pending_permission_requests` and `pending_user_dialog_requests` come back empty — the
  field exists for a host reattaching to a *live* process, not for a fresh one. That is why
  `standDown` parks a waiting session instead of closing it, and why `/resume` reattaches
  when it finds one; re-sending `initialize` to a live process does hand the prompt back,
  `request_id` and all. Resuming from a transcript genuinely has nothing to restore, and
  the UI should not pretend otherwise.
- **Hook events carry no tool-use id.** `hook_name` is `PreToolUse:Bash` — event plus
  matcher, nothing more. `attachHook` therefore correlates a hook to the newest unfinished
  call with a matching name. That is a heuristic; with parallel tool calls it can attribute
  a hook to the wrong card, which is why the chip shows the hook's own name rather than
  claiming certainty.
- **Nothing interrupts a session for being silent, and that is deliberate.** There was a
  guard here — twenty seconds with no output ended the turn, with ten minutes while a tool
  was out and two for a slash command — and it was removed at the reader's request. It
  earned its keep only against a wedged process, and against that it was a guess: a build, a
  test run, `/doctor` doing its work before it says anything, and a model that is simply
  thinking are all silent for reasons that are not faults, and a timer cannot tell any of
  them from a session that has died. Before the tool allowance was added it killed every
  command of its own that ran longer than twenty seconds, which is the shape of the problem
  rather than a bug that got fixed. The Stop button answers a session the reader has lost
  patience with, and the reader is the better judge of one that is dead. Do not put a clock
  back in its place.
- **`system/init` repeats, and that is the only signal for a directory change.** The CLI
  re-sends it with a new `cwd` whenever the session moves — verified by having Claude run
  `cd /d/apps && pwd` and watching init arrive again reporting `D:\apps`. Nothing else
  carries the working directory, so the header's path and the directory `!` commands run
  in both read it from there. Do not fall back to the launch directory once a session has
  reported one.
- **The window draws no decorations, and the bar it draws instead is load-bearing.** Tauri's
  own caption cannot be coloured — `DWMWA_CAPTION_COLOR` is Windows 11 only and needs `unsafe`,
  which this crate forbids — so `decorations: false` and a bar in the application is what makes
  a per-instance colour possible at all. Three things about it are deliberate. The bar carries
  `data-tauri-drag-region="deep"`, which since Tauri 2.12 means a press anywhere in the subtree
  drags the window *except* on a button, link or input — so one bar can hold the settings cog,
  the session's facts and the window controls without any of them being swallowed by the drag.
  Double-clicking it maximises, because that is Tauri's own handler for the same attribute.
  And the colour is claimed from the backend rather than drawn at random here, because
  uniqueness across instances is a question only one process can answer for the others: the
  claim is a loopback port per colour, held open for the life of the process, which costs
  nothing to dissolve when it dies and needs no cleanup. There are eight blocks of sixteen
  ports, tried in order, because Windows can reserve a whole block for Hyper-V or WSL: an
  error other than `AddrInUse` moves to the next block, while `AddrInUse` means the colour is
  taken. An index seen in use anywhere is never claimed from a later block, so a colour cannot
  be handed out twice. A single block was not enough — on a machine that reserved it, every
  claim failed and the bar fell back to palette index 0. **Giving up the Snap Layouts hover
  flyout is part of the trade** — keeping it means answering `WM_NCHITTEST` with `HTMAXBUTTON`,
  which is native code or a plugin built against Tauri 2.0-rc; dragging to a screen edge,
  `Win`+arrow and `Win`+`Z` are unaffected.
- **The titlebar gives up its title before it gives up the window controls.** `.app` has an
  explicit `minmax(0, 1fr)` column and `.titlebar` `min-width: 0`, because a grid item's
  min-content width otherwise lets a long session title widen the whole app and push the
  controls off the right edge. The bar is a `container-type: inline-size` container: below
  900px the session title is hidden, below 700px the "CLAUDE" label follows, and the remaining
  facts ellipsize. The title is the first to go because the window's own title still carries
  it, and the controls are `flex: 0 0 auto` so they never leave the bar.
- **`tool_progress` is a heartbeat, not tool output.** The frame is
  `{tool_use_id, tool_name, elapsed_time_seconds, …}` and nothing else; `applyToolProgress`
  writes the seconds onto the card so a long call reads as alive. There is no stdout on it.
  The CLI's internal `bash_progress`/`powershell_progress` are only bridged into
  `tool_progress` for remote/container sessions, and even then carry elapsed time rather than
  output. The stream-json protocol has no host→tool stdin at all, so a tool or subagent
  cannot be fed input from here — do not add a UI that pretends otherwise.
- **A background agent is ended by the CLI's own task events, and by nothing else.** Read off the
  stream itself, with a probe that reproduced one (see below): the CLI has a whole task lifecycle,
  and every one of these is a `system` subtype the app used to drop —
  `task_started` (`{task_id, tool_use_id, description, is_backgrounded, …}`),
  `task_progress` (`{…, usage: {total_tokens, tool_uses, duration_ms}, last_tool_name}`),
  `task_updated` (`{patch: {status: "completed"}}`), `task_notification`
  (`{status, summary, usage}`, and the one that ends it), and `background_tasks_changed`
  (`{tasks: [{task_id, task_type, description}]}` — the list of what is running, read by nothing
  yet). All but the last name the `tool_use_id` of the call the agent was started by, which is
  what a card is keyed by. Three things follow, and the first is the one that bit twice. **An
  agent's call is answered the moment it is started** — "Async agent launched successfully", with
  the structured `tool_use_result` `{isAsync: true, status: "async_launched"}` — so reading that
  result as the outcome dropped the chip while the agent was still working. **The end arrives
  only as `task_updated`/`task_notification`**: an earlier version of this looked for a
  `<task-notification>` payload in whatever frame carried it, which was an inference from the
  CLI's own transcript records rather than from the stream, and it never fired — the payload is
  not on the stream in that form at all, and the parent's own reply can contain the tag, which
  made it a false-positive risk as well. Do not go back to searching frames for that tag.
  **A background agent's report is not on this stream**: the CLI hands it to the model, so the
  card's `result` is the `summary` the notification carries, and what the agent actually said
  arrives as its own tagged frames.
- **The subagent's own frames do arrive, tagged with the call's tool-use id.** Confirmed by the
  same probe: `assistant` and `user` frames carrying `parent_tool_use_id: call_…` — the same id
  the task events name and the same id the card is keyed by. `agentCardFor` matches either that
  or the agent's own id, and takes the one running agent as the owner of a frame tagged with an
  id no card answers to, but with the task events in place the tag is no longer load-bearing.
- **A resumed subagent card is rebuilt from a second transcript file.** The parent JSONL has the
  `Agent`/`Task` tool_use and its result, but the agent's conversation is **not** in it: the CLI
  writes that to `<project>/<session-id>/subagents/agent-<agentId>.jsonl`, and the parent
  result's `toolUseResult.agentId` is the only link. `read_session_replay` reads that file and
  emits its `assistant`/`user` records tagged with the spawning call's `tool_use_id`, so the
  same `withSubagentOutput` reducer files them into the card rather than the main conversation.
  A foreground result carries the report in `toolUseResult.handbackReport.text`; a background
  launch only says `async_launched`, so a terminal `SubagentHandback` result in the agent file
  produces a synthetic completion frame. The parent's tool_use/result records are replayed too,
  which is what restores every other tool card — the old text-only history dropped all of them.
  The transcript's `toolUseResult` is camelCase; the frame the reducer reads is
  `tool_use_result`.
- **A probe is how to ask this CLI a question, and it must not answer approval prompts.**
  `claude.exe` driven with the app's own `--input-format stream-json` arguments and one narrow
  `--allowedTools Agent` reproduces a background agent end to end in under a minute and prints
  every frame it sends — that is where all of the above came from. It deliberately does **not**
  pass `--permission-prompt-tool stdio` and never answers a `can_use_tool` request: with no
  permission tool the CLI denies everything the agent's prompt does not need, which is the point
  — the subagent is asked to use no tools, so nothing has to be permitted beyond starting it.
  An earlier version of the probe auto-allowed every tool call to keep a longer session alive,
  which is a different thing entirely and was refused, rightly.
- **A queued message is taken up at a tool boundary, and never while a tool is still running.**
  Measured across 110 deliveries in the CLI's own records — 78 of them in `sdk-cli` sessions,
  which is this application's mode — every one arrived immediately after a tool result, with
  nothing left open, and the CLI waits rather than interrupting: one was held for eight minutes
  behind an `AskUserQuestion`. So a chip that disappears as a message is picked up is the tool
  genuinely finishing, not the queue clearing it, and nothing in `send` touches an entry's
  status. The perceptible gap is that the tracker shows work by tool, so a turn that is running
  without a tool in flight shows nothing there at all.
- **An interrupt ends the turn, so it settles the queue.** `interrupt` used to clear `busy` on
  its own, and the CLI takes up what was waiting the moment it stops — which left a row reading
  "Queued" for a message the agent was already answering, missing from the transcript the whole
  time. It goes through `withTurnOver` now, which is what every other turn-ender does.
- **The cost figure is the CLI's, except where the CLI says it cannot price the model.** This is
  a deliberate exception to decision 5 above, agreed on evidence rather than convenience: the
  CLI reports a figure for a model it has no price for and flags it (`hasUnknownModelCost` in
  its own records), and that figure is a fallback — measured at ≈$5.60/Mtok in, ≈$25/Mtok out,
  ≈$0.50/Mtok cache read against ~100 of them, which is no real tier. So `sessionCost` uses the
  CLI's number for Anthropic's models and works one out here from the tokens each message
  reported, at rates the reader enters, for anything else — and says the cost is unknown when
  there are no rates, rather than showing a number nobody is charged. The tokens are on each
  completed assistant message's own `usage`; a streamed delta carries none and a `result`'s
  usage is the last call's alone, so counting either would count twice.
- **A plan is read beside the transcript while it waits, and the panel is a view of the
  prompt.** It appears when a plan prompt arrives and goes when the prompt is answered —
  approving and rejecting are the same event as far as it is concerned, which is why nothing
  closes it explicitly. Its width is a *share* of the chat area, taken from the area's own
  measurement rather than from the window, because the window also holds the bar and the
  composer and neither is the room a plan is read in; a drag sets pixels from the pointer to
  the rail it stands against, and the arrow keys move the same edge for a reader without a
  mouse. It is the one place a percentage width can be trusted as a *fallback*, drawn before
  the measurement lands, so the panel never appears at some third size first. **The approval
  card does not repeat the plan**: it carries the header and the two choices, because the
  plan is already being read beside the transcript and a second copy in the composer's place
  is the same words at a worse size.
- **A queued message is shown as it was written, and the box is what bounds it.** Two lines,
  clamped in the stylesheet rather than cut in the component: the words are the reader's own,
  and summarising them to a character count both lost the second line and made the length of
  the row depend on how the text was punctuated. The one-line summary is still what the row is
  *named* by, for the button that takes it back, because a name is read out rather than laid
  out.
- **Changing the logo needs a `build.rs` nudge, and watching the directory is not enough.**
  Measured: after regenerating every file in `src-tauri/icons/`, `cargo build` finished in
  0.36s without compiling anything and the executable kept its old icon — `tauri-build`
  emits no `cargo:rerun-if-changed` for them. Watching `icons/` as a directory does not
  fix it either, because cargo compares a directory's own mtime and that does not change
  when a file inside it is *rewritten* — which is exactly what `tauri icon` does. `build.rs`
  therefore walks the tree and emits `rerun-if-changed` for every file. Without that, a new
  logo is invisible to the build system and restarting the app changes nothing at all. The
  icon is embedded at compile time, so a running process also keeps the old one until it
  is restarted.
- **bash is usually not on `PATH`, even where Git is installed, and the `bash.exe` that is
  there may not be bash.** `shell::shell_program` searches `PATH` first and then the
  installer locations — `%LOCALAPPDATA%\Programs\Git`, Scoop, and all three Program Files
  roots — because a per-user Git install is the usual work-machine case and is never on
  `PATH`. Two deliberate exclusions. Windows ships a `bash.exe` in `System32` when WSL is
  enabled; it runs `-c` inside the default Linux distribution, translates the Windows
  working directory, and can wait indefinitely when the machine is not allowed to start
  that virtual machine. It is not a shell for a Windows command and is passed over even
  when it is first on `PATH`. And `BASH_ENV` is removed for the child: bash runs that file
  before every non-interactive command, it is set by login scripts rather than by the
  reader, and a startup file that waits is a `!` command that prints nothing and never
  ends. This machine is not the one that hangs, so the work machine's cause is not proven —
  the log names the program that was chosen, which is the first thing to read there.
  A command's `!` shell is still not Claude's shell: it is a fresh `bash -c`, not the CLI's
  own long-lived one.
- **A Start-menu launch inherits Explorer's environment, and a profile never ran.** That is
  the whole reason node can be missing in the installed app while a terminal finds it: the
  shell profile is what puts a version manager's node on `PATH`. `node.rs` fills the gap
  only when `node` is not already on `PATH` — from a terminal launch nothing changes — and
  it asks the managers rather than running a profile: `fnm env --json` for fnm (its
  multishell is prepended to `PATH`), the symlink `nvm use` repoints for nvm-windows, and
  `alias/default` plus `versions/node` for the original nvm. The variables are applied with
  `Command::envs` at the spawn sites, `claude.rs`, `opencode.rs` and `shell.rs`, so Claude's
  own tools, OpenCode's tools and `!` commands all see them. **It is the reader's setting,
  not a default behaviour**:
  `nodeVersionManager` is passed per spawn from the frontend (through a ref, so changing it
  does not rebuild the spawn callback and restart the session), and `NodeEnvironment::vars`
  returns nothing when it is off. The lookup itself runs at most once, the first time a
  session asks for it, and the answer is cached — a launch that has node on `PATH` never
  runs a manager at all. **nvm for Windows needs no help in a normal install**:
  it keeps one symlink, its target is what `nvm use` changes, and the system `PATH` points
  at it — a Start-menu launch already sees the current version. The fallback is only for an
  install whose symlink the process did not inherit. The original nvm is the opposite: it
  rewrites the shell's `PATH` in `nvm.sh` and uses no symlink, so another process has to
  read `alias/default` and build the path itself, which is what `nvm_posix_environment`
  does. None of the three follows a per-project `.nvmrc` or `.node-version` — that needs
  `nvm use`/`fnm use` for the directory, and the Bash tool's own shell never loads the
  profile that would do it.
- **The environment also decides which `opencode` is started.** `opencode_binary` searches
  the `PATH` the session is about to be given rather than only the one this process
  inherited. The two can name different installs: a terminal launch finds the fnm
  multishell's OpenCode, while Explorer's `PATH` — all a Start menu launch has — can only
  see an older global install. An old enough OpenCode rejects the current `opencode.json`
  on `mcp.servers` and exits 1 before ACP begins, which looks like a broken session rather
  than a second binary. Searching the session's own `PATH` keeps both launches on the same
  binary and version. The exit code is logged at error level, and what the process wrote to
  stderr is shown in the transcript, because the code on its own says nothing.
- **Each integrity level gets its own WebView2 profile.** The window is built in `setup` rather
  than from the config (`create: false`), because its profile depends on the level this process
  runs at. WebView2 keys a browser process by its profile directory, and a normal window
  attached to an elevated instance's browser receives **no input at all** — it draws and
  updates, but clicks and keys never reach the page, so the composer cannot be focused or
  typed into. `webview_profile.rs` names the directory `EBWebView-elevated` or
  `EBWebView-standard`, so the two levels cannot end up sharing one browser. The level is read
  from `whoami /groups` rather than the token: the crate forbids `unsafe`, and the
  integrity-level SIDs are the stable part of that output.
- **Local command output is delivered with the next message, not sent immediately.** A
  user message is what starts a turn, so sending `!ls` output on its own would make Claude
  reply to a command the user ran for their own benefit. `shellContextRef` holds it until
  the next `send`.
- **If a CSS change appears not to apply, press F5 in the app before debugging.**
  Observed directly: after a couple of hours of edits, Vite had applied every JavaScript
  hot update but never swapped the stylesheet, so a new `.format-button.on` rule was
  present in the file the dev server served and absent from the running page. The button
  did nothing while the component's own rendered class name was correct. Hours can go
  into chasing that in the wrong place.
- **The formatting toolbar's active states are `on` and `mixed`.** There is no `active`
  class on a format button; `stateClass` emits `on`, `mixed` or nothing.
- **Tab belongs to a list, and to the browser everywhere else.** The composer binds it only
  where the caret's line is a list item, by asking `parseListLine` of that line — so a list is
  indented and outdented as structure, and anywhere else the key is left unclaimed and moves
  the focus: forward out of the composer, or back to the toolbar above it on Shift+Tab. Leaving
  it unclaimed is the whole mechanism; intercepting it to focus the Send button by hand would
  work on one line and quietly stop the browser's own order from applying. `Mod+]` and `Mod+[`
  stay bound for everything, which is how a plain line is indented. **`Ctrl+M` is the permission
  mode now** (`Shift+Tab` was, before Tab became a way out). It belongs to the window rather
  than to the composer — a mode is a property of the session, and Claude changes it itself — so
  `App` claims it and F1 in one document-level capture listener. That placement is also what
  keeps it working *in* the composer: CodeMirror's own `defaultKeymap` binds `Ctrl-m` to
  `toggleTabFocusMode`, and a capture-phase listener on an ancestor runs before the editor's
  binding can, so claiming it lower down would have let the editor turn its own tab handling
  inside out instead. `Ctrl+P` stays with the composer, since the preview is the composer's, and
  is answered in the preview as well as in the editor — a key that opens something has to be the
  key that closes it.
- **A selection is the same question asked over a range, and the answer is a rewrite.**
  `planSelectionToggle` decides between three outcomes by asking how much of the selection
  already carries the style, and the first of them is the one worth stating precisely: taking
  the style *off* is what every character of the selection carrying it means — **not** the
  selection being the whole of the style. A selection of the first word of a bold sentence
  carries the bold throughout and comes off; one that runs off the end of the bold does not,
  and the bold is stretched over the rest of it instead. Getting that condition wrong makes
  every case but the exact match fall through to "do nothing", which is a silent failure.
  What is left outside the selection keeps the style, which is what makes the edits what they
  are: a selection at one end moves the markers at that end, and a hole scooped out of the
  middle puts a pair at each of its edges, leaving the style on both sides.
  `***H[ell]o** world*` becomes `***H**ell**o** world*` — two bold runs with a gap — and that
  is the one to keep in mind, because it is the case a "remove the markers" implementation gets
  wrong. The tests for these read the result back through the Markdown parser rather than
  comparing strings: what matters is what the result *means*, and only the parser knows.
- **Toggling a style on reaches the runs on either side of the selection, and joins them.**
  The selection does not have to overlap a run to belong with it: a run with nothing but
  whitespace and markers between it and the selection is a neighbour, and a neighbour is
  stretched over the selection. Where there is a neighbour on *both* sides the two become one —
  the markers between them go and the style covers the lot — which is what turns
  `***This** is the best**` back into `***This is the best***` instead of growing a third run
  between the first two. The test for a neighbour is `isPadding`, and it is what stops this
  running away: `**a** some longer text **b**` has real words between its runs, so a selection
  in the middle is wrapped where it stands and the runs are left alone. Note that a run one
  space away *is* joined, which is intended — the alternative is two pairs of markers written
  side by side with a space between them.
- **`involved` is deduplicated by where a run starts, never by the node.** The tree hands back
  a fresh `SyntaxNode` every time the same one is asked for, so a run reached both by the walk
  and by overlapping is counted twice — and then looks like its own neighbour and is joined with
  itself, which deletes both of its marker pairs and leaves the text bare. That is exactly what
  happened first time: `***Hello** world*` came out as `*Hello wor**ld*`.
- **The spaces beside a selection decide where the markers land, and `slideOutward` is why.**
  Markdown will not open emphasis against a space nor close it against one, so a boundary has to
  slide out until the marker stands against a real character — an opening marker needs one after
  it, a closing one before it, and which is tested follows the marker while the direction always
  moves away from the selection. That is the whole difference between `***This** is the **best***`
  and `***This **is the** best***`, of which the second does not parse at all: its markers are
  against spaces and close nothing. The consequence worth knowing is that the result is the same
  whether the selection happened to include the surrounding spaces or not, since the hole only
  ever grows — so `***This [is the] best***` and `***This[ is the ]best***` give the same thing.
  `wrapOffsets` is the same rule pointing the other way: wrapping trims whitespace *out* of the
  markers, and cutting a hole takes it *in*.
- **An inline style is a mode, and the Markdown is the state.** Pressing a style button writes
  nothing at all: it arms the style, and the first non-space character typed is wrapped in
  *both* markers at once, with the caret left between the character and the closing ones. There
  is no longer a set of styles "awaiting closing" — `InlineState` is only ever `armed`, and
  whether the caret is inside a block is read from the parse rather than remembered, so moving
  the caret in or out of a block needs nothing kept in step. That is also why `closeOpenFormats`
  is gone: nothing is ever left half-written. Whitespace does not consume the arming, because
  Markdown cannot open emphasis against a space.
- **Pressing a style while inside that style says where the style should end, and the markers come
  to the caret.** The caret is the fixed point, not the markers: with `***Hello** world*` and the
  caret after the `He`, turning bold off leaves `***He**llo world*`, so the `llo world` stops being
  bold rather than the reader being pulled out to where the bold used to end. The caret then sits
  just outside the markers it moved, so typing carries on in whatever still wraps that point —
  there, the italic. Where the style already ends at the caret there is nothing to move, so the
  caret simply steps outside it. Un-formatting is still done by selecting the text and pressing the
  button; this is the other thing the button does, and it is an edit rather than a move.
- **Two of those moves are refused, and the reason is the same for both: they would change what
  the Markdown *means*, not what it covers.** A style cannot be made to end inside another style
  that closes before it — the italic of `***Hello** world*` cannot end before its bold, because the
  bold is inside it — and the markers cannot be put where they would not close, which is against
  another marker or against nothing at all. `hasStyleMarkers` is the first test and
  `MARKER_CHARACTERS` the second. Two things about `hasStyleMarkers` are load-bearing: it looks for
  nodes whose name ends in `Mark`, which is every marker there is, and it asks whether a node lies
  *strictly* between the positions — a marker that merely starts at the far end is the closing
  marker being moved, and counting it refuses every move there is.
- **A quote is a block decision, and a paste is not a typed character.** Quoting a selection
  applies to every line it touches, the same way a list does: `planQuoteToggleAll` removes the
  quote when every line carries one and otherwise adds it only to the lines that do not, so a
  mixed block is not double-quoted. Quoting just the caret's line is the one-line case of the
  same rule. A paste never reaches `EditorView.inputHandler`, so an armed style would otherwise
  be skipped entirely; `handleFormattedPaste` claims the `paste` event, wraps each non-empty
  line with `planPastedText`, keeps edge whitespace outside the markers and clears the arming.
  A multi-line paste becomes one styled run per line because Markdown cannot close emphasis
  across a blank line.
- **The quote button continues the quote on Enter, and a list inside it keeps being a list.**
  `planQuoteEnter` peels the quote off, plans the rest of the line as whatever it is, and puts the
  quote back — so `> - item` continues as `> - `. One divergence worth knowing: **a list carries
  on whatever the send setting says, but a quote only carries on when Enter is not the key that
  sends.** With Enter set to send, Enter sends and Shift+Enter is what carries the quote to the
  next line. That is deliberate, and it is why quotes and lists behave differently on the same
  keypress.
- **The quote's shortcut is `Mod->`, and it is written that way on purpose.** `>` is behind the
  shift key on most layouts, but CodeMirror reads a printed character from `event.key` and
  deliberately does not add `Shift-` for one (`modifiers(name, event, !isChar)` in `@codemirror/view`
  passes `false` for a single character), so `Ctrl->` is what both a shifted and an unshifted `>`
  produce. Writing the binding as `Mod-Shift->` would match nothing on Windows, where the key the
  reader actually presses is Ctrl+Shift+Period. When adding a shortcut for any printed character,
  check which name the keymap will look up before writing the spec.
- **Tab and Shift+Tab belong to a list when the caret is in one.** `handleKeyDownCapture` returns
  early for `Tab` on a list line, which lets the key through to CodeMirror's own indent and outdent
  — otherwise the capture handler would take Shift+Tab for the permission mode (which it still does
  on every other line) and Tab for a way out to the Send button (likewise). The list kind comes from
  `status.listKind`, so the decision is made from what the line is rather than from a flag that could
  fall out of step.
- **F6 is the composer's, and it is claimed on the document in the capture phase.** The
  composer is the one thing in the window worth a key of its own, since everything else can
  be reached by tabbing. Capturing on the document means whatever happens to be holding the
  keyboard cannot swallow it. With a card open the composer's slot is `inert`, so the focus
  call is refused by the browser and F6 does nothing — which is the wanted behaviour rather
  than a case to special-case.
- **Full screen belongs to the composer, and F11 alone cannot be relied on.** WebView2 keeps
  F11 among its browser accelerator keys and does not hand it to the page, so `Ctrl+Shift+F`
  is the binding that always arrives; F11 is still claimed when it does get through, and both
  are listed. The mode is a class on `.app`: the grid drops to two rows, `.workspace` is
  hidden rather than unmounted so the transcript keeps its scroll and open cards, the
  composer's height cap is lifted, and the Send button is hidden by CSS but not disabled by
  it. Sending clears the flag in `App` before the message goes, so the answer cannot land in
  a window that is still hiding the chat.
- **The recall history is the reader's own typing, and it is written beside the
  application.** One file per session, at
  `<install folder>/sessions/<session id>/user-message-history.json`, resolved from
  `current_exe().parent()` in `src-tauri/src/history.rs` rather than from the OS config
  directory — which is only safe because the installer is **per-user**: a per-machine
  install would put it under `Program Files`, where an ordinary user cannot write, and
  every save would fail. That is not hypothetical, and it is the whole reason the frontend
  says so out loud when one does. `save_user_history` is fire and forget — the message has
  already been sent, and being unable to recall it later is not worth interrupting a turn —
  but a failure puts one truncated line under the composer rather than being swallowed,
  because a history that has quietly stopped being kept is worse than one that admits it.
  The folder name comes from the CLI, so `is_safe_session_name` checks it before it is
  joined to a path; without that a name carrying a separator would place the file outside
  its own session's folder. The file is an object rather than a bare array so a field can
  be added later without making every file already written unreadable. Note that in `pnpm
  app` the executable lives in `src-tauri/target/debug`, so development history is written
  there and `cargo clean` takes it with it.
- **A submenu and the composer are one thing, not two.** Choosing a row that opens a
  submenu leaves that row's command in the composer, trailing space and all, so the list
  in front of the reader reads as the command it belongs to — and so what is typed next is
  that command's argument, which is what the submenu is filtered by. `textAfterCommand` is
  the whole of the rule and `filterEntries` does the rest, so `/config perm` narrows to
  Permission mode exactly as `/perm` does one level up. Backing out with Escape puts the
  composer back where it was: without that, the menu being returned to would be filtered by
  the name of the submenu just left and, the name having a space after it, would not open at
  all. Tab on a row inside a submenu does nothing, because there is no command to complete
  and closing the menu for it would leave the command stranded with no list to choose from.
  Two rows are outside all of this, and both are things the source says rather than things
  that could be inferred: **Permission mode** is prose rather than a command, so there is no
  name to put in the composer and `commandNameOf` returns nothing; and the **third level of
  `/config`** — the values a key accepts — is opened by a key's label, which is also not a
  command, so that level inherits no command and is not filtered. Every other submenu in the
  menu comes off a command label and behaves the same way.

- **The arrow keys reach back into the history only from the edges of the text.**
  `recallStepFor` in `src/lib/historyRecall.ts` is the whole of the rule and is a pure
  function because the alternative is exercising CodeMirror's caret in jsdom, which cannot
  be done by dispatching a keydown — the browser moves the caret for an arrow, not
  CodeMirror. Back asks for the very start; forward asks for the very end, or the very start
  of a *command*, whose end is where its menu is open and reading Down as a move through its
  own entries. The caret moving into the middle of a message takes the arrows back for
  editing, and there is no separate "browsing" mode that survives it — that escape hatch
  (`historyIndexRef.current !== null ||`) is what made a recalled message a trap to get out
  of. A recalled message always lands with the caret at the very start.
- **Sessions change over the control channel, not by sending a command.** `set_model` and
  `set_permission_mode` exist as control requests, and they are the only way the app
  learns what happened: sending `/config model=…` as a message changes the setting with
  nothing reporting back, so the header keeps showing the old value. `set_model` replies
  with nothing at all, which is why the model in the header comes from the
  `get_context_usage` reading that follows it — that is also what resolves an alias like
  `sonnet` to the model actually in use.
- **Hover must not be able to steal the keyboard's selection.** A list can shift under a
  stationary pointer as it scrolls, and the browser reports that as movement over
  whatever is now beneath the cursor. `useHoverIntent` ignores anything under a few
  pixels, which is what keeps arrow-key navigation from being undone a frame later.
- **Compaction is reported as a start and an end, not as progress.** The CLI emits
  `system/status` with `status: "compacting"` when it begins and `system/compact_boundary`
  when it finishes, carrying `pre_tokens`, `post_tokens` and `cumulative_dropped_tokens`.
  Logging every event during a compaction shows nothing between the two, so there is no
  percentage to draw. The bar therefore slides rather than filling, and the label carries
  the token count from the last context reading — do not animate it as though it were
  completing, which is a progress bar impersonating knowledge it does not have.
- **The summary a compaction leaves behind arrives as a `user` frame, not as the boundary.**
  In the transcript it is `{type: "user", isCompactSummary: true,
  isVisibleInTranscriptOnly: true}` with the summary as a bare string in `message.content`.
  **The live stream carries neither flag** — verified with a probe that sent `/compact` over
  the app's own arguments: the frames are `system/status compacting`, `system/status
  compact_result`, `system/init`, `system/compact_boundary`, and then a `user` line that
  looks ordinary (`isReplay: true`, no `isCompactSummary`) holding the same string. That is
  why the summary was invisible live and appeared on resume: the replay read a flag the live
  frame does not have. `readLiveCompactSummary` therefore reads `summaryPending`, set by
  `applyCompactBoundary`, and takes the next bare user line that is not a
  `<local-command-…>` wrapper and not the interrupt marker; the known opening of the
  summary is a fallback for a boundary that was missed. `applyUserEvent` appends a
  `summary` entry and clears the flag. Do not go back to requiring `isCompactSummary`
  live — it is not sent. `ContextSummary` draws it as folded rendered Markdown.
  `read_session_replay` emits the transcript's flagged frame and `withReplay` applies it
  through `applyUserEvent`; an interrupt marker becomes a `notice` in the same pass. The
  replay is frames of the live shapes rather than a role-only payload — that is what lets
  tool and subagent cards come back too. Do not collapse the frames back into `{role, text}`.
- **`ExitPlanMode` carries the plan when the CLI fills it in, and the reply is the fallback.**
  Verified against a real session: the call's input was `{"plan": "# Spirit Study — …"}`, the
  whole plan as Markdown, arriving just after the model had also written it to
  `~/.claude/plans/<slug>.md` with `Write`. The app used to read only the assistant reply that
  preceded the call, which on that shape is a preamble — "Research and design are done…
  Writing the plan now." — and not the plan at all. `readPrompt` therefore takes
  `input.plan` first and falls back to the reply, because an older shape carries no plan
  (`allowedPrompts` is deprecated and ignored) and the tool's own output exists only after it
  has been approved. Keep both: the input is the source, the reply is what an empty one has.
- **`prompt_suggestion` is a real message type that is almost never sent.** The flag is
  `--prompt-suggestions`, which requires `--print` and `--output-format=stream-json`, and
  the shape is `{type, suggestion, uuid, session_id}` — read out of the binary, since the
  SDK docs name `SDKPromptSuggestionMessage` without defining it. Whether one arrives is
  gated server-side by GrowthBook, and this account reads
  `tengu_agile_glade.prompt_suggestion_generate = 0.01`. There is also a back-off that
  suppresses suggestions after several go unused. A session that never shows one is
  working correctly.
- **Reasoning arrives on the assistant message, and its live count is a separate event.**
  Thinking is a `thinking` content block alongside `text` in the same `message.content`
  array, so a reader that keeps only `text` blocks silently discards all of it. While the
  turn runs, `system/thinking_tokens` carries `estimated_tokens` and
  `estimated_tokens_delta` — hundreds of them per turn, and they are estimates, not the
  model's own count. How much text a block holds is the provider's business: the same
  session can return a full chain of thought on one turn and an empty block on the next.
  **A thought block is rendered Markdown**, through the same `MessageBubble` a reply uses —
  reasoning carries lists, code and emphasis, and a `<pre>` showed the markers as
  punctuation. It is sanitised first for the same reason every other message is.
- **`--forward-subagent-text` only adds frames; it does not change the ones already there.**
  A subagent's `assistant`, `user` and hook events arrive tagged with the `tool_use_id` of
  the call that spawned them, and the main conversation is untouched — verified with the
  flag on and off, with 19 extra tagged frames and no difference to the rest. That is what
  makes it safe to pass unconditionally. The `Task` tool is also named `Agent` now, and the
  CLI's own `tools` list still says `Task`, so match both.
- **The reducers build entries, not states, so they can run at any depth.** `assistantEntries`,
  `withToolResults` and `withHook` each take and return a `ChatEntry[]`, and the top-level
  handlers are thin wrappers over them. That is what lets a subagent's card hold a real
  transcript — with its own tool calls paired to their results and its own hooks attached —
  rather than a reduced imitation of one. Adding a handler that works on `ChatState`
  directly will quietly make subagents second-class; add it to the entry level instead.
- **Card expansion lives in the pane, not in the cards.** It travels by context
  (`ExpansionContext`) rather than props because a subagent card contains a transcript, so
  the nesting depth is not known when the pane renders. It is stored as a default plus the
  ids that disagree with it, so "expand all" also covers entries that have not arrived yet.
  The context value must be memoised: a new value on every render would defeat
  `TranscriptItem`'s memo and re-render every row.
- **`file_suggestions` is asked as `{subtype, query}` and answers `{suggestions: [{path}], cwd}`.**
  Capped at 15, and an empty query returns the top-level listing. The tell for filtering is
  in the paths themselves: anything inside the session comes back relative to `cwd`, while
  the CLI's own skills come back absolute. The index behind it is `git ls-files` plus
  ripgrep, honouring the ignore files — do not replace it with a directory walk, which
  would offer a different and worse list.
- **The index matches the session's own separators and its own letter case, and both are
  verified against the binary rather than assumed.** The ripgrep fallback is run as
  `--files --follow --hidden --glob !.git/ …`, so a directory reached through a symlink or
  junction inside the session is indexed like any other and its files come back under the
  link's name — which is what keeps them inside `cwd` and therefore visible here at all.
  What is typed has to arrive in the separators those paths use: on Windows `src/lib`
  answers with nothing while `src\lib` answers with the file beside it, because the query
  is matched against the path text and no separator is rewritten for us. `suggestionQuery`
  does that rewriting, from the session's directory rather than from `navigator.platform`,
  so the two cannot disagree about which way round a separator goes. Case is the fuzzy
  matcher's usual rule and is *not* a fault to fix: a lowercase character matches either
  case (`app.tsx` finds `App.tsx`), while an uppercase one only matches an uppercase one,
  which is why `TERMINICE` finds nothing and `Apps\Term` answers with paths that carry
  capital letters. Lowercasing the query would "fix" that and cost the ability to narrow
  by case, which is the terminal's behaviour too.
- **The OpenCode suggestion list is built here, and off the window's thread.** OpenCode has no
  `file_suggestions` request to forward, so `files.rs` does it: `git ls-files` first, and a
  bounded walk only where git has nothing to say. The command is `async` on purpose — a
  synchronous Tauri command responds inline on WebView2's thread, and walking a home
  directory (which is where a Start-menu launch opens) takes seconds, which Windows treats
  as a hung window and offers to close. The hook warms the index when the session starts,
  a query during a rebuild waits on the same build rather than starting another walk, and a
  stale index is served immediately while one background refresh rebuilds it. Paths and
  queries are normalized once, so typing filters the cached list instead of re-lowercasing
  every path, and `AppData` and the other caches are never entered. Claude's CLI index is
  warmed by an empty `file_suggestions` request after initialize, and both hooks cache
  fresh lists for a short time so backspacing or retyping a query does not ask again.
- **Fast mode needs an opt-in, and an organisation can override it anyway.** `/fast` exists
  as a builtin and refuses in an SDK session with `fast_mode_disabled_reason:
  "sdk_opt_in_required"` until the session passes `--settings {"fastMode":true}`; with that,
  the reason moves to `preference` if policy forbids it. Read the state from `init` and from
  every result message — it changes mid-session — and note the legal values are only `on`,
  `cooldown` and `off`. The CLI ignores anything else, so an unrecognised value means
  "nothing was said" rather than a new state to render.
- **A spawned child gets a console window unless it is told not to.** Only the release build
  is a GUI process (`windows_subsystem = "windows"`), and a GUI process has no console, so
  Windows gives every console-subsystem child a brand new one. That is a terminal window
  appearing beside the app for something the user never asked for — and worse, the window
  *is* the session, so closing it kills the child. `spawn::hide_console` passes
  `CREATE_NO_WINDOW`, which claims a console that is never shown. It is applied to both
  spawn sites, `claude.rs` and `shell.rs`, because `!` commands open a console for exactly
  the same reason. The child still gets a console and its streams are pipes either way, so
  output capture is unaffected — the shell tests cover that and fail if the flag ever
  breaks it.
- **Local command output has three consumer caps, one per consumer, and they are not
  interchangeable.** All live in `src/lib/outputLimits.ts`: `capForModel` (30,000
  characters) is applied where the output is wrapped in `<bash-stdout>` and handed to
  Claude, `capForDisplay` (1,000,000) where it is stored in the transcript entry, and
  `capForCard` (20,000) where an expanded tool card renders it. `shell.rs` streams output
  in full on purpose — capping it there would apply the model's limit to the card as well
  and lose the output everywhere. No number should be moved to a single choke point; they
  bound different things. `MAX_STREAMED_BYTES` in `shell.rs` is not a fourth consumer cap:
  it bounds what one runaway command can push through the channel, and sits above the
  display cap so it is never what truncates a card.
- **A tool card's heading is the tool's own name followed by what the call said it was for.**
  `describeToolDescription` reads the `description` a tool may have put on its input, and that is
  the title after the name; the one-line input from `describeToolUse` is the subtitle underneath.
  With no description the input is the title, and with neither only the name is shown. The name
  stays first because a reader scanning cards needs to know what kind of thing ran — `PowerShell`
  was the case that showed it, having no arm in `describeToolUse` at all, so its card said only
  "PowerShell". The unknown-tool fallback now reads the common input fields rather than returning
  nothing, which is what gives an MCP tool a title too.
- **A call's input and result are shown as the content they carry, not as JSON.** `describeToolInput`
  spells out the tools whose payload is content — a written file's text, an edit's two sides, a
  command, a search pattern, a todo list — and renders anything else one field per line, so a
  written file reads as its lines rather than one escaped string. `describeToolResult` does the
  same on the way back: a `Read` falls back to `file.content`, arrays of text blocks are joined,
  and `text`/`content`/`filenames` are read before any JSON is shown. Indented JSON remains only
  as the last resort for a shape neither function knows. The approval card's body is the same
  formatter, so a `Write` waiting for permission shows what it will write.
- **A call's input and its file result are drawn in their language.** `HighlightedCode`
  reuses the same highlight.js runs the diffs and fenced blocks are drawn with, rendering them
  as React text rather than as HTML, so nothing in a call can become markup. `languageForToolInput`
  maps a command to shell — Bash and PowerShell, the second registered by hand because
  highlight.js's common bundle leaves it out — and a file tool to its extension;
  `languageForToolResult` returns a
  language only for `Read`, because that is the one result that is file content rather than a
  report about a call. The language's file comes from `toolFilePath` of the call's raw input,
  which `toolEntry` stores on the entry as `filePath` — the card's `input` is rendered text and
  is no longer JSON to parse. A tool with no language, and a result that is not a file, stay
  plain, so a log or a confirmation is not coloured as code.
- **A collapsed card has to cap the length of a line, not only the number of them.**
  `clipLine` exists because output with no line breaks in it — a minified document, one
  long JSON result — is a single line however long it runs, so a two-line preview of it
  is not a preview at all. Counting lines alone was the bug: the card laid out the whole
  result behind a preview that looked small. The `max-height` on `.tool-preview pre` and
  `.shell-output pre` is the backstop, not the mechanism, and it is sized in em to cover
  the previewed lines *plus* the ellipsis line both cards append.
- **A link must never be left for the webview to follow.** Following one replaces the
  application with the page and there is no way back, so `MessageLink` refuses the click
  whichever button made it — the middle button opens a window of its own, which is the
  same trap by another route — and hands the address to `open_external_url` instead. That
  command runs `rundll32.exe url.dll,FileProtocolHandler` on Windows and refuses anything
  that is not `http` or `https`, so a link in model output cannot ask the system to run a
  local file or a custom protocol handler. **Not `explorer.exe`**: it is the file manager,
  it reads its argument as a path, and an address carrying a query string or a fragment is
  opened as a folder — which is exactly why a raw link in a message could open Explorer
  instead of the browser. **Not `cmd /c start`** either: `start` is a shell builtin, and an
  `&` in an address is a command separator to cmd, so an untrusted link would be parsed as
  something to run. `rundll32` takes the address as one CreateProcess argument, so nothing
  in it can be read as a command, and it is the shell's own entry point for "open this with
  whatever handles the scheme". `mailto:` links are therefore inert: that is deliberate,
  and better than the alternative.
- **A code block is copied from the rendered tree, not from the Markdown source.** The `pre`
  component wraps the block the renderer already drew, so highlighting is untouched, and what
  goes to the clipboard is `textInHast` of that drawing — the text at its leaves, which is the
  code as the message wrote it rather than the spans it was highlighted into. Two details are
  the whole of it. Only `value` is read from each node, so no class name or language can leak
  into a clipboard. And exactly one trailing newline comes off, because the renderer adds one so
  the block lays out as its own line and a paste that carries a stray newline into a shell is a
  second command waiting to be run — a block whose own last line is blank keeps it. The button
  stands *over* the block rather than inside it, because the block scrolls sideways and a control
  inside that scroll would leave with it; it rests dimmed rather than hidden, since a button
  nobody can see is a button nobody presses; and a copy that is refused shows no tick at all,
  because the tick is the only thing claiming the code reached the clipboard.
- **A bare URL costs nothing to link, so do not ask for markup.** `remark-gfm` already
  turns `https://…` and `www.…` into anchors, which is why a link in a message needs no
  `[text](url)` around it — the token count of the address is the whole cost. The composer
  recognises the same addresses from the text itself rather than from the Markdown tree, so
  one is marked the moment it is pasted; Ctrl+click opens it, which is the only way a URL
  in a text box can be followed without moving the caret.
- **Font sizes are pixels, and the transcript is sized in `em` against one of them.** A
  size is a number in the settings rather than a named scale, because the stepper moves it
  half a pixel at a time; `FontSize` in `settings.rs` still reads the names an older file
  stored, measured against the size *that field* was drawn at, which is not the same for
  the composer as for the chat. Nothing below `.transcript` may carry a `px` font size: the
  chat size reaches the tool cards, the code blocks and the reasoning only because they are
  `em` multiples of it, and one hardcoded `12px` in there is a thing the setting silently
  stops applying to. `App` writes `--composer-font-size`, `--chat-font-size`, `--font-mono`
  and `--font-ui` onto the document element.
- **There are two font settings, and they are not variants of one another.** *Code font*
  is `--font-mono`: the composer, every tool and code output, and anything else holding
  machine text. *App font* is `--font-ui`: replies, labels, and the rest of the interface.
  Markdown code is code: `.bubble code` carries `--font-mono`, so a fenced block and an
  inline span both follow the Code font while the prose around them follows the App font.
  The app list is a superset — `UI_FONT_GROUPS` in `fonts.ts` holds an *Interface* section
  and a *Code and Nerd Fonts* section, the second being the code candidates verbatim, so a
  Nerd Font can be used everywhere and the picker shows which section a family came from
  rather than one undifferentiated list of 300. The code picker deliberately does *not*
  have the interface faces: nothing about the composer wants Georgia. An empty value means
  that setting's built-in stack, and a chosen family is always *prepended* to it rather
  than replacing it, so a missing glyph still falls back. Which families are offered is
  decided by measuring them: the candidate list is drawn twice on a canvas, once as the
  generic face and once with the family named, and anything measuring the same is not
  installed. Nothing listed is therefore known-good — a browser that hands over no canvas
  context gets the whole candidate list instead, on the grounds that an over-full list is
  better than an unusable setting. Sections are measured separately so one with nothing
  installed is dropped rather than left as an empty heading.
- **The font picker is drawn by the application, and it has to be.** A native `select`
  will not reliably draw an option in the face that option names, which is the entire point
  of a font picker, and how the arrow keys behave inside its popup differs by platform —
  macOS does not commit until the popup closes. `FontFamilySelect` is therefore a
  select-only combobox: focus stays on the trigger, `aria-activedescendant` names the
  highlighted row, and the rows are `div`s that are never focused. Two consequences worth
  knowing. The arrow keys move through the list **and take what they land on**, whether or
  not the list is open, so the settings can be cycled with the keyboard alone; hovering a
  row takes it too, because everything in the list is a preview rather than a proposal —
  which is also why there is no undo, only the built-in row at the top. And the rows must
  stay non-focusable: turning them into buttons puts 300 of them in the settings panel's
  focus trap, which is why the `useKeyWithClickEvents` suppression on them is correct
  rather than lazy.
- **The working indicator turns in whole steps on purpose.** `steps(8, end)` over half a
  second is 45 degrees at a time, which reads as an instrument moving rather than as a page
  still loading, and `prefers-reduced-motion` stops it. The mark is the application logo at
  13px, and it is `aria-hidden` because it only repeats the words beside it.
- **`!` only counts as the first character.** `shellCommandIn` tests the prefix before
  trimming, so a line typed with leading whitespace is an ordinary message for Claude —
  which matches the terminal UI, where `!` is entered as the first key of an empty prompt.
  `isShell` is derived from `shellCommandIn` rather than repeating the test, so the
  styling and what actually runs cannot drift apart; they once did, and `"  !ls"` ran
  locally while looking like prose.
- **A streaming pane must not measure the layout per token.** `state.streaming` changes
  once per streamed character, and a `scrollIntoView` on that dependency forces a
  synchronous layout of the whole transcript each time. `ChatPane` coalesces it to one
  scroll per animation frame and cancels the pending frame on unmount.
- **Following the newest content is the reader's choice, and it is decided inside the
  frame.** The pane scrolls only while the transcript is at the bottom, and scrolled up it
  does nothing at all — the browser holds `scrollTop` as content grows below, so the view
  stays where it was without any work from us. Two things about that are easy to get wrong.
  The check happens in the frame *callback*, not when the frame is asked for, because
  sending a message resumes the following in the same commit and a check made earlier would
  read the state from before it. And the position is read on the `scroll` event rather than
  in the effect, so the transcript re-renders when the button comes and goes rather than
  once per frame. `FOLLOW_THRESHOLD_PX` is not zero on purpose: a reader who nudged the
  transcript up to finish a line is still reading the newest content, and snapping them
  back is the jitter this exists to prevent.
- **Green buttons are one visual language, and the fill is the whole of it.** They rest as
  an outline, fill on hover *or* focus, and draw no focus ring of their own — the fill is
  the indicator, and two indicators for one state reads as a mistake. The Send button and
  the dialog's submit share it; a new button that looks green joins by taking the
  `green-button` class rather than by copying the colours. Two things break it if touched:
  dropping `:not(.disabled)` from the fill rule makes an inactive button fill, and deleting
  the `disabled` class makes it look ready when it is not. An inactive button is grey, and
  it keeps the focus ring *because* it never fills — otherwise a keyboard-focused Send on an
  empty composer would show nothing at all.
- **The formatting toolbar is deliberately not part of that family.** It was tried and
  reverted: `.format-button` keeps its own quiet treatment, where `on` is a raised panel
  and `mixed` is dashed, because a toolbar of six permanently-filled buttons competes with
  the text it is there to format. Do not "unify" it with the green buttons again.
- **An interrupt is not an error, and the CLI cannot tell you that.** It reports a stop the
  same way it reports a fault, which is why the transcript used to show a bare "the turn
  ended with an error" for a keypress the reader had just made. The host knows what the CLI
  does not: `interrupt` sets `interrupted` on the session record, `settleInterrupt` spends
  it when the result arrives, and `applyResultEvent` records a notice instead of an error.
  Do not "simplify" this by reading a subtype off the result — there is no field
  that distinguishes the two. The transcript has no flag either: it records the stop as
  plain user text, `[Request interrupted by user]` or `[Request interrupted by user for
  tool use]`, so the resume path recognises the marker by its text and returns a `notice`
  role. That text match is the only thing that keeps the styling across a reopen.
- **A message sent mid-turn is queued, and the CLI acknowledges it by `command_lifecycle`.**
  Read off the stream itself, with a probe that queued a message into a running tool: the CLI
  sends `{type: "command_lifecycle", command_uuid, state}` three times for one message —
  `queued` as it is put aside, `started` when it is taken up, `completed` when the turn that
  answered it is over — and `command_uuid` is the uuid the host sent the message under, which
  is the same one the app mints so a message can be taken back out of the queue
  (`messageUuid.ts`). **An earlier note here said no per-message acknowledgement existed; it
  does, and this is it.** What that costs is the difference between the badge coming off as the
  agent starts reading the message and coming off when the whole turn ends: measured, `started`
  arrived 200ms after the tool result of the call that was running when the message was queued —
  the boundary the CLI absorbs a queued message at — and four seconds before the `result`, which
  in a long turn is minutes. `withCommandLifecycle` settles on `started` and `completed` and
  ignores `queued`, because the app marks that itself as it sends, so that the reader sees it at
  once; and settling on the turn's end stays as the backstop for a message whose frames were
  missed.
- **A waiting message is drawn above the composer, not in the transcript.** While the mark
  is on, `ChatPane` filters the entry out of the rows and `PendingMessages` shows it under
  the turn's status line. It is filtered at *render* rather than taken out of `entries`, and
  that is the whole reason the message lands in the right place when it is released: the
  entry keeps the index it was appended at, so it drops back into the conversation where it
  was sent from. Pulling it out of the array and re-appending it on release would put it
  after the turn that was already running — which is a message arriving after an answer it
  never saw. What the filter does cost is the `Ctrl`-arrow walk, and the earlier note here
  claiming otherwise was wrong: `userPlacements` drops any entry whose row it cannot find, so
  a waiting message is stepped over rather than jumped to — and if every message is waiting,
  there is nothing to jump to at all and the key falls through to the composer's own recall.
  Stepping over a message still in the bottom bar is right, because there is no row to land
  on; what makes it safe is that a waiting message cannot outlive its turn. `withTurnOver`
  settles the queue wherever a turn ends *without* a `result` — an exit, an idle report, a
  failure recorded from outside the stream — so "waiting" can never quietly become "gone".
  It is drawn at `--chat-font-size` rather than at the composer's size, which is the one
  place a rule inside the composer footer deliberately borrows the transcript's scale: the
  words in it are the reader's own and belong to the conversation, not to the box they were
  typed in. The setting is called the chat text size for that reason. It wears the user
  bubble's own tint and edge — `--accent-wash` and `--accent-border` — in a tighter box and
  a **dashed** line, and the dashes are the point: they are what says the words have been
  sent but the place for them has not been settled yet. Making that border solid to match
  the transcript would take the only mark of that apart.
- **A waiting message can be taken back, but only because the app named it first.** The
  `×` on the row asks the CLI to drop it with `cancel_async_message`, and a message is
  addressable there *only* by the `message_uuid` it was sent under — the CLI has no other
  handle on it, and a `user` line sent without a uuid is unreachable for the rest of the
  turn. So `send` mints one per message (`messageUuid.ts`) and puts it on both the entry and
  the line. A message with no uuid therefore offers no button rather than a button that
  cannot work, which is what a replayed transcript is: `read_session_replay` returns the
  message's text and no uuid, so a message restored from a previous session is not
  addressable and the row draws as words alone. The answer is `{cancelled: boolean}` and the two values mean
  different things. `true` means the CLI still had it, so it is removed outright —
  `withoutEntry`, not a settled mark, because a message that never ran never entered the
  conversation and leaving it in the transcript would claim a turn that never happened.
  `false` means it was already being read, so it stays and is settled with
  `withSettledMessage`: the words cannot be unsaid, and dropping them would lose text the
  model has already seen. An error reply — a CLI old enough not to know the subtype — is
  reported as a notice rather than passed over, which is what keeps the button from looking
  inert on a CLI that cannot honour it.
- **The free-text answer is a row in the option list, not a pane beside it.** A
  single-select question is laid out with one more row than the CLI sent it —
  `rowsForQuestion` appends "Type your own response", and that row is focused and chosen by
  exactly the same machinery as a suggested option. What sets it apart is only that its box
  opens on being reached instead of on `n`, and that its answer is the typed text rather
  than its own label. `answerFor` is the one place that knows this, so an empty or
  whitespace-only box is no answer and the card cannot be sent on it. `typedQuestion` must
  not also keep the box open for a row that is merely still selected. The text is kept per
  question, so leaving the row and coming back does not lose it, and picking a suggested
  option clears it as picking any other single-select option would.
- **The pane beside the list belongs to the keyboard's row, and the pointer is not the
  keyboard.** Question rows carry no `onMouseMove` at all: hovering lights a row up through
  `.dialog-option:hover` and moves nothing else, so running the mouse down the list cannot
  replace the notes for the option being considered with those of an option merely crossed
  on the way to a button. The keyboard is a deliberate move towards an option, so it does
  move the pane, which is what keeps notes reachable at all — the pointer can only light a row
  up, and the arrows are what bring the pane over to it. `chooseOption` also sets the focus to
  the row it chose, which is what makes clicking "Type your own response" open its box; before
  that, a click only opened it if the pointer had travelled far enough on the way in to trip
  `useHoverIntent`.
  Notes work on multi-select options too, which the annotations in `resolveQuestions` always
  carried — nothing there needed changing. Permission and plan cards keep the hover-to-focus
  they have always had, because they have no pane for a stray hover to disturb.
- **A question card is sent by its button, never by choosing the last answer.** Choosing an
  option only records it — for a single-select question as much as one with tick boxes — and
  the submit row at the foot of the card sends every answer together once all of them are
  there. That is what lets a choice be changed after it is made, and it makes the two kinds of
  question behave the same way. Enter in the free-text box therefore hands the keyboard to the
  send row rather than sending, and the footer hints name the arrows and Enter rather than
  promising that a choice sends.
- **The answer and notes boxes are Markdown editors, not textareas.** `MarkdownField` is a small
  CodeMirror editor sharing the composer's `urlMarks`, `codeTint` and `editorTheme`, so what is
  written in an `AskUserQuestion` box is highlighted the same way as the composer — without the
  toolbar, slash menu or send behaviour. It is seeded once and deliberately not controlled after
  that; the card remounts it under a key naming the question or option it belongs to, which is
  how a different subject gets a different text. The card's document-capture handler identifies
  the boxes by `[data-dialog-field]` rather than by comparing element references, and still owns
  Enter, Escape and the arrow keys at capture, so those behave exactly as they did on a textarea.
- **Both boxes take the keyboard as they open, and take it again as they move.** Reaching
  the free-text row or pressing `n` puts the caret in the box, so neither needs a click
  before it can be typed into; the card's own key handler, which listens on the document,
  then blurs the box and steps when an arrow arrives, which is why arrowing out works with
  the caret where it is. Two things had to be right for the caret to come back, and both
  were wrong at first. The focus effects are keyed on the box's *subject* — `notesId`, or
  the question the typed answer belongs to — and not merely on whether a box is open: two
  options whose notes are both open leave the box on screen as the keyboard moves between
  them, so nothing closes and reopens to trigger a refocus and it sat there unfocused.
  Focusing a box that already has the caret does nothing, so following the subject costs
  nothing while it is being written in. And `step` reports whether it moved, because the
  box is only blurred when there was somewhere to go — otherwise an arrow at the end of the
  list blurred the box, moved nothing, and left a box on screen that looked ready to type
  into and was not.
- **Escape closes a card without answering, and that is a refusal.** `PromptResolution`
  carries a `dismiss` kind for it, and `responseFor` turns it into a deny whose message asks
  Claude to clarify — never into an allow, because a card nobody answered is not consent. In
  a text box the first Escape belongs to the box and only blurs it; the card closes on the
  next one. The pane's own Escape is swallowed there, so do not move the card's handler
  ahead of it.
- **A pair is never opened against a character.** `planAutoPair` refuses on either side, so
  `foo` + `(` inserts the bracket alone and `partOfAName` + `` ` `` closes a span by hand
  instead of leaving a second backtick behind. The old rule only looked at the character
  *after* the caret and was word-character based; `againstCharacter` is what the whole
  function is built on now, and it is what stops the doubled characters. The emphasis
  characters go further and never bring a partner at all — an asterisk is content, whether
  it starts a bullet or sits in the middle of a word — while still wrapping a selection and
  still stepping over one that is already there. Order matters in that function: the step
  over an existing partner is checked before the refusals, or `*|*` would stop closing.
- **The composer tints code; the transcript does not.** Both draw code in the monospace
  stack, so in the composer there was nothing at all to tell a code span from the prose
  around it. `codeTint` in `createComposer.ts` marks it with `.cm-code`. An inline span's
  body is *bare text between two `CodeMark` children* — there is no `CodeText` node inside
  `InlineCode`, whatever the highlight tags in `@codemirror/lang-markdown` suggest — so
  `spanBody` reads the markers to find the body and everything else uses `CodeText`.
  Verified by dumping a real tree; do not "simplify" it back to a single node name.
- **A queued mark comes off when the turn it was waiting for ends, and a compaction is a
  turn.** `applyResultEvent` was the only place clearing it, which left a message sent
  during `/compact` labelled "Queued" long after the CLI had taken it. `applyCompactBoundary`
  now clears it too, through the same `withSettledQueue`. There is still no per-message
  acknowledgement to read; these two turn ends are the whole of the signal.
- **The turn's status is shown twice, on purpose.** `turnLabel` names what the running turn
  is doing, and it appears both at the end of the transcript and at the top of the bottom
  bar, so the answer to "is it still working?" does not require scrolling. The transcript's
  copy stands down while text is streaming, because the text is its own progress; the
  bottom bar's does not, because a bar that vanished whenever the agent was talking would
  be missing exactly when the reader looks at it. Both read the label from the same
  function, so the token count cannot drift apart between them.
- **The compaction bar belongs to the transcript.** It stands where the summary it is
  producing will be written, which is what makes a compaction read as a step of the
  conversation rather than as a state the composer is in; when the boundary arrives the bar
  is replaced by the `Compacted: …` notice in the same place. Messages sent while it runs
  are queued behind it exactly as they are behind any other turn.
- **What is running is tracked below the composer, not inside it.** `runningGroups` groups
  the top level of the transcript into agents, shells and other tools, and a tool that runs
  a shell (`Bash`, `BashOutput`, `KillShell`) is counted as a shell, because that is what
  the reader is waiting for. Only the top level: a subagent's own calls are inside it, and
  the agent is the thing that is running. A chip with one thing behind it goes straight
  there; a chip with several opens a list, because a menu offering a single choice is a
  click for nothing.
- **A jump is an event, not a state, and the transcript owns what it does.** `App` routes
  the tracker's click into a `RevealTarget` — an id plus a count, because setting the same
  id twice would change nothing — and the pane opens that entry's card, scrolls it to the
  middle and lights it for a moment. Rows carry `data-entry-id` rather than a map of element
  references, since a subagent's entries are rendered inside its card and never become rows.
  The pane does *not* clear `following` when it jumps: the scroll it causes fires the same
  `onScroll` everything else uses, which is what keeps a jump to the newest entry from
  stopping the following and a jump to an old one from pretending to be at the bottom.
- **Sending a message goes to the end at once, not on the next frame.** The follow effect
  coalesces a turn's thousands of scrolls into one, and deliberately reads `followingRef`
  inside the frame callback so that a message sent in the same commit still counts. The
  direct scroll on send is separate from that and stays: it is the one case where the reader
  has just said what they want to watch, so there is no reason to make them wait a frame to
  see it.
- **Ctrl and an arrow walks the user's own messages one message a press, and a cursor is
  what makes that possible.** The pane remembers the message the last press landed on and
  steps to the one beside it, so a message already on screen is reached by a press of its
  own. It has to be a cursor: the geometry alone — nearest message fully past the top of the
  view — steps over everything visible at once, which with four short messages in a row
  means three of them can never be landed on. The cursor is dropped as soon as the reader
  scrolls, told apart from the pane's own scrolling by `walkScrollRef`, so a press after a
  scroll starts again from what is on screen. Without an anchor the geometry decides, and a
  transcript with nothing past the top is one the reader is at the top of, so up lands on
  the *newest* message — which is what lets a walk start at all. The scroll the walk causes
  puts the message at the top of the pane, and does nothing at all when the message is
  already wholly in view, because a jump that moves a message the reader is looking at is
  worse than one that does not. A message taller than the pane goes to the top too: that is
  the best that can be done for it. A jump from the tracker still centres, which is why
  `revealNow` takes the placement as an argument. The listener is on the document in the
  capture phase and stops propagation, because the composer has its own uses for a bare
  arrow — history recall and the slash menu — that Ctrl+Arrow must not also trip.
  **The end of the walk is the way out of the transcript.** A press that finds nothing below
  the message the walk is standing on — and only from a walk, since a press with nothing being
  navigated is not the end of anything — goes to the end of the chat and hands the keyboard to
  the composer, which is the one thing that can put the caret in its own editor: `App` counts
  the requests and `Composer` answers a changed count, the same "an event, not a state" shape
  the reveal uses, because asking twice has to be two requests. The walk is dropped as it hands
  over, since the reader has left the transcript — so the next press up starts from the newest
  message, which is what the geometry says for a transcript with nothing past the top.
- **Subagent navigation is the same walk over a different set of rows.** `Alt+S` toggles it from
  `App`, which owns the bar and the no-subagents notice, and `ChatPane` owns the cursor and the
  keys — the arrows move by `viewportStep`, the function the user-message walk uses, over rows
  whose role is `subagent`. One press moves one card, the geometry decides where a walk that has
  not started lands, and any reader scroll forgets the cursor exactly as it does for the
  message walk. Escape leaves the mode and is taken at capture so the composer's own Escape
  cannot also clear a draft. With no subagents the mode is not entered at all: `App` shows the
  green bar for two seconds instead, counting each press so a second one restarts the timer.
  Entering the mode leaves full screen, since the chat the walk is about would otherwise be
  hidden.
- **Escape from the transcript interrupts the turn, and the composer keeps its own Escape.**
  `transcriptOwnsEscape` says whether a press is the transcript's: the composer slot and the
  settings panel claim Escape for clearing a draft and closing a panel, while a press from the
  transcript itself — or from the page when nothing has focus — is the reader asking for the
  running turn to stop. `App` claims it on the document in the capture phase, so a tool card's
  button holding the keyboard cannot swallow it, and guards it on `busy`, on a waiting prompt
  (that card's own Escape dismisses it) and on the subagent walk (whose Escape leaves the
  mode). A press in the composer still clears the draft first, which is why the composer's
  handling must not move to this listener.
- **The preview swaps the editor rather than replacing it.** `.composer-host` stays mounted
  and is hidden with a class, so the text, the caret, the selection and the undo history
  all survive the round trip; the preview is drawn in the same field, at least as tall as
  the editor was and no taller than the editor could have been. The height is measured as
  the editor is put away, because afterwards there is nothing left to measure. **The focus
  cannot be moved where the swap is asked for**: `hidePreview` sets the state, and at that
  instant the editor is still `display: none`, where `focus()` does nothing. Both moves are
  made in an effect keyed on `previewing` instead, which runs after the render that puts
  the right box on screen. jsdom cannot catch this — it has no CSS, so a hidden box still
  takes focus — which is exactly why it is written down.
- **Escape is handled by the preview, not by the document.** The handler is on the preview
  box (`role`-less `section` with an `aria-label`, which is also what makes a scrollable
  region announce itself) and the composer takes the keyboard to that box as it opens, so
  an Escape meant for a dialog that has taken the focus cannot reach it. Biome's
  `noStaticElementInteractions` and `useSemanticElements` are what pushed this from a
  `<footer onKeyDown>` to a labelled `<section>`; do not move it back to the document.
- **Backspace inside an empty pair takes both characters.** `backspaceRemovesPair` is
  structural — it asks whether the caret sits between an opener and its closer — because a
  partner added on the spot is only there for something to be typed between the two, and
  nothing else can be tracked once anything has been typed. The emphasis characters are
  exempt and must stay exempt: `**bold**` with the caret between the leading asterisks is
  the opening marker of a style, and deleting both there would break the Markdown.
- **A selection carved out of the middle of a line is broken out, not swallowed.** The code
  block toggle takes whole lines when it is given a caret or a whole-line selection, and
  otherwise splits the line around what was selected: the text before keeps the line above,
  the text after keeps the line below, and the selection becomes a fenced block between
  them. Wrapping the whole lines instead would drag the rest of the sentence into the block,
  which is not what selecting four words and asking for code means. The cutting is
  `planCodeBlockBreakOut`, so the three parts and the offsets the selection ends up at are
  one piece of arithmetic that can be tested without an editor.
- **Whether a patch is drawn in two columns is measured, per patch, rather than decided by a
  breakpoint.** `DiffView` measures the box it was given and the width of one character in
  the font the diff is drawn in, and puts both against the longest line of *this* patch —
  `splitDiff.ts` holds the arithmetic and the pairing of each removal with the addition that
  took its place. A breakpoint on the window cannot do this: the same card holds a patch of
  short lines that reads well in two columns and one of long lines that does not, and the
  same width has to answer differently for the two. Three things are deliberate. The setting
  only ever *permits* two columns; it never forces them, which is what its note says. A line
  past `SPLIT_LINE_LIMIT` gets one column whatever the window is doing, because two columns
  of very long lines wrap until neither reads as a line. And a character width of zero means
  one column, because a canvas that cannot measure is not a reason to guess — which is also
  why every component test in jsdom draws the single-column view.
- **A patch is drawn in the file's own language, and the characters that changed are marked
  inside the line.** The language comes from the `+++` path's extension (the `---` path for a
  deletion), so it is a fact about the file rather than a guess; an unknown extension stays
  plain. **An edit's result is hunks alone**: the card renders the CLI's `structuredPatch`,
  which has `@@` headers and no `+++` line at all, so `ToolCard` draws it in the language of
  the entry's `filePath`, which `toolEntry` fills from `toolFilePath` of the call's own input.
  Without that fallback every edit was drawn in plain green and red while the unit tests —
  which build patches with a header — still passed. Each side is highlighted **once as a
  whole** — `highlightSide` runs
  highlight.js over the joined text and `segmentsFromHtml` splits the result back into lines,
  carrying an open class across a newline. Per-line highlighting would mis-colour every block
  comment and template literal, which is why it is not done that way. The edit is found
  character by character in `changedRanges`, after the shared prefix and suffix are taken
  off, with a one-character gap merged because a character that happens to match inside a
  rewritten run is noise rather than an unchanged part. `DiffText` cuts the syntax runs at
  the mark boundaries, so a token that straddles the edge of an edit is drawn once inside the
  mark and once outside it. The marker is a span of its own now rather than the line's first
  character; the rendered text is unchanged, which is why the older assertions still hold.
- **A `fit`-named helper in a test file is read as a focused test.** Biome's
  `noFocusedTests` fires on `fit(...)`, the Jasmine spelling, so a local helper that decides
  whether something fits has to be called anything else.
- **Deleting an item from a numbered list renumbers the run from one.** A deleted item takes
  its number with it and leaves the rest carrying on from where it stopped — the first of
  three gone leaves `2.` and `3.` — so the run is rebuilt. This is a transaction filter
  rather than a key binding because a line is deleted in more than one way, and the ways
  that do not come through a command of ours are exactly the ones that would otherwise
  leave the numbers stale. Two things are refused on purpose: an edit made *inside* a line
  never renumbers its neighbours, and a transaction that replaces the document outright — a
  session restored, a message recalled — is left numbered as it was written. Every other
  transaction is handed back untouched, because rebuilding one means describing it again
  from its parts, a transaction's annotations cannot be read from outside, and a spec built
  here would lose the `userEvent` that the history groups undos by.
- **Holding the space bar is dictation, and the composer owns it.** The hold, the cleanup
  and the bars all live in `createComposer.ts`, because taking back the spaces is a
  document edit and the editor is the only thing that can make one. The first press is let
  through rather than held back, so a quick tap is a plain space with no round trip at all
  and the auto-repeat is left to pile up; a second later `holdCleanupRange` takes back
  *exactly the range that press typed*. Not "every space before the caret": a space typed
  deliberately before the hold is not redundant, and eating it would run the dictated words
  into the word before them. Once the microphone is open the repeats are swallowed instead,
  because there is nothing left to clean up after. What the words land *against* is settled
  as they arrive rather than before they are recorded: `dictationPrefix` stands them off by
  one space when the character before the caret is punctuation, because a transcript
  dictated straight after a full stop would otherwise be written hard against it, and adds
  nothing when the reader typed their own space — the space is then what sits before the
  caret, so the gap is left as it is instead of being doubled.
- **The bars are a widget and one custom property, not an animation.** `voiceCaret` is a
  `StateField` holding a `Decoration.widget` at the caret, switched on and off with
  `setVoiceCaret` from inside the composer (which knows immediately, rather than waiting
  for a round trip through React) and re-placed whenever the selection moves. Height comes
  from `--voice-level`, and the level is written **once per buffer** with a single
  `setProperty` on the composer host, which the bars inherit — so nothing has to be found,
  measured or re-rendered. **The level never enters React state**: it arrives 30–50 times a
  second, and re-rendering the editor, the toolbar and the slash menu that often to move
  three bars would be the expensive way to draw the same thing. `useVoice` hands it out
  through `subscribeToLevel` for the same reason. A break in the speech is not a second
  rule — the level goes to nothing and the bars collapse on their own.
- **The microphone is opened on its own thread and left there.** `cpal`'s stream is not
  sendable on every backend, so `mic.rs` builds, plays and drops it on the thread that made
  it, and the only things that cross threads are a stop flag, a loudness and the samples.
  The audio callback **stores** the loudness and returns; a meter thread of its own reads it
  and sends the event. Sending over the IPC channel from inside the callback would put a
  round trip in the path of every buffer, which is how audio starts to crackle. The sample
  buffer is taken with `try_lock`, never `lock`, for the same reason.
- **`BufferSize::Default` for the microphone, not `Fixed(1024)`.** A fixed size is usually
  asked for because the system default is poor for a responsive level meter — but this meter
  is polled on a timer rather than driven by each buffer's arrival, so a fixed size buys
  nothing here and costs something real: a size the device refuses turns a working microphone
  into one that will not open. The reasoning is in the function, not just here.
- **A recording of silence is a failure, not an empty transcript.** Windows hands back a
  stream of zeros and no error at all when desktop applications are not allowed the
  microphone, so `is_silent` catches it and the message names the setting to go and look
  at. Without it the feature would look like it was working and simply failing to hear.
- **A dropped sample is not a stopped microphone.** `cpal` raises an `Xrun` whenever the
  audio engine reports that it lost samples — on WASAPI, any capture packet arriving flagged
  as discontinuous — and it raises it without stopping anything, which the library's own doc
  comment calls a glitch. Treating every error from the callback as fatal threw the whole
  utterance away and told the reader the microphone had stopped, which it had not. It bit on
  one machine of two, which is what a driver-shaped discontinuity looks like from here.
  `has_stopped` in `mic.rs` is the filter, and the test beside it is why it stays.
- **The version in the settings is the build's own, and nothing retypes it.** `app_version` in
  `src-tauri/src/version.rs` returns `app.package_info().version`, which Tauri reads from
  `tauri.conf.json` at compile time — the same number the installer is cut with. The settings
  menu asks for it directly rather than keeping a constant, so a build cannot report a version
  it is not. The `Bump to …` commit still edits the four files together; that is the release
  process, not a second place this display has to be kept in step.
- **The settings file is watched, not only read at startup.** It is the one thing the window and
  a text editor both write, and the two only agree if one of them is listening: `settings.rs`
  polls the file's modification time and emits `settings-changed`, the frontend adopts what it
  finds rather than saving it back, and `sameSettings` keeps an unchanged reading from
  re-rendering the window. Do not make a reload *save* — the application's own writes come back
  through this path as the same values, and a window that saved on reload would be fighting the
  reader's editor, which is exactly the thing this is for. A poll rather than a filesystem
  watcher: the file is one small object, a `stat` is nothing next to a dependency, and 750ms is
  short enough that an edit reads as having worked.
- **The log is the application's own, and it is written beside the executable.** `logging.rs`
  installs a `log` file logger at `<install folder>/logs/terminice.log` — the same per-user
  folder `sessions/` uses — with `trace` through `error`, a 4 MB rotation to
  `terminice.1.log`, and a timestamp formatted here rather than by a date library. The
  level is `trace` in a development build and `error` in a release build, and
  `--log-level` overrides both; it is read from `std::env::args` at startup rather than
  through Tauri, so the same flag works from a terminal or a shortcut with nothing else
  having to parse the window's arguments. The window writes through `log_message`, which
  the same level filters, and the folder is opened from both an error banner and the
  settings — a log nobody can find is a log nobody sends. Do not log every streamed frame:
  `--include-partial-messages` means there are thousands in a turn. The logger has to be
  live before anything else runs, so `logging::init()` is the first line of `run`.
- **The model lives beside the settings, not beside the executable.** Session history goes
  next to the exe because the installer is per-user; a 140 MB model must not, because in
  development the exe is inside `target` and a `cargo clean` would cost a fresh download.
  It is fetched from Hugging Face by the **backend**, not the webview, so the address never
  has to be allowed through the CSP, and it is written to a `.part` file that is only
  renamed once it is whole — so an interrupted download can never be mistaken for a model.
  Progress is reported every 256 kB rather than per 64 kB buffer, which would be two
  thousand messages for one download.
- **Building this crate needs cmake and libclang, and neither is obvious.** `whisper-rs-sys`
  compiles whisper.cpp through the `cmake` crate and generates its bindings with bindgen,
  which loads libclang at build time. On this machine cmake exists inside Visual Studio's
  BuildTools and is therefore **not on `PATH`**, and there is no LLVM install at all. Two
  ways to satisfy the second: `python -m pip install --user libclang`, which is 26 MB,
  user-scoped and lands under `%APPDATA%\Python\…\clang\native`, or
  `winget install --id LLVM.LLVM -e`, which is the full toolchain and needs administrator.
  Either way `.cargo/config.toml` has to name `LIBCLANG_PATH` and `CMAKE`, because a
  `panic` from bindgen and a *"is `cmake` not installed?"* error are what a bare shell
  produces otherwise. Without `LIBCLANG_PATH` it fails before anything else compiles. The
  dependency is also why `rust-version` reads 1.88 and why `panic = "abort"` now sits in
  front of C++ FFI.
- **ggml picks its instruction set from the machine that builds it, so a released binary
  has to say otherwise.** `GGML_NATIVE` defaults to on for anything that is not a cross
  build, and for MSVC that means ggml *runs* a probe — `check_c_source_runs` in its own
  `FindSIMD.cmake` — and compiles for whatever it finds. `windows-latest` has AVX-512, so
  the 1.0.2 installers required it and died with `0xc000001d` the moment dictation reached
  whisper, which is the first thing in the application to touch ggml. Every job goes
  through the composite action, which sets `GGML_NATIVE=OFF`, because whisper-rs-sys
  forwards every `GGML_*` variable to cmake as a define and so needs no patch. Two things
  about that are easy to undo by accident: the flag only reaches a build that has no warm
  rust-cache, because whisper-rs-sys reads those variables without declaring any
  `cargo:rerun-if-env-changed` for them, which is what the cache `key` in the action is
  for; and with the probe gone ggml falls back to AVX2, which is the floor this ships
  against rather than something to raise back up.
- **Enabling a TLS feature in `ureq` is not the same as choosing it.** The voice download
  takes `ureq` with default features off and `native-tls` on, so that Windows' own schannel
  is used rather than a TLS stack bundled into the binary. That is only half the job: ureq's
  provider defaults to `Rustls` whatever is compiled in — its own documentation says the
  setting "is never picked up automatically" — so a request through a default agent panics
  on the first https URL with *"provider is Rustls but feature is not enabled: rustls"*.
  Everything that fetches goes through `voice::agent()`, which names
  `TlsProvider::NativeTls`, and a test fails if that line goes away.
- **Whisper annotates unless it is told not to, and it is told not to.** It was trained on
  subtitles, so left alone it answers with "(clears throat)", "[BLANK_AUDIO]" and "♪".
  `suppress_nst` drives those tokens' logits to negative infinity so they cannot be sampled
  at all, which is a different thing from filtering them out afterwards. It is **off by
  default** — like ureq's TLS provider, a feature that exists is not a setting that is on —
  and the suppressed list is mostly brackets and note symbols, which is why one switch
  covers both of those shapes. It does not stop the model inventing an ordinary word for a
  noise floor; `SPEECH_PEAK` in `resample.rs` is the gate for that, parked rather than wired
  in, and its doc comment says why.
- **The dictation caret has two shapes, and the recording's state picks which.** Three
  upright bars while the microphone is open, three lying-down lines while the words are
  being worked out, and nothing otherwise — one `StateField` holding the mode, deriving its
  marks on every update so following the caret is not something that has to be remembered.
  The mode comes from `useVoice` rather than from the editor's own idea of whether it is
  listening: those are two answers to one question, and a hold the backend refuses would
  leave a caret behind with the editor's version. The waiting lines are the one part of
  dictation with nothing to show for it — the microphone is shut, the text has not arrived —
  and they breathe at paces rolled when they are drawn, so no two waits look alike.
- **A composer effect that draws on the editor has to be declared after the one that builds
  it.** React runs effects in the order they are written, so the caret effect sat above the
  `createComposer` call and ran while `handleRef` was still null: a composer that mounted
  while a recording was already running drew nothing at all, and never would, because its
  dependencies had already settled. Found by a test that rendered with `listening` already
  true; a test that starts from idle and switches would have missed it.
- **Waiting for words ends on an empty transcript too.** The backend always answers —
  nothing recorded is an error, an empty recording is an empty transcript — so the wait ends
  on any answer rather than only on words. The frontend used to drop empty transcripts on
  the floor without saying anything, which would have left the composer claiming to be busy
  for the rest of the session. A 20-second guard is there for the answer that never comes.
- **A scroll the pane made itself is reported after the content beneath it has grown.** The
  follow loop measured `scrollHeight - scrollTop - clientHeight` and read any distance as the
  reader having scrolled away, but the scroll event for the pane's *own* scroll arrives a
  frame later — by which time a tool card has laid itself out or a result has landed — so the
  distance it measured was the growth. The pane then gave up following mid-turn and offered a
  "Jump to end" nobody had asked for. `settledRef` holds the position the last scroll landed
  on, and a scroll event reporting exactly that is the pane's own: while following it scrolls
  again rather than stopping, and it is only compared *while* following, so a reader who
  scrolls back down to the bottom still resumes. `scrollToEnd` is the one place that scrolls
  and records, so the marker cannot fall out of step with the position.
- **The transcript is watched for size changes, because growth after the paint is invisible
  to React.** A card written to the transcript and only then laid out — which is what the
  pane falling behind looks like — changes no entry, so nothing re-renders and no scroll is
  asked for. A `ResizeObserver` on the scroller and on each row catches it, with a
  `MutationObserver` re-watching rows as they arrive, and it scrolls to the end only while
  following. The scroller is watched as well as its contents: the composer taking a row for
  itself shrinks the viewport and moves the bottom just as surely. jsdom has no layout, so
  the tests drive a stubbed `ResizeObserver` by hand — and their `scrollIntoView` stub moves
  the position the way a browser does, or the pane's own scroll would be indistinguishable
  from a reader who never moved.
- **CodeMirror's placeholder is built once, so a hint that changes has to be swapped.**
  `placeholder()` keeps the widget it was constructed with until its extension is replaced,
  so `createComposer` holds it in a `Compartment` and `setPlaceholder` reconfigures it. The
  hint names the keys, and those keys are settings — Enter can be made to break the line, the
  space bar can be made to dictate — so it is built from the settings in `App` and handed to
  the composer, which applies it in an effect *after* the one that builds the editor.
- **The shortcut list is data, and the modal is only a view of it.** `shortcutGroups()` in
  `src/lib/shortcuts.ts` is the list; `ShortcutsDialog` renders it and knows nothing about
  any particular key. Labels are written for the platform by `modifierShortcut`, the same
  helper the formatting toolbar uses, so a `Mod-…` binding is never described as Control on a
  Mac. The README repeats the list for people who are not in the app yet, which makes that
  table the second place to change when a shortcut does.
- **A shortcut has no working directory of its own, so it starts the app in the app's own
  folder.** Verified in the generated installer: Tauri's NSIS template calls `CreateShortcut`
  with a target and nothing else, and NSIS's `CreateShortcut` has no working-directory
  parameter at all, so Windows uses the folder holding the executable. That is why
  `startup.rs` treats a working directory equal to `current_exe().parent()` as saying nothing
  and opens the home directory instead — the alternative is every Start menu launch reading
  and writing files in `%LOCALAPPDATA%\terminice`. The two paths are canonicalised before
  they are compared, because Windows does not guarantee the same case or short name for the
  same folder. `cargo run` and `tauri dev` are unaffected: neither starts the process in the
  target directory, so the working directory stays whatever the project was launched from.
