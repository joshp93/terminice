import { Channel, invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { PERMISSION_MODES } from "../lib/claudeConfig";
import {
  applyClaudeMessage,
  finishShell,
  latestAssistantText,
  withError,
  withNotice,
  withoutEntry,
  withReplay,
  withSettledMessage,
  withShellCommand,
  withShellOutput,
  withShellResult,
  withTurnOver,
  withUserMessage,
} from "../lib/claudeProtocol";
import {
  allowTool,
  type ControlEnvelope,
  controlRequest,
  controlSuccess,
  denyTool,
  type InboundRequest,
  readCancelled,
  readContextUsage,
  readControlResponse,
  readFileSuggestions,
  readInboundRequest,
  readInitialize,
  readMcpServers,
  readUsage,
} from "../lib/controlProtocol";
import { type Prompt, type PromptResolution, readPrompt } from "../lib/dialogModels";
import { asRecord, asText, type Json, parseJsonLine } from "../lib/json";
import { logMessage } from "../lib/logMessage";
import { messageUuid } from "../lib/messageUuid";
import { nextId } from "../lib/nextId";
import { capForModel } from "../lib/outputLimits";
import {
  forgetInterrupted,
  listSessions,
  readSessionReplay,
  rememberInterrupted,
  type SessionSummary,
  takeInterrupted,
} from "../lib/sessions";
import { runShellCommand, type ShellEvent, stopShellCommand } from "../lib/shell";
import {
  type CachedSuggestions,
  readSuggestionCache,
  suggestionCacheKey,
  writeSuggestionCache,
} from "../lib/suggestionCache";
import { suggestionQuery } from "../lib/suggestionQuery";
import { type ChatState, type ClaudeEvent, createChatState } from "../types";
import { type AgentSession, CLAUDE_CAPABILITIES } from "./agentSession";

/** A loaded Claude session, whether or not it is the one on screen. */
type SessionRecord = {
  backendId: string;
  state: ChatState;
  /** Prompts waiting to be answered, oldest first. */
  prompts: Prompt[];
  status: string;
  /** True when the process is still alive but not on screen. */
  parked: boolean;
  /** True while a turn is being wound up because we asked it to stop. */
  interrupted: boolean;
};

/** The Claude session API, which is the shared {@link AgentSession}. */
export type ClaudeSession = AgentSession;

/** How many finished-but-loaded sessions to keep before closing the oldest. */
const MAX_PARKED = 3;

/** How many transcript messages to replay when resuming. */
const HISTORY_LIMIT = 200;

const EMPTY_STATE = createChatState();

/**
 * Owns Claude Code sessions and the control protocol that drives them.
 *
 * A session is a long-lived process. Everything beyond plain messages — the
 * command catalogue, the context reading, permission prompts, questions —
 * travels over the control channel carried by the same stdin and stdout.
 *
 * @param cwd - Directory sessions run in; the hook stays inert until it is set.
 * @param nodeVersionManager - Whether a session may ask fnm or nvm where node
 *   is, when it was not inherited on `PATH`.
 * @returns The active session, and the operations the UI needs.
 */
export function useClaudeChat(
  cwd: string | null,
  nodeVersionManager = true,
  enabled = true,
): AgentSession {
  const storeRef = useRef(new Map<string, SessionRecord>());
  const activeRef = useRef<string | null>(null);
  const repliesRef = useRef(new Map<string, (envelope: ControlEnvelope) => void>());
  const suggestionsRef = useRef(new Map<string, CachedSuggestions>());
  const cwdRef = useRef<string | null>(null);
  const nodeVersionManagerRef = useRef(nodeVersionManager);
  const transcriptsRef = useRef<SessionSummary[]>([]);
  const handlerRef = useRef<(backendId: string, event: ClaudeEvent) => void>(() => undefined);
  /**
   * Local command output waiting to be handed to Claude.
   *
   * It travels with the next thing the user sends rather than being sent on its
   * own, because a user message starts a turn and running `!ls` should not make
   * Claude reply.
   */
  const shellContextRef = useRef<string[]>([]);
  const [, bump] = useReducer((count: number) => count + 1, 0);

  // The setting is read through a ref rather than a dependency: it changes what
  // the *next* process is started with, and rebuilding the spawn callback would
  // restart the session that is already running.
  useEffect(() => {
    nodeVersionManagerRef.current = nodeVersionManager;
  }, [nodeVersionManager]);

  /** Loads the transcript list for this directory into the resume menu. */
  const loadTranscripts = useCallback(() => {
    const dir = cwdRef.current;
    if (dir === null) return;
    void listSessions(dir, 25).then((sessions) => {
      transcriptsRef.current = sessions;
      bump();
    });
  }, []);

  /**
   * Applies a change to one session's state.
   *
   * Reducers return the state they were handed when an event says nothing about
   * the transcript, and most of a turn's events say nothing — `stream_event`
   * alone fires thousands of times per turn, and nearly all of those are
   * message boundaries rather than text. Writing and re-rendering for those
   * costs the whole pane and changes nothing on screen.
   *
   * @param backendId - The session to change.
   * @param change - Produces the session's new state.
   */
  const patchState = useCallback((backendId: string, change: (state: ChatState) => ChatState) => {
    const store = storeRef.current;
    const record = store.get(backendId);
    if (!record) return;
    const next = change(record.state);
    if (next === record.state) return;
    store.set(backendId, { ...record, state: next });
    bump();
  }, []);

  /**
   * Writes one message to a session's stdin.
   *
   * @param backendId - The session to write to.
   * @param message - The message to encode.
   */
  const writeLine = useCallback(
    (backendId: string, message: unknown) => {
      void invoke("send_claude_line", { id: backendId, line: JSON.stringify(message) }).catch(
        (error: unknown) => {
          patchState(backendId, (state) => withError(state, String(error)));
        },
      );
    },
    [patchState],
  );

  /**
   * Sends a control request, optionally handling its response.
   *
   * @param backendId - The session to ask.
   * @param body - The request body, including its subtype.
   * @param onReply - Called with the response envelope.
   */
  const request = useCallback(
    (
      backendId: string,
      body: Json & { subtype: string },
      onReply?: (envelope: ControlEnvelope) => void,
    ) => {
      const requestId = nextId("req");
      if (onReply) repliesRef.current.set(requestId, onReply);
      writeLine(backendId, controlRequest(requestId, body));
    },
    [writeLine],
  );

  /**
   * Re-reads the CLI's own context breakdown.
   *
   * This is also the authoritative source for the model in use: `set_model`
   * reports nothing back, but the next reading names the model it switched to.
   *
   * @param backendId - The session to ask.
   */
  const askContext = useCallback(
    (backendId: string) => {
      request(backendId, { subtype: "get_context_usage" }, (envelope) => {
        const usage = readContextUsage(envelope.response);
        if (!usage) return;
        patchState(backendId, (state) => ({
          ...state,
          contextUsage: usage,
          model: usage.model || state.model,
        }));
      });
    },
    [request, patchState],
  );

  /**
   * Re-reads the MCP server list.
   *
   * @param backendId - The session to ask.
   */
  const askMcp = useCallback(
    (backendId: string) => {
      request(backendId, { subtype: "mcp_status" }, (envelope) => {
        patchState(backendId, (state) => ({
          ...state,
          mcpServers: readMcpServers(envelope.response),
        }));
      });
    },
    [request, patchState],
  );

  /**
   * Queues a prompt for the user, or refuses it when it cannot be rendered.
   *
   * A request left unanswered hangs the CLI indefinitely, so anything
   * unrecognised is refused explicitly rather than ignored.
   *
   * @param backendId - The session the request came from.
   * @param inbound - The decoded request.
   */
  const enqueuePrompt = useCallback(
    (backendId: string, inbound: InboundRequest) => {
      const store = storeRef.current;
      const record = store.get(backendId);
      if (!record) return;

      const prompt = readPrompt(inbound, latestAssistantText(record.state));

      if (!prompt) {
        writeLine(
          backendId,
          controlSuccess(inbound.requestId, {
            behavior: "deny",
            message: `terminice cannot render a ${inbound.subtype} request.`,
          }),
        );
        return;
      }

      if (record.prompts.some((entry) => entry.requestId === prompt.requestId)) return;
      store.set(backendId, { ...record, prompts: [...record.prompts, prompt] });
      rememberInterrupted(record.state.sessionId ?? "", prompt.toolName);
      bump();
    },
    [writeLine],
  );

  /**
   * Runs the `initialize` handshake, which also recovers any prompt the CLI is
   * still holding.
   *
   * @param backendId - The session to handshake with.
   */
  const handshake = useCallback(
    (backendId: string) => {
      request(backendId, { subtype: "initialize" }, (envelope) => {
        if (envelope.subtype === "error") {
          patchState(backendId, (state) =>
            withNotice(state, `Claude rejected the handshake: ${envelope.error}`),
          );
          return;
        }

        const catalogue = readInitialize(envelope.response);
        if (catalogue) {
          patchState(backendId, (state) => ({
            ...state,
            catalogue,
            permissionMode: catalogue.permissionMode || state.permissionMode,
          }));
        }

        for (const entry of [
          ...envelope.pendingPermissionRequests,
          ...envelope.pendingUserDialogRequests,
        ]) {
          const record = asRecord(entry);
          if (!record) continue;
          const inbound = readInboundRequest(record);
          if (inbound) enqueuePrompt(backendId, inbound);
        }

        askContext(backendId);
        askMcp(backendId);
        request(backendId, { subtype: "get_usage" }, (reply) => {
          const usage = readUsage(reply.response);
          if (usage) {
            patchState(backendId, (state) => ({
              ...state,
              costUsd: usage.totalCostUsd,
              costUnknown: usage.costUnknown || state.costUnknown,
            }));
          }
        });
        const dir = storeRef.current.get(backendId)?.state.cwd ?? cwdRef.current;
        if (dir !== null) {
          request(
            backendId,
            { subtype: "file_suggestions", query: suggestionQuery("", dir) },
            () => {
              // The reply only warms the CLI's file index before the first @ mention.
            },
          );
        }
      });
    },
    [request, patchState, enqueuePrompt, askContext, askMcp],
  );

  /**
   * Spends the interrupt flag when the turn it was set for reports a result.
   *
   * The CLI reports an interrupt the same way it reports a fault, so knowing we
   * asked for the stop is the only thing that tells the two apart.
   *
   * @param backendId - The session the result came from.
   * @returns True when this result closes out an interrupt we asked for.
   */
  const settleInterrupt = useCallback((backendId: string): boolean => {
    const record = storeRef.current.get(backendId);
    if (record?.interrupted !== true) return false;
    storeRef.current.set(backendId, { ...record, interrupted: false });
    return true;
  }, []);

  const handleEvent = useCallback(
    (backendId: string, event: ClaudeEvent) => {
      if (event.kind === "stderr") return;

      if (event.kind === "exit") {
        const store = storeRef.current;
        const record = store.get(backendId);
        if (!record) return;
        logMessage(
          event.code === null || event.code === 0 ? "info" : "error",
          `claude session ${backendId} ended with code ${event.code}`,
        );
        store.set(backendId, {
          ...record,
          status: event.code === null ? "closed" : `closed (${event.code})`,
          state:
            event.code !== null && event.code !== 0 && record.prompts.length === 0
              ? withError(record.state, `Claude exited with code ${event.code}.`)
              : withTurnOver(record.state),
        });
        bump();
        return;
      }

      const record = storeRef.current.get(backendId);
      if (!record) return;

      const message = parseJsonLine(event.line);
      if (!message) return;

      const type = asText(message.type);
      const response = readControlResponse(message);
      if (response) {
        const reply = repliesRef.current.get(response.requestId);
        if (reply) {
          repliesRef.current.delete(response.requestId);
          reply(response);
        }
        return;
      }

      const inbound = readInboundRequest(message);
      if (inbound) {
        enqueuePrompt(backendId, inbound);
        return;
      }

      const stopping = type === "result" && settleInterrupt(backendId);

      patchState(backendId, (state) =>
        applyClaudeMessage(state, message, { interrupted: stopping }),
      );

      if (type === "result") {
        askContext(backendId);
        const sessionId = storeRef.current.get(backendId)?.state.sessionId;
        const dir = cwdRef.current;
        if (sessionId && dir) {
          void listSessions(dir, 25).then((sessions) => {
            const title = sessions.find((session) => session.id === sessionId)?.title;
            if (title) {
              patchState(backendId, (state) => ({ ...state, sessionName: title }));
            }
          });
        }
      }
    },
    [enqueuePrompt, patchState, askContext, settleInterrupt],
  );

  handlerRef.current = handleEvent;

  /**
   * Starts a session process and makes it the active one.
   *
   * @param options - A session id to resume, whether to replay its history, and
   *   whether to report a decision that was lost when the app last closed.
   */
  const spawn = useCallback(
    (
      options: {
        resume?: string;
        replay?: boolean;
        announceInterrupted?: boolean;
        title?: string;
      } = {},
    ) => {
      const dir = cwdRef.current;
      if (dir === null) return;

      // A new process means a new conversation, so output from a local command
      // run in the previous one must not be attached to its first message.
      shellContextRef.current = [];

      const events = new Channel<ClaudeEvent>();
      const buffered: ClaudeEvent[] = [];
      let backendId: string | null = null;

      events.onmessage = (event) => {
        if (backendId === null) buffered.push(event);
        else handlerRef.current(backendId, event);
      };

      void invoke<string>("start_claude", {
        onEvent: events,
        cwd: dir,
        resume: options.resume ?? null,
        permissionMode: null,
        detectNode: nodeVersionManagerRef.current,
      })
        .then((id) => {
          backendId = id;
          logMessage(
            "info",
            `claude session ${id} started in ${dir}${options.resume ? ` (resume ${options.resume})` : ""}`,
          );
          storeRef.current.set(id, {
            backendId: id,
            state: options.title
              ? { ...createChatState(), sessionName: options.title }
              : createChatState(),
            prompts: [],
            status: "running",
            parked: false,
            interrupted: false,
          });
          activeRef.current = id;
          bump();
          for (const event of buffered) handlerRef.current(id, event);
          handshake(id);

          if (options.resume && options.replay) {
            void readSessionReplay(dir, options.resume, HISTORY_LIMIT).then((frames) => {
              if (frames.length > 0) patchState(id, (state) => withReplay(state, frames));
            });
          }

          if (options.resume && options.announceInterrupted) {
            void takeInterrupted(options.resume).then((tool) => {
              if (tool === null) return;
              patchState(id, (state) =>
                withNotice(
                  state,
                  `This session was interrupted while a ${tool} approval was waiting. The CLI does not keep an unanswered request across restarts, so tell Claude to carry on and it will ask again.`,
                ),
              );
            });
          }
        })
        .catch((error: unknown) => {
          logMessage("error", `could not start claude: ${String(error)}`);
          const id = nextId("failed");
          storeRef.current.set(id, {
            backendId: id,
            state: withError(createChatState(), String(error)),
            prompts: [],
            status: "unavailable",
            parked: false,
            interrupted: false,
          });
          activeRef.current = id;
          bump();
        });
    },
    [handshake, patchState],
  );

  useEffect(() => {
    if (cwd === null || !enabled) return;
    cwdRef.current = cwd;
    loadTranscripts();
    spawn();

    return () => {
      for (const record of storeRef.current.values()) {
        void invoke("close_claude", { id: record.backendId }).catch(() => undefined);
      }
      storeRef.current.clear();
      activeRef.current = null;
      bump();
    };
  }, [cwd, enabled, spawn, loadTranscripts]);

  /**
   * Closes a session's process and forgets it.
   *
   * @param record - The session to close.
   */
  const closeRecord = useCallback((record: SessionRecord) => {
    void invoke("close_claude", { id: record.backendId }).catch(() => undefined);
    storeRef.current.delete(record.backendId);
  }, []);

  /**
   * Steps off the active session, keeping it alive when it is waiting on an
   * answer so that the prompt can be recovered by reattaching.
   *
   * Nothing is left on screen afterwards: a parked session stays in the store
   * but must not stay active, or the next message would be written to a session
   * the user can no longer see.
   */
  const standDown = useCallback(() => {
    const active = activeRef.current;
    if (active === null) return;
    activeRef.current = null;
    const record = storeRef.current.get(active);
    if (!record) return;

    if (record.prompts.length === 0) {
      closeRecord(record);
      return;
    }

    storeRef.current.set(active, { ...record, parked: true });
    const parked = [...storeRef.current.values()].filter((entry) => entry.parked);
    for (const stale of parked.slice(0, Math.max(0, parked.length - MAX_PARKED))) {
      closeRecord(stale);
    }
  }, [closeRecord]);

  const send = useCallback(
    (text: string) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      if (record?.status !== "running") return;
      if (text.trim().length === 0) return;

      // Local command output goes ahead of what the user wrote, in the wrappers
      // Claude Code itself uses, so the model reads it the way it always has.
      const pending = shellContextRef.current;
      shellContextRef.current = [];
      const payload = pending.length === 0 ? text : `${pending.join("\n")}\n\n${text}`;

      const queued = record.state.busy;
      const uuid = messageUuid();

      patchState(active, (state) => withUserMessage(state, text, queued, uuid));
      writeLine(active, {
        type: "user",
        // Sent with a uuid of our own, because that is the only name the CLI
        // will know this message by if it has to be taken back out of the queue.
        uuid,
        message: { role: "user", content: [{ type: "text", text: payload }] },
      });
    },
    [patchState, writeLine],
  );

  /**
   * Takes a message back out of the CLI's queue before it runs.
   *
   * The message is named by the uuid it was sent under. One the CLI has already
   * taken into a turn cannot be dropped — it is being read, so it joins the
   * transcript rather than disappearing — and a CLI that does not know the
   * request says so, which is reported rather than swallowed.
   *
   * @param id - The transcript entry to take back.
   */
  const unqueue = useCallback(
    (id: string) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      const entry = record?.state.entries.find((item) => item.id === id);
      if (!record || entry?.role !== "user" || entry.messageUuid === undefined) return;

      request(
        active,
        { subtype: "cancel_async_message", message_uuid: entry.messageUuid },
        (envelope) => {
          const cancelled = envelope.subtype === "error" ? null : readCancelled(envelope.response);
          if (cancelled === null) {
            patchState(active, (state) =>
              withNotice(state, "That message could not be taken out of the queue."),
            );
            return;
          }
          patchState(active, (state) =>
            cancelled ? withoutEntry(state, id) : withSettledMessage(state, id),
          );
        },
      );
    },
    [request, patchState],
  );

  /**
   * Runs a command in the shell, behind the composer's `!` prefix.
   *
   * The command runs here rather than through Claude, and its output is held
   * back until the user next says something — which is what makes it context
   * rather than a prompt.
   *
   * @param command - The command, without its leading `!`.
   */
  const runShell = useCallback(
    (command: string) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      if (!record || command.trim().length === 0) return;

      const id = nextId("shell");
      patchState(active, (state) => withShellCommand(state, id, command));

      // Run where the session is now, not where it started: if Claude has
      // changed directory, `!pwd` should agree with it.
      const liveCwd = record.state.cwd ?? cwdRef.current;
      logMessage("info", `running a local command in ${liveCwd}: ${command}`);

      // The model is handed the output once the command is over, so it is kept
      // whole here rather than being read back out of a transcript that is
      // capped for display.
      let stdout = "";
      let stderr = "";

      const channel = new Channel<ShellEvent>();
      channel.onmessage = (event) => {
        if (event.kind === "stdout") {
          stdout += event.chunk;
          patchState(active, (state) => withShellOutput(state, id, "stdout", event.chunk));
          return;
        }
        if (event.kind === "stderr") {
          stderr += event.chunk;
          patchState(active, (state) => withShellOutput(state, id, "stderr", event.chunk));
          return;
        }

        patchState(active, (state) => finishShell(state, id, event.code, event.stopped));
        logMessage(
          event.code === null || event.code === 0 ? "info" : "warn",
          `local command ${id} ended with ${event.stopped ? "a stop" : `code ${event.code}`}`,
        );
        shellContextRef.current = [
          ...shellContextRef.current,
          `<bash-input> ${command}</bash-input>`,
          `<bash-stdout>${capForModel(stdout)}</bash-stdout>` +
            `<bash-stderr>${capForModel(stderr)}</bash-stderr>` +
            `<bash-exit-code>${event.stopped ? "stopped" : (event.code ?? "unknown")}</bash-exit-code>`,
        ];
      };

      void runShellCommand(id, command, liveCwd, channel, nodeVersionManagerRef.current).catch(
        (error: unknown) => {
          logMessage("error", `local command ${id} could not run: ${String(error)}`);
          patchState(active, (state) =>
            withShellResult(state, id, { stdout: "", stderr: String(error), code: null }),
          );
        },
      );
    },
    [patchState],
  );

  /**
   * Stops a local command the reader no longer wants to wait for.
   *
   * The card settles when the backend reports the exit, which is the same path
   * a command that finishes on its own takes.
   *
   * @param id - The entry's id, which is the name the command was started under.
   */
  const stopShell = useCallback(
    (id: string) => {
      void stopShellCommand(id).catch((error: unknown) => {
        const active = activeRef.current;
        if (active !== null) {
          patchState(active, (state) =>
            withNotice(state, `Could not stop the command: ${String(error)}`),
          );
        }
      });
    },
    [patchState],
  );

  /**
   * Stops the running turn.
   *
   * A turn ending is what releases anything sent while it ran, and an interrupt
   * ends the turn as surely as a `result` does — the CLI stops and takes up what
   * was waiting. So this ends the turn the same way everything else does rather
   * than by clearing the busy flag on its own: a message left carrying the mark
   * would be one the agent is already answering while the row still says
   * "Queued", and it would be missing from the transcript that whole time.
   */
  const interrupt = useCallback(() => {
    const active = activeRef.current;
    if (active === null) return;
    const record = storeRef.current.get(active);
    if (record) storeRef.current.set(active, { ...record, interrupted: true });
    request(active, { subtype: "interrupt" });
    patchState(active, withTurnOver);
  }, [request, patchState]);

  const resolve = useCallback(
    (resolution: PromptResolution) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      const prompt = record?.prompts[0];
      if (!record || !prompt) return;

      const line = responseFor(prompt, resolution);

      storeRef.current.set(active, {
        ...record,
        prompts: record.prompts.slice(1),
      });
      if (record.prompts.length === 1) forgetInterrupted(record.state.sessionId ?? "");
      bump();
      writeLine(active, line);
    },
    [writeLine],
  );

  const setPermissionMode = useCallback(
    (mode: string) => {
      const active = activeRef.current;
      if (active === null) return;
      request(active, { subtype: "set_permission_mode", mode }, (envelope) => {
        if (envelope.subtype === "error") {
          patchState(active, (state) =>
            withNotice(state, `Could not set the mode: ${envelope.error}`),
          );
          return;
        }
        patchState(active, (state) => ({ ...state, permissionMode: mode }));
      });
    },
    [request, patchState],
  );

  /**
   * Switches the model used for the rest of the session.
   *
   * `set_model` answers with nothing, so the model shown in the header comes
   * from the context reading that follows rather than from the value asked for:
   * the CLI resolves aliases like `sonnet` to whatever that means today.
   *
   * @param value - The model to switch to, as the CLI names it.
   */
  const setModel = useCallback(
    (value: string) => {
      const active = activeRef.current;
      if (active === null) return;
      request(active, { subtype: "set_model", model: value }, (envelope) => {
        if (envelope.subtype === "error") {
          patchState(active, (state) =>
            withNotice(state, `Could not switch model: ${envelope.error}`),
          );
          return;
        }
        askContext(active);
      });
    },
    [request, patchState, askContext],
  );

  const cyclePermissionMode = useCallback(() => {
    const active = activeRef.current;
    const record = active === null ? undefined : storeRef.current.get(active);
    const current = record?.state.permissionMode ?? "default";
    const index = PERMISSION_MODES.indexOf(current as (typeof PERMISSION_MODES)[number]);
    const next = PERMISSION_MODES[(index + 1) % PERMISSION_MODES.length];
    setPermissionMode(next);
  }, [setPermissionMode]);

  const startNew = useCallback(() => {
    standDown();
    spawn();
    loadTranscripts();
  }, [standDown, spawn, loadTranscripts]);

  const resume = useCallback(
    (id: string) => {
      const title = transcriptsRef.current.find((session) => session.id === id)?.title;
      const live = [...storeRef.current.values()].find(
        (record) => record.state.sessionId === id && record.parked,
      );

      if (live) {
        if (activeRef.current !== live.backendId) standDown();
        activeRef.current = live.backendId;
        storeRef.current.set(live.backendId, { ...live, parked: false });
        if (title) {
          patchState(live.backendId, (state) => ({ ...state, sessionName: title }));
        }
        bump();
        handshake(live.backendId);
        return;
      }

      standDown();
      spawn({ resume: id, replay: true, announceInterrupted: true, title });
    },
    [handshake, patchState, spawn, standDown],
  );

  const notice = useCallback(
    (text: string) => {
      const active = activeRef.current;
      if (active === null) return;
      patchState(active, (state) => withNotice(state, text));
    },
    [patchState],
  );

  const refreshMcp = useCallback(() => {
    const active = activeRef.current;
    if (active !== null) askMcp(active);
  }, [askMcp]);

  /**
   * Asks the CLI which files match what is being typed after an `@`.
   *
   * The CLI answers from an index it maintains itself — `git ls-files` plus
   * ripgrep, honouring the ignore files — so this offers what Claude Code's own
   * terminal offers. A directory walk here would disagree with it. What is typed
   * is asked for in the separators the session's own paths use, which is the
   * only form that index matches.
   *
   * @param query - What has been typed after the `@`.
   * @returns Paths relative to the session's directory, best match first.
   */
  const suggestFiles = useCallback(
    (query: string): Promise<string[]> => {
      const active = activeRef.current;
      if (active === null) return Promise.resolve([]);
      const record = storeRef.current.get(active);
      const dir = record?.state.cwd ?? cwdRef.current;
      if (dir === null) return Promise.resolve([]);
      const key = suggestionCacheKey(dir, query);
      const cached = readSuggestionCache(suggestionsRef.current, key, Date.now());
      if (cached !== null) return Promise.resolve(cached);
      return new Promise((resolve) => {
        request(
          active,
          { subtype: "file_suggestions", query: suggestionQuery(query, dir) },
          (envelope) => {
            if (envelope.subtype === "error") {
              resolve([]);
              return;
            }
            const paths = readFileSuggestions(envelope.response);
            writeSuggestionCache(suggestionsRef.current, key, paths, Date.now());
            resolve(paths);
          },
        );
      });
    },
    [request],
  );

  const active = activeRef.current;
  const record = active === null ? undefined : storeRef.current.get(active);

  const live: SessionSummary[] = [...storeRef.current.values()]
    .filter((entry) => entry.parked && entry.state.sessionId !== null)
    .map((entry) => ({
      id: entry.state.sessionId as string,
      modified: Date.now(),
      bytes: entry.state.entries.length,
      preview: firstUserText(entry.state) || "Session in progress",
      title: entry.state.sessionName ?? undefined,
      live: true,
    }));

  const resumable = [...live, ...transcriptsRef.current];

  return {
    state: record?.state ?? EMPTY_STATE,
    status: record?.status ?? "waiting",
    prompt: record?.prompts[0] ?? null,
    resumable,
    recent: resumable.slice(0, 5),
    capabilities: CLAUDE_CAPABILITIES,
    backend: "claude",
    label: "CLAUDE CODE",
    send,
    unqueue,
    runShell,
    stopShell,
    interrupt,
    resolve,
    setPermissionMode,
    setModel,
    cyclePermissionMode,
    refreshSessions: loadTranscripts,
    refreshMcp,
    startNew,
    resume,
    notice,
    suggestFiles,
  };
}

/**
 * Builds the control response that answers one card.
 *
 * @param prompt - The card being answered.
 * @param resolution - What the user chose.
 * @returns The message to write back to the CLI.
 */
function responseFor(prompt: Prompt, resolution: PromptResolution): unknown {
  if (resolution.kind === "dismiss") {
    return denyTool(
      prompt.requestId,
      "The user closed this without answering. Ask them to clarify what they want before continuing.",
    );
  }

  if (resolution.kind === "permission") {
    return resolution.choice === "deny"
      ? denyTool(prompt.requestId, "The user denied this tool call.")
      : allowTool(prompt.requestId, prompt.rawInput, resolution.permissions);
  }

  if (resolution.kind === "plan") {
    return resolution.choice === "revise"
      ? denyTool(
          prompt.requestId,
          "The user did not approve this plan. Stay in plan mode and revise it.",
        )
      : allowTool(prompt.requestId, prompt.rawInput);
  }

  return allowTool(prompt.requestId, {
    ...prompt.rawInput,
    answers: resolution.answers,
    annotations: resolution.annotations,
  });
}

/**
 * Finds the first thing the user said in a session.
 *
 * @param state - The session's chat state.
 * @returns The first user message, truncated, or an empty string.
 */
function firstUserText(state: ChatState): string {
  const entry = state.entries.find((item) => item.role === "user");
  return entry && entry.role === "user" ? entry.text.slice(0, 120) : "";
}
