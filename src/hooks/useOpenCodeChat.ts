import { Channel, invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { type AcpClient, createAcpClient, type JsonRpcId } from "../lib/acp";
import {
  finishShell,
  withNotice,
  withoutEntry,
  withShellCommand,
  withShellOutput,
  withShellResult,
  withUserMessage,
} from "../lib/claudeProtocol";
import type { Prompt, PromptResolution } from "../lib/dialogModels";
import { exitReason } from "../lib/exitReason";
import { asArray, asNumber, asRecord, asText, type Json } from "../lib/json";
import { logMessage } from "../lib/logMessage";
import { messageUuid } from "../lib/messageUuid";
import { nextId } from "../lib/nextId";
import {
  applyAcpUpdate,
  flushAcpAgents,
  flushAcpStreaming,
  permissionPrompt,
  questionPrompt,
  readAcpSessionList,
  settleAcpAgents,
  withAcpError,
  withAcpMessageTakenUp,
  withAcpTurnOver,
  withConfigOptions,
  withoutQueuedMessages,
} from "../lib/openCodeProtocol";
import { capForModel } from "../lib/outputLimits";
import type { SessionSummary } from "../lib/sessions";
import { runShellCommand, type ShellEvent, stopShellCommand } from "../lib/shell";
import {
  type CachedSuggestions,
  readSuggestionCache,
  suggestionCacheKey,
  writeSuggestionCache,
} from "../lib/suggestionCache";
import { suggestionQuery } from "../lib/suggestionQuery";
import { type ChatState, createChatState } from "../types";
import { type AgentSession, OPENCODE_CAPABILITIES } from "./agentSession";

/** Events an OpenCode session emits from the Rust backend. */
type OpenCodeEvent =
  | { kind: "line"; line: string }
  | { kind: "stderr"; line: string }
  | { kind: "exit"; code: number | null };

/** A prompt ACP is blocked on, and the response that unblocks it. */
type PendingPrompt = {
  method: string;
  params: Json;
  resolve: (value: unknown) => void;
};

/** A message waiting for the running turn to finish. */
type QueuedMessage = {
  id: string;
  text: string;
};

/** A loaded OpenCode ACP session, whether or not it is on screen. */
type SessionRecord = {
  backendId: string;
  client: AcpClient;
  state: ChatState;
  prompts: Prompt[];
  status: string;
  parked: boolean;
  interrupted: boolean;
  queue: QueuedMessage[];
  /** True while the session is being created for the first message. */
  creating: boolean;
};

/** The most finished-but-loaded sessions to keep before closing the oldest. */
const MAX_PARKED = 3;

/** The most recent sessions shown on the empty screen. */
const RECENT_LIMIT = 5;

/** The most stderr lines kept to explain a failed exit. */
const STDERR_KEPT = 20;

/** A session that has not been started yet. */
const EMPTY_STATE = createChatState();

/** What the agent said it can do, from `initialize`. */
type AgentCapabilitiesReading = {
  loadSession: boolean;
  resume: boolean;
  list: boolean;
};

/**
 * Owns OpenCode sessions over the Agent Client Protocol.
 *
 * A session is a long-lived `opencode acp` process speaking newline-delimited
 * JSON-RPC over stdin and stdout. The protocol carries the prompt, streaming
 * updates, permissions, questions, usage and child sessions, so this hook maps
 * that onto the same session API the Claude hook returns.
 *
 * @param cwd - Directory sessions run in; the hook stays inert until it is set.
 * @param nodeVersionManager - Whether a session may ask fnm or nvm where node is.
 * @param enabled - False when the window is driving Claude instead.
 * @returns The active session, and the operations the UI needs.
 */
export function useOpenCodeChat(
  cwd: string | null,
  nodeVersionManager = true,
  enabled = true,
): AgentSession {
  const storeRef = useRef(new Map<string, SessionRecord>());
  const activeRef = useRef<string | null>(null);
  const cwdRef = useRef<string | null>(null);
  const suggestionsRef = useRef(new Map<string, CachedSuggestions>());
  const nodeVersionManagerRef = useRef(nodeVersionManager);
  const resumableRef = useRef<SessionSummary[]>([]);
  const pendingRef = useRef(new Map<string, PendingPrompt>());
  /** The latest stderr each session wrote, for the message an exit produces. */
  const stderrRef = useRef(new Map<string, string[]>());
  const capabilitiesRef = useRef<AgentCapabilitiesReading>({
    loadSession: false,
    resume: false,
    list: false,
  });
  const replayingRef = useRef(false);
  const shellContextRef = useRef<string[]>([]);
  const startPromptRef = useRef<(backendId: string, text: string) => void>(() => undefined);
  const drainQueueRef = useRef<(backendId: string) => void>(() => undefined);
  const bootstrapRef = useRef<
    (
      backendId: string,
      client: AcpClient,
      dir: string,
      options: { resume?: string; title?: string },
    ) => Promise<void>
  >(async () => undefined);
  const [, bump] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    nodeVersionManagerRef.current = nodeVersionManager;
  }, [nodeVersionManager]);

  const patchState = useCallback((backendId: string, change: (state: ChatState) => ChatState) => {
    const store = storeRef.current;
    const record = store.get(backendId);
    if (!record) return;
    const next = change(record.state);
    if (next === record.state) return;
    store.set(backendId, { ...record, state: next });
    bump();
  }, []);

  const write = useCallback(
    (backendId: string, line: string) => {
      void invoke("send_opencode_line", { id: backendId, line }).catch((error: unknown) => {
        patchState(backendId, (state) => withAcpError(state, String(error)));
      });
    },
    [patchState],
  );

  const refreshSessions = useCallback(() => {
    const active = activeRef.current;
    const record = active === null ? undefined : storeRef.current.get(active);
    const dir = record?.state.cwd ?? cwdRef.current;
    if (!record || dir === null) return;
    void record.client
      .request("session/list", { cwd: dir })
      .then((payload) => {
        resumableRef.current = readAcpSessionList(payload);
        bump();
      })
      .catch(() => undefined);
  }, []);

  const handleRequest = useCallback(
    (backendId: string, method: string, params: Json, requestId: JsonRpcId) => {
      const id = `${backendId}:${String(requestId)}`;
      const prompt =
        method === "session/request_permission"
          ? permissionPrompt(id, params)
          : method === "elicitation/create"
            ? questionPrompt(id, params)
            : null;
      if (!prompt) {
        return Promise.reject(new Error(`terminice cannot render a ${method} request`));
      }
      const record = storeRef.current.get(backendId);
      if (!record) return Promise.reject(new Error("unknown opencode session"));
      if (record.prompts.some((entry) => entry.requestId === id)) return Promise.resolve(undefined);

      return new Promise<unknown>((resolve) => {
        pendingRef.current.set(id, { method, params, resolve });
        storeRef.current.set(backendId, {
          ...record,
          prompts: [...record.prompts, prompt],
        });
        bump();
      });
    },
    [],
  );

  const drainQueue = useCallback(
    (backendId: string) => {
      const record = storeRef.current.get(backendId);
      if (!record) return;
      const next = record.queue[0];
      if (!next) return;
      storeRef.current.set(backendId, { ...record, queue: record.queue.slice(1) });
      patchState(backendId, (state) => withAcpMessageTakenUp(state, next.id));
      startPromptRef.current(backendId, next.text);
    },
    [patchState],
  );
  drainQueueRef.current = drainQueue;

  const startPrompt = useCallback(
    (backendId: string, text: string) => {
      const record = storeRef.current.get(backendId);
      const sessionId = record?.state.sessionId;
      if (!record || !sessionId) return;

      patchState(backendId, (state) => ({
        ...state,
        busy: true,
        streaming: "",
        streamingThinking: "",
      }));

      void record.client
        .request("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
        })
        .then((result) => {
          const stopReason = asText(result.stopReason);
          const current = storeRef.current.get(backendId);
          if (current) {
            storeRef.current.set(backendId, { ...current, interrupted: false });
          }
          patchState(backendId, (state) => {
            let next = settleAcpAgents(flushAcpAgents(flushAcpStreaming(state)));
            next = { ...next, busy: false };
            const usage = asRecord(result.usage);
            if (usage) {
              const input = asNumber(usage.inputTokens) ?? 0;
              const output = asNumber(usage.outputTokens) ?? 0;
              next = {
                ...next,
                tokens: {
                  input: next.tokens.input + input,
                  output: next.tokens.output + output,
                  cacheRead: next.tokens.cacheRead,
                  cacheWrite: next.tokens.cacheWrite,
                },
              };
            }
            if (stopReason === "cancelled") {
              next = withNotice(next, "The turn was cancelled.");
            } else if (stopReason === "max_tokens" || stopReason === "max_turn_requests") {
              next = withNotice(next, `The turn ended early: ${stopReason}.`);
            } else if (stopReason === "refusal") {
              next = withNotice(next, "The agent refused to continue.");
            }
            return withAcpTurnOver(next);
          });
          drainQueueRef.current(backendId);
        })
        .catch((error: unknown) => {
          const current = storeRef.current.get(backendId);
          const interrupted = current?.interrupted === true;
          if (current) {
            storeRef.current.set(backendId, { ...current, interrupted: false });
          }
          patchState(backendId, (state) => {
            const next = flushAcpAgents(flushAcpStreaming(state));
            return interrupted
              ? withAcpTurnOver(withNotice(next, "The turn was cancelled."))
              : withAcpError(next, String(error));
          });
          drainQueueRef.current(backendId);
        });
    },
    [patchState],
  );
  startPromptRef.current = startPrompt;

  const handleEvent = useCallback((backendId: string, event: OpenCodeEvent) => {
    if (event.kind === "stderr") {
      const lines = stderrRef.current.get(backendId) ?? [];
      lines.push(event.line);
      if (lines.length > STDERR_KEPT) lines.shift();
      stderrRef.current.set(backendId, lines);
      return;
    }
    const record = storeRef.current.get(backendId);
    if (!record) return;

    if (event.kind === "exit") {
      const stderr = stderrRef.current.get(backendId) ?? [];
      stderrRef.current.delete(backendId);
      record.client.rejectAll("the opencode process exited");
      for (const pending of pendingRef.current.values()) {
        pending.resolve(
          pending.method === "elicitation/create"
            ? { action: "cancel" }
            : { outcome: { outcome: "cancelled" } },
        );
      }
      pendingRef.current.clear();
      storeRef.current.set(backendId, {
        ...record,
        status: event.code === null ? "closed" : `closed (${event.code})`,
        prompts: [],
        queue: [],
        state:
          event.code !== null && event.code !== 0
            ? withAcpError(withoutQueuedMessages(record.state), exitReason(event.code, stderr))
            : withAcpTurnOver(withoutQueuedMessages(record.state)),
      });
      bump();
      return;
    }

    record.client.handleLine(event.line);
  }, []);

  const spawn = useCallback(
    (options: { resume?: string; title?: string } = {}) => {
      const dir = cwdRef.current;
      if (dir === null) return;

      shellContextRef.current = [];
      const events = new Channel<OpenCodeEvent>();
      const buffered: OpenCodeEvent[] = [];
      let backendId: string | null = null;

      events.onmessage = (event) => {
        if (backendId === null) buffered.push(event);
        else handleEvent(backendId, event);
      };

      void invoke<string>("start_opencode", {
        onEvent: events,
        cwd: dir,
        detectNode: nodeVersionManagerRef.current,
      })
        .then((id) => {
          backendId = id;
          logMessage(
            "info",
            `opencode session ${id} started in ${dir}${options.resume ? ` (resume ${options.resume})` : ""}`,
          );

          const client = createAcpClient((line) => write(id, line));
          client.onNotification((method, params) => {
            if (method !== "session/update") return;
            const update = asRecord(params.update);
            if (!update) return;
            patchState(id, (state) =>
              applyAcpUpdate(state, update, { replaying: replayingRef.current }),
            );
          });
          client.onRequest((method, params, requestId) =>
            handleRequest(id, method, params, requestId),
          );

          const state = options.resume
            ? {
                ...createChatState(),
                sessionId: options.resume,
                sessionName: options.title ?? null,
              }
            : createChatState();

          storeRef.current.set(id, {
            backendId: id,
            client,
            state,
            prompts: [],
            status: "running",
            parked: false,
            interrupted: false,
            queue: [],
            creating: false,
          });
          activeRef.current = id;
          bump();
          for (const event of buffered) handleEvent(id, event);
          void bootstrapRef.current(id, client, dir, options);
        })
        .catch((error: unknown) => {
          logMessage("error", `could not start opencode: ${String(error)}`);
          const id = nextId("failed");
          const failedClient = createAcpClient(() => undefined);
          storeRef.current.set(id, {
            backendId: id,
            client: failedClient,
            state: withAcpError(createChatState(), String(error)),
            prompts: [],
            status: "unavailable",
            parked: false,
            interrupted: false,
            queue: [],
            creating: false,
          });
          activeRef.current = id;
          bump();
        });
    },
    [handleEvent, handleRequest, patchState, write],
  );

  const bootstrap = useCallback(
    async (
      backendId: string,
      client: AcpClient,
      dir: string,
      options: { resume?: string; title?: string },
    ) => {
      try {
        const initialized = await client.request("initialize", initializeParams());
        capabilitiesRef.current = readAgentCapabilities(initialized);

        if (options.resume) {
          const resumeId = options.resume;
          const method = capabilitiesRef.current.loadSession
            ? "session/load"
            : capabilitiesRef.current.resume
              ? "session/resume"
              : "";
          if (method.length > 0) {
            replayingRef.current = method === "session/load";
            const result = await client.request(method, {
              sessionId: resumeId,
              cwd: dir,
              mcpServers: [],
            });
            replayingRef.current = false;
            patchState(backendId, (state) =>
              withConfigOptions({ ...state, sessionId: resumeId }, result),
            );
            patchState(backendId, (state) => ({ ...state, busy: false, cwd: dir }));
            refreshSessions();
            return;
          }
        }

        // A new session is not created here. `session/new` persists one in the
        // service's own history the moment it is called, so a window that was
        // only opened would leave an empty entry in every recent-sessions list.
        // The first message creates it instead — see `send`.
        patchState(backendId, (state) => ({ ...state, busy: false, cwd: dir }));
        refreshSessions();
      } catch (error) {
        replayingRef.current = false;
        patchState(backendId, (state) =>
          withAcpError(state, `OpenCode could not start a session: ${String(error)}`),
        );
      }
    },
    [patchState, refreshSessions],
  );

  /**
   * Creates the session the first message will run in.
   *
   * @param backendId - The process the session belongs to.
   * @returns True when the session is ready to receive the message.
   */
  const createSession = useCallback(
    (backendId: string): Promise<boolean> => {
      const record = storeRef.current.get(backendId);
      const dir = record?.state.cwd ?? cwdRef.current;
      if (!record || dir === null) return Promise.resolve(false);

      return record.client
        .request("session/new", { cwd: dir, mcpServers: [] })
        .then((result) => {
          const sessionId = asText(result.sessionId);
          logMessage("info", `opencode created session ${sessionId} in ${dir}`);
          patchState(backendId, (state) =>
            withConfigOptions({ ...state, sessionId, cwd: dir }, result),
          );
          refreshSessions();
          return sessionId.length > 0;
        })
        .catch((error: unknown) => {
          patchState(backendId, (state) =>
            withAcpError(
              withoutQueuedMessages(state),
              `OpenCode could not start a session: ${String(error)}`,
            ),
          );
          return false;
        });
    },
    [patchState, refreshSessions],
  );

  bootstrapRef.current = bootstrap;

  useEffect(() => {
    if (cwd === null || !enabled) return;
    cwdRef.current = cwd;
    spawn();

    return () => {
      for (const record of storeRef.current.values()) {
        void invoke("close_opencode", { id: record.backendId }).catch(() => undefined);
      }
      storeRef.current.clear();
      activeRef.current = null;
      pendingRef.current.clear();
      bump();
    };
  }, [cwd, enabled, spawn]);

  useEffect(() => {
    if (cwd === null || cwd.length === 0 || !enabled) return;
    void invoke("warm_file_index", { cwd }).catch(() => undefined);
  }, [cwd, enabled]);

  const send = useCallback(
    (text: string) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      if (!record || text.trim().length === 0) return;

      const pending = shellContextRef.current;
      shellContextRef.current = [];
      const payload = pending.length === 0 ? text : `${pending.join("\n")}\n\n${text}`;
      const queued = record.state.busy;
      const uuid = messageUuid();

      patchState(active, (state) => withUserMessage(state, text, queued, uuid));

      if (record.state.sessionId === null) {
        if (record.creating) {
          const current = storeRef.current.get(active);
          if (!current) return;
          storeRef.current.set(active, {
            ...current,
            queue: [...current.queue, { id: lastUserId(current.state), text: payload }],
          });
          return;
        }

        // The first message is what creates the session, so a window that was
        // only opened leaves nothing behind in the service's history.
        const current = storeRef.current.get(active);
        if (!current) return;
        storeRef.current.set(active, { ...current, creating: true });
        void createSession(active).then((ready) => {
          const current = storeRef.current.get(active);
          if (!current) return;
          storeRef.current.set(active, { ...current, creating: false });
          if (ready) startPromptRef.current(active, payload);
        });
        return;
      }

      if (queued) {
        const current = storeRef.current.get(active);
        if (!current) return;
        storeRef.current.set(active, {
          ...current,
          queue: [...current.queue, { id: lastUserId(current.state), text: payload }],
        });
        return;
      }

      startPrompt(active, payload);
    },
    [createSession, patchState, startPrompt],
  );

  const unqueue = useCallback(
    (id: string) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      if (!record) return;
      const next = record.queue.filter((entry) => entry.id !== id);
      if (next.length === record.queue.length) return;
      storeRef.current.set(active, { ...record, queue: next });
      patchState(active, (state) => withoutEntry(state, id));
    },
    [patchState],
  );

  const runShell = useCallback(
    (command: string) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      if (!record || command.trim().length === 0) return;

      const id = nextId("shell");
      patchState(active, (state) => withShellCommand(state, id, command));
      const liveCwd = record.state.cwd ?? cwdRef.current;
      logMessage("info", `running a local command in ${liveCwd}: ${command}`);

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
          patchState(active, (state) =>
            withShellResult(state, id, { stdout: "", stderr: String(error), code: null }),
          );
        },
      );
    },
    [patchState],
  );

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

  const interrupt = useCallback(() => {
    const active = activeRef.current;
    if (active === null) return;
    const record = storeRef.current.get(active);
    if (!record?.state.sessionId) return;

    storeRef.current.set(active, {
      ...record,
      interrupted: true,
      prompts: [],
      queue: [],
    });
    for (const pending of pendingRef.current.values()) {
      pending.resolve(
        pending.method === "elicitation/create"
          ? { action: "cancel" }
          : { outcome: { outcome: "cancelled" } },
      );
    }
    pendingRef.current.clear();
    record.client.notify("session/cancel", { sessionId: record.state.sessionId });
    patchState(active, (state) => withAcpTurnOver(withoutQueuedMessages(state)));
    bump();
  }, [patchState]);

  const resolve = useCallback((resolution: PromptResolution) => {
    const active = activeRef.current;
    if (active === null) return;
    const record = storeRef.current.get(active);
    const prompt = record?.prompts[0];
    if (!record || !prompt) return;
    const pending = pendingRef.current.get(prompt.requestId);
    if (!pending) return;

    pendingRef.current.delete(prompt.requestId);
    storeRef.current.set(active, { ...record, prompts: record.prompts.slice(1) });
    bump();

    if (prompt.kind === "permission") {
      pending.resolve(
        resolution.kind === "dismiss"
          ? { outcome: { outcome: "cancelled" } }
          : {
              outcome: {
                outcome: "selected",
                optionId: permissionOptionId(pending.params, resolution),
              },
            },
      );
      return;
    }

    if (prompt.kind === "question") {
      pending.resolve(
        resolution.kind === "dismiss"
          ? { action: "cancel" }
          : {
              action: "accept",
              content: questionAnswers(pending.params, prompt, resolution),
            },
      );
    }
  }, []);

  const setModel = useCallback(
    (value: string) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      if (!record?.state.sessionId) return;
      void record.client
        .request("session/set_config_option", {
          sessionId: record.state.sessionId,
          configId: "model",
          value,
        })
        .then(() => patchState(active, (state) => ({ ...state, model: value })))
        .catch((error: unknown) => {
          patchState(active, (state) =>
            withNotice(state, `Could not switch model: ${String(error)}`),
          );
        });
    },
    [patchState],
  );

  const setPermissionMode = useCallback(
    (mode: string) => {
      const active = activeRef.current;
      if (active === null) return;
      const record = storeRef.current.get(active);
      if (!record?.state.sessionId) return;
      const sessionId = record.state.sessionId;
      void record.client
        .request("session/set_config_option", { sessionId, configId: "mode", value: mode })
        .then(() => patchState(active, (state) => ({ ...state, permissionMode: mode })))
        .catch(() =>
          record.client
            .request("session/set_mode", { sessionId, modeId: mode })
            .then(() => patchState(active, (state) => ({ ...state, permissionMode: mode })))
            .catch((error: unknown) => {
              patchState(active, (state) =>
                withNotice(state, `Could not switch agent: ${String(error)}`),
              );
            }),
        );
    },
    [patchState],
  );

  const cyclePermissionMode = useCallback(() => {
    const active = activeRef.current;
    const record = active === null ? undefined : storeRef.current.get(active);
    const agents = record?.state.catalogue?.agents ?? [];
    if (agents.length === 0) return;
    const current = record?.state.permissionMode ?? "";
    const index = agents.findIndex((agent) => agent.name === current);
    const next = agents[(index + 1) % agents.length];
    if (next) setPermissionMode(next.name);
  }, [setPermissionMode]);

  const closeRecord = useCallback((record: SessionRecord) => {
    void invoke("close_opencode", { id: record.backendId }).catch(() => undefined);
    record.client.rejectAll("the session was closed");
    storeRef.current.delete(record.backendId);
  }, []);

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

  const startNew = useCallback(() => {
    standDown();
    spawn();
  }, [spawn, standDown]);

  const resume = useCallback(
    (id: string) => {
      const live = [...storeRef.current.values()].find(
        (record) => record.state.sessionId === id && record.parked,
      );
      if (live) {
        if (activeRef.current !== live.backendId) standDown();
        activeRef.current = live.backendId;
        storeRef.current.set(live.backendId, { ...live, parked: false });
        bump();
        refreshSessions();
        return;
      }
      const title = resumableRef.current.find((session) => session.id === id)?.title;
      standDown();
      spawn({ resume: id, title });
    },
    [refreshSessions, spawn, standDown],
  );

  const notice = useCallback(
    (text: string) => {
      const active = activeRef.current;
      if (active !== null) patchState(active, (state) => withNotice(state, text));
    },
    [patchState],
  );

  const suggestFiles = useCallback((query: string): Promise<string[]> => {
    const active = activeRef.current;
    const record = active === null ? undefined : storeRef.current.get(active);
    const dir = record?.state.cwd ?? cwdRef.current;
    if (dir === null) return Promise.resolve([]);
    const key = suggestionCacheKey(dir, query);
    const cached = readSuggestionCache(suggestionsRef.current, key, Date.now());
    if (cached !== null) return Promise.resolve(cached);
    const normalized = suggestionQuery(query, dir);
    return invoke<string[]>("suggest_files", { cwd: dir, query: normalized })
      .then((paths) => {
        writeSuggestionCache(suggestionsRef.current, key, paths, Date.now());
        return paths;
      })
      .catch(() => []);
  }, []);

  const active = activeRef.current;
  const record = active === null ? undefined : storeRef.current.get(active);

  const live: SessionSummary[] = [...storeRef.current.values()]
    .filter((entry) => entry.parked && entry.state.sessionId !== null)
    .map((entry) => ({
      id: entry.state.sessionId as string,
      modified: Date.now(),
      bytes: entry.state.entries.length,
      preview: entry.state.sessionName || firstUserText(entry.state) || "Session in progress",
      title: entry.state.sessionName || undefined,
      live: true,
    }));

  const resumable = [...live, ...resumableRef.current];

  return {
    state: record?.state ?? EMPTY_STATE,
    status: record?.status ?? "waiting",
    prompt: record?.prompts[0] ?? null,
    resumable,
    recent: resumable.slice(0, RECENT_LIMIT),
    capabilities: OPENCODE_CAPABILITIES,
    backend: "opencode",
    label: "OPENCODE",
    send,
    unqueue,
    runShell,
    stopShell,
    interrupt,
    resolve,
    setPermissionMode,
    setModel,
    cyclePermissionMode,
    refreshSessions,
    refreshMcp: () => undefined,
    startNew,
    resume,
    notice,
    suggestFiles,
  };
}

/**
 * The `initialize` request parameters.
 *
 * The client advertises the things it can render: form elicitations, compaction
 * updates and subagents. It does not claim filesystem or terminal access,
 * because OpenCode's own tools provide those.
 *
 * @returns The request parameters.
 */
function initializeParams(): Json {
  return {
    protocolVersion: 1,
    clientCapabilities: {
      auth: { terminal: true },
      elicitation: { form: {} },
      session: { compaction: {}, configOptions: { boolean: {} } },
      subagents: {},
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
    clientInfo: { name: "terminice", title: "terminice", version: "2.0.0" },
  };
}

function readAgentCapabilities(payload: Json): AgentCapabilitiesReading {
  const capabilities = asRecord(payload.agentCapabilities);
  const sessions = asRecord(capabilities?.sessionCapabilities);
  return {
    loadSession: capabilities?.loadSession === true,
    resume: sessions?.resume !== undefined && sessions?.resume !== null,
    list: sessions?.list !== undefined && sessions?.list !== null,
  };
}

function permissionOptionId(params: Json, resolution: PromptResolution): string {
  const options = asArray(params.options).flatMap((entry) => {
    const item = asRecord(entry);
    return item ? [item] : [];
  });
  const choice = resolution.kind === "permission" ? resolution.choice : "deny";
  const wanted =
    choice === "allow"
      ? ["allow_once"]
      : choice === "always"
        ? ["allow_always"]
        : ["reject_once", "reject_always"];
  const found = options.find((option) => wanted.includes(asText(option.kind)));
  return asText(found?.optionId) || asText(options[0]?.optionId) || "reject-once";
}

function questionAnswers(
  params: Json,
  prompt: Extract<Prompt, { kind: "question" }>,
  resolution: PromptResolution,
): Json {
  const content: Json = {};
  if (resolution.kind !== "question") return content;
  const properties = asRecord(asRecord(params.requestedSchema)?.properties) ?? {};
  const byText = new Map(prompt.questions.map((question) => [question.question, question]));

  for (const [text, answer] of Object.entries(resolution.answers)) {
    const question = byText.get(text);
    if (!question) continue;
    const key = question.header;
    const field = asRecord(properties[key]);
    const type = asText(field?.type);
    const labels = new Set(question.options.map((option) => option.label));

    if (type === "boolean") {
      content[key] = answer === "true";
    } else if (type === "number" || type === "integer") {
      content[key] = Number(answer);
    } else if (type === "array") {
      content[key] = answer.split(", ").filter(Boolean);
    } else if (question.options.length > 0 && !labels.has(answer)) {
      content[`${key}_custom`] = answer;
    } else {
      content[key] = answer;
    }
  }

  return content;
}

function lastUserId(state: ChatState): string {
  for (let index = state.entries.length - 1; index >= 0; index--) {
    const entry = state.entries[index];
    if (entry?.role === "user") return entry.id;
  }
  return nextId("queued");
}

function firstUserText(state: ChatState): string {
  const entry = state.entries.find((item) => item.role === "user");
  return entry && entry.role === "user" ? entry.text.slice(0, 120) : "";
}
