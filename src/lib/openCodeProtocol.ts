import type { ChatEntry, ChatState } from "../types";
import type {
  AgentInfo,
  ContextUsage,
  InitializePayload,
  ModelInfo,
  SlashCommandInfo,
} from "./controlProtocol";
import { describeToolInput } from "./describeToolInput";
import { describeToolUse } from "./describeToolUse";
import type {
  PermissionChoice,
  PermissionPrompt,
  QuestionModel,
  QuestionOptionModel,
  QuestionPrompt,
} from "./dialogModels";
import { asArray, asNumber, asRecord, asText, type Json, prettyJson } from "./json";
import { nextId } from "./nextId";
import { oneLine } from "./oneLine";
import { isPending } from "./pendingMessages";
import type { SessionSummary } from "./sessions";
import { toolFilePath } from "./toolFilePath";

/** A session's configuration as ACP presents it. */
export type AcpConfigOption = {
  id: string;
  name: string;
  category: string;
  currentValue: string;
  values: { value: string; name: string; description: string }[];
};

/** What a session's config options say about the catalogue. */
export type AcpConfigReading = {
  models: ModelInfo[];
  agents: AgentInfo[];
  model: string;
  mode: string;
  options: AcpConfigOption[];
};

/** Options for applying one update. */
export type AcpApplyOptions = {
  /** True while `session/load` is replaying history. */
  replaying?: boolean;
};

const EMPTY_CATALOGUE: InitializePayload = {
  commands: [],
  agents: [],
  models: [],
  outputStyle: "",
  availableOutputStyles: [],
  permissionMode: "",
  capabilities: ["opencode"],
};

/** The names the shared cards and highlighters know a service's tools by. */
const TOOL_NAMES: Record<string, string> = {
  read: "Read",
  edit: "Edit",
  write: "Write",
  patch: "Patch",
  shell: "Bash",
  bash: "Bash",
  execute: "Bash",
  grep: "Grep",
  glob: "Glob",
  list: "List",
  webfetch: "WebFetch",
  websearch: "WebSearch",
  task: "Task",
  todowrite: "TodoWrite",
  todoread: "TodoRead",
};

/**
 * Reads the config options a session setup response carries.
 *
 * @param payload - The response body, or one `config_option_update`.
 * @returns The models, agents, current values and raw options.
 */
export function readConfigOptions(payload: unknown): AcpConfigReading {
  const options = asArray(asRecord(payload)?.configOptions).flatMap((entry): AcpConfigOption[] => {
    const item = asRecord(entry);
    const id = item ? asText(item.id) : "";
    if (!id) return [];
    const values = asArray(item?.options).flatMap((option) => {
      const value = asRecord(option);
      const optionValue = value ? asText(value.value) : "";
      return optionValue
        ? [
            {
              value: optionValue,
              name: asText(value?.name),
              description: asText(value?.description),
            },
          ]
        : [];
    });
    return [
      {
        id,
        name: asText(item?.name),
        category: asText(item?.category),
        currentValue: asText(item?.currentValue),
        values,
      },
    ];
  });

  const models = options
    .filter((option) => option.category === "model" || option.id === "model")
    .flatMap((option): ModelInfo[] =>
      option.values.map((value) => ({
        value: value.value,
        resolvedModel: value.value,
        displayName: value.name || value.value,
        description: value.description,
        supportedEffortLevels: [],
      })),
    );

  const agents = options
    .filter((option) => option.category === "mode" || option.id === "mode")
    .flatMap((option): AgentInfo[] =>
      option.values.map((value) => ({
        name: value.value,
        description: value.description || value.name,
      })),
    );

  const model =
    options
      .filter((option) => option.category === "model" || option.id === "model")
      .map((option) => option.currentValue)
      .find((value) => value.length > 0) ?? "";
  const mode =
    options
      .filter((option) => option.category === "mode" || option.id === "mode")
      .map((option) => option.currentValue)
      .find((value) => value.length > 0) ?? "";

  return { models, agents, model, mode, options };
}

/**
 * Applies a session's config options to the chat state.
 *
 * @param state - The state to change.
 * @param payload - A setup response or one `config_option_update`.
 * @returns The state with the catalogue, model and mode updated.
 */
export function withConfigOptions(state: ChatState, payload: unknown): ChatState {
  const reading = readConfigOptions(payload);
  const catalogue = state.catalogue ?? EMPTY_CATALOGUE;
  return {
    ...state,
    model: reading.model || state.model,
    permissionMode: reading.mode || state.permissionMode,
    catalogue: {
      ...catalogue,
      models: reading.models.length > 0 ? reading.models : catalogue.models,
      agents: reading.agents.length > 0 ? reading.agents : catalogue.agents,
      permissionMode: reading.mode || catalogue.permissionMode,
    },
  };
}

/**
 * Reads the commands ACP advertises for a session.
 *
 * @param payload - An `available_commands_update`.
 * @returns The command catalogue.
 */
export function readAvailableCommands(payload: unknown): SlashCommandInfo[] {
  return asArray(asRecord(payload)?.availableCommands).flatMap((entry): SlashCommandInfo[] => {
    const item = asRecord(entry);
    const name = item ? asText(item.name) : "";
    if (!name) return [];
    const input = asRecord(item?.input);
    return [
      {
        name,
        description: asText(item?.description),
        argumentHint: asText(input?.hint),
      },
    ];
  });
}

/**
 * Applies an `available_commands_update`.
 *
 * @param state - The state to change.
 * @param payload - The update.
 * @returns The state with its command catalogue replaced.
 */
export function withAvailableCommands(state: ChatState, payload: unknown): ChatState {
  const commands = readAvailableCommands(payload);
  const catalogue = state.catalogue ?? EMPTY_CATALOGUE;
  return { ...state, catalogue: { ...catalogue, commands } };
}

/**
 * Reads the sessions an ACP `session/list` returned.
 *
 * @param payload - The response body.
 * @returns The sessions, newest first, with the service's own names.
 */
export function readAcpSessionList(payload: unknown): SessionSummary[] {
  return asArray(asRecord(payload)?.sessions)
    .flatMap((entry): SessionSummary[] => {
      const item = asRecord(entry);
      const id = item ? asText(item.sessionId) : "";
      if (!id) return [];
      const meta = asRecord(item?._meta);
      if (meta && asRecord(meta["opencode/child-session"])) return [];
      const title = asText(item?.title) || "Untitled session";
      const updated = Date.parse(asText(item?.updatedAt));
      return [
        {
          id,
          modified: Number.isFinite(updated) ? updated : 0,
          bytes: 0,
          preview: title,
          title,
          live: false,
        },
      ];
    })
    .sort((a, b) => b.modified - a.modified);
}

/**
 * Flushes reasoning and assistant text into entries.
 *
 * @param state - The state to flush.
 * @returns The state with its streaming buffers committed.
 */
export function flushAcpStreaming(state: ChatState): ChatState {
  let next = state;
  const thought = next.streamingThinking ?? "";
  if (thought.length > 0) {
    next = {
      ...next,
      streamingThinking: "",
      entries: [...next.entries, { id: nextId("thinking"), role: "thinking", text: thought }],
    };
  }
  if (next.streaming.length > 0) {
    next = {
      ...next,
      streaming: "",
      entries: [
        ...next.entries,
        { id: nextId("assistant"), role: "assistant", text: next.streaming },
      ],
    };
  }
  return next;
}

/**
 * Flushes every child session's streaming buffers inside its subagent card.
 *
 * @param state - The state to flush.
 * @returns The state with every child's text committed.
 */
export function flushAcpAgents(state: ChatState): ChatState {
  return {
    ...state,
    entries: state.entries.map((entry): ChatEntry => {
      if (entry.role !== "subagent") return entry;
      const nested = flushAcpStreaming({
        ...state,
        entries: entry.entries,
        streaming: entry.streaming ?? "",
        streamingThinking: entry.streamingThinking ?? "",
      });
      return {
        ...entry,
        entries: nested.entries,
        streaming: nested.streaming,
        streamingThinking: nested.streamingThinking,
      };
    }),
  };
}

/**
 * Marks every child session as finished when its parent turn ends.
 *
 * OpenCode stops sending a child's updates once the prompt that spawned it is
 * over, so the turn's end is the only signal that the card is no longer live.
 *
 * @param state - The state to settle.
 * @returns The state with every subagent card closed.
 */
export function settleAcpAgents(state: ChatState): ChatState {
  return {
    ...state,
    entries: state.entries.map(
      (entry): ChatEntry => (entry.role === "subagent" ? { ...entry, status: "ok" } : entry),
    ),
  };
}

/**
 * Ends a turn without touching the queue.
 *
 * ACP takes one prompt at a time, so what was sent while a turn was running has
 * not joined the conversation yet: only the message the next turn starts with
 * does. The transcript keeps the rest in the queue until their own turn comes.
 *
 * @param state - The state to end the turn in.
 * @returns The state with the turn over and the queue as it was.
 */
export function withAcpTurnOver(state: ChatState): ChatState {
  return { ...state, busy: false, streaming: "" };
}

/**
 * Records a failure and ends the turn, leaving the queue to the next turn.
 *
 * @param state - The state to change.
 * @param text - The failure to record.
 * @returns The state with the error entry appended.
 */
export function withAcpError(state: ChatState, text: string): ChatState {
  const over = withAcpTurnOver(state);
  return { ...over, entries: [...over.entries, { id: nextId("error"), role: "error", text }] };
}

/**
 * Moves a message out of the queue and into the transcript where it is read.
 *
 * It was appended when it was queued, while the previous answer was still being
 * written and so had not been committed as an entry yet. Its place in the
 * conversation is the end of the transcript, beside the answer it is asking
 * about, so it is moved there as it is taken up.
 *
 * @param state - The state to change.
 * @param id - The entry that is being sent.
 * @returns The state with that message no longer queued, at the end.
 */
export function withAcpMessageTakenUp(state: ChatState, id: string): ChatState {
  const entry = state.entries.find((item) => item.id === id);
  if (entry?.role !== "user") return state;
  return {
    ...state,
    entries: [...state.entries.filter((item) => item.id !== id), { ...entry, queued: false }],
  };
}

/**
 * Drops the messages that never ran.
 *
 * A message waits in the queue only until its own turn starts, so a session that
 * ends or a turn that is interrupted leaves behind messages the service never
 * received. They never joined the conversation and nothing about them belongs in
 * the transcript.
 *
 * @param state - The state to change.
 * @returns The state without its queued messages.
 */
export function withoutQueuedMessages(state: ChatState): ChatState {
  return { ...state, entries: state.entries.filter((entry) => !isPending(entry)) };
}

/**
 * Builds the permission card for one `session/request_permission`.
 *
 * @param requestId - The JSON-RPC request id.
 * @param params - The request parameters.
 * @returns The card, or null when the request carries nothing to show.
 */
export function permissionPrompt(requestId: string, params: Json): PermissionPrompt | null {
  const toolCall = asRecord(params.toolCall);
  if (!toolCall) return null;

  const toolUseId = asText(toolCall.toolCallId);
  const name = displayToolName(toolCall);
  const rawInput = asRecord(toolCall.rawInput) ?? toolCall;
  const input = asRecord(rawInput);
  const content = readToolContent(toolCall.content);
  const detail = oneLine(describeToolUse(name, input ?? {}));
  const title = toolDescription(toolCall, name) || detail || name;
  const body = [describeToolInput(name, input ?? {}), content].filter(Boolean).join("\n\n");
  const choices: PermissionChoice[] = [];

  for (const option of asArray(params.options)) {
    const item = asRecord(option);
    const kind = asText(item?.kind);
    const label = asText(item?.name);
    if (kind === "allow_once") choices.push({ id: "allow", label: label || "Allow once" });
    if (kind === "allow_always") choices.push({ id: "always", label: label || "Always allow" });
    if (kind === "reject_once" || kind === "reject_always") {
      choices.push({ id: "deny", label: label || "Reject" });
    }
  }

  if (!choices.some((choice) => choice.id === "allow")) {
    choices.unshift({ id: "allow", label: "Allow once" });
  }
  if (!choices.some((choice) => choice.id === "deny")) {
    choices.push({ id: "deny", label: "Reject" });
  }

  return {
    kind: "permission",
    requestId,
    toolName: name,
    title,
    toolUseId,
    body: body || prettyJson(toolCall),
    rawInput,
    choices,
  };
}

/**
 * Builds the question card for one `elicitation/create`.
 *
 * @param requestId - The JSON-RPC request id.
 * @param params - The request parameters.
 * @returns The card, or null when the requested form has no fields.
 */
export function questionPrompt(requestId: string, params: Json): QuestionPrompt | null {
  const schema = asRecord(params.requestedSchema);
  const properties = asRecord(schema?.properties);
  if (!properties) return null;

  const questions: QuestionModel[] = [];
  for (const [key, value] of Object.entries(properties)) {
    // OpenCode pairs a question with a `<key>_custom` free-text field, which is
    // where an answer of the reader's own is sent. It is not a question, so it
    // is left out of the card rather than drawn beside the one it belongs to.
    if (key.endsWith("_custom") && asRecord(properties[key.slice(0, -"_custom".length)])) {
      continue;
    }

    const field = asRecord(value);
    if (!field) continue;
    const options = readFieldOptions(field);
    const title = asText(field.title) || key;
    const description = asText(field.description);
    questions.push({
      question: description || title,
      header: key,
      options,
      multiSelect: field.type === "array",
    });
  }

  if (questions.length === 0) return null;

  return {
    kind: "question",
    requestId,
    toolName: "Question",
    toolUseId: asText(params.toolCallId) || requestId,
    rawInput: params,
    questions,
  };
}

function readFieldOptions(field: Json): QuestionOptionModel[] {
  const items = asRecord(field.items);
  const enumValues = [...asArray(field.enum), ...asArray(items?.enum)];
  // OpenCode lists a free-choice question's options under `oneOf`, and a
  // tick-any question's under `items.anyOf`; both are the same shape.
  const choiceValues = [
    ...asArray(field.oneOf),
    ...asArray(field.anyOf),
    ...asArray(items?.oneOf),
    ...asArray(items?.anyOf),
  ];
  const options = enumValues.flatMap((value): QuestionOptionModel[] => {
    const text = asText(value);
    return text ? [{ label: text, description: "", preview: "" }] : [];
  });
  for (const entry of choiceValues) {
    const item = asRecord(entry);
    const value = item ? asText(item.const) || asText(item.value) : "";
    if (!value) continue;
    options.push({
      label: value,
      description: asText(item?.description) || asText(item?.title),
      preview: "",
    });
  }
  if (field.type === "boolean") {
    return [
      { label: "true", description: "", preview: "" },
      { label: "false", description: "", preview: "" },
    ];
  }
  return options;
}

/**
 * Applies one ACP `session/update`.
 *
 * @param state - The state to change.
 * @param update - The `update` object carried by the notification.
 * @param options - Whether this is replay rather than live output.
 * @returns The changed state.
 */
export function applyAcpUpdate(
  state: ChatState,
  update: Json,
  options: AcpApplyOptions = {},
): ChatState {
  const child = childSession(update);
  if (child !== null) return withChildUpdate(state, update, child, options);

  switch (asText(update.sessionUpdate)) {
    case "agent_message_chunk":
      return withAgentText(state, readChunkText(update.content));
    case "agent_thought_chunk":
      return withThoughtText(state, readChunkText(update.content));
    case "user_message_chunk":
      return options.replaying
        ? withUserChunk(state, update, readChunkText(update.content))
        : state;
    case "tool_call":
    case "tool_call_update":
      return withToolCall(state, update);
    case "plan":
      return withPlan(state, update);
    case "available_commands_update":
      return withAvailableCommands(state, update);
    case "config_option_update":
      return withConfigOptions(state, update);
    case "current_mode_update":
      return {
        ...state,
        permissionMode: asText(update.currentModeId) || state.permissionMode,
      };
    case "usage_update":
      return withUsage(state, update);
    case "compaction_update":
      return withCompaction(state, update);
    case "compaction_summary_chunk":
      return {
        ...state,
        compactionSummary: `${state.compactionSummary ?? ""}${readChunkText(update.content)}`,
      };
    case "session_info_update":
      return withSessionInfo(state, update);
    case "subagent_update":
      return withSubagentAnnouncement(state, update);
    default:
      return state;
  }
}

function withAgentText(state: ChatState, text: string): ChatState {
  if (text.length === 0) return state;
  const settled = state.streamingThinking ? flushAcpStreaming({ ...state, streaming: "" }) : state;
  return { ...settled, streaming: settled.streaming + text };
}

function withThoughtText(state: ChatState, text: string): ChatState {
  if (text.length === 0) return state;
  return {
    ...state,
    streamingThinking: `${state.streamingThinking ?? ""}${text}`,
  };
}

function withUserChunk(state: ChatState, update: Json, text: string): ChatState {
  if (text.length === 0) return state;
  const id = `user:${asText(update.messageId) || nextId("user")}`;
  const settled = flushAcpStreaming(state);
  const existing = settled.entries.find((entry) => entry.id === id);
  if (existing?.role === "user") {
    return {
      ...settled,
      entries: settled.entries.map((entry) =>
        entry.id === id && entry.role === "user" ? { ...entry, text: entry.text + text } : entry,
      ),
    };
  }
  return {
    ...settled,
    entries: [...settled.entries, { id, role: "user", text }],
  };
}

function withToolCall(state: ChatState, call: Json): ChatState {
  const toolCallId = asText(call.toolCallId);
  if (!toolCallId) return state;
  const id = `tool:${toolCallId}`;
  const existing = state.entries.find((entry) => entry.id === id);
  if (existing?.role === "tool") {
    return {
      ...state,
      entries: state.entries.map((entry) =>
        entry.id === id && entry.role === "tool" ? mergeTool(entry, call) : entry,
      ),
    };
  }
  const settled = flushAcpStreaming(state);
  return { ...settled, entries: [...settled.entries, toolEntry(call)] };
}

function toolEntry(call: Json): ChatEntry {
  const toolCallId = asText(call.toolCallId);
  const name = displayToolName(call);
  const rawInput = call.rawInput;
  const input = asRecord(rawInput);
  return {
    id: `tool:${toolCallId}`,
    role: "tool",
    toolUseId: toolCallId,
    name,
    description: toolDescription(call, name),
    detail: oneLine(describeToolUse(name, input ?? {})),
    input: input
      ? describeToolInput(name, input)
      : rawInput === undefined
        ? ""
        : prettyJson(rawInput),
    filePath: toolFile(call, input),
    result: toolResult(name, call),
    status: toolStatus(call.status),
    hooks: [],
  };
}

function mergeTool(entry: Extract<ChatEntry, { role: "tool" }>, call: Json): ChatEntry {
  const rawInput = call.rawInput;
  const input = asRecord(rawInput);
  const result = toolResult(entry.name, call);
  return {
    ...entry,
    description: toolDescription(call, entry.name) || entry.description,
    detail: input ? oneLine(describeToolUse(entry.name, input)) || entry.detail : entry.detail,
    input: input ? describeToolInput(entry.name, input) : entry.input,
    filePath: toolFile(call, input) ?? entry.filePath,
    result:
      result.length > 0
        ? result
        : call.rawOutput === undefined
          ? entry.result
          : prettyJson(call.rawOutput),
    status: call.status === undefined ? entry.status : toolStatus(call.status),
  };
}

/**
 * Reads the name a tool call is shown by.
 *
 * ACP names a tool the way the service does — `read`, `shell`, `write` — while
 * the cards, the language lookup and the input renderers share Claude's
 * vocabulary, so the two are joined here rather than in every card. The kind is
 * the fallback, because an update need not repeat the name.
 *
 * @param call - One `tool_call` or `tool_call_update`.
 * @returns The display name.
 */
function displayToolName(call: Json): string {
  const raw = asText(call.name) || asText(call.kind) || asText(call.title) || "Tool";
  return TOOL_NAMES[raw.toLowerCase()] ?? raw;
}

/**
 * Reads the description a tool call gave itself, when it gave one.
 *
 * ACP's `title` is often only the tool's own name, which the card already shows,
 * and a title that repeats it is dropped rather than drawn twice. A shell call
 * is the exception that shows why this is worth reading: its title becomes the
 * command, which is a better line than the name beside it.
 *
 * @param call - One `tool_call` or `tool_call_update`.
 * @param displayName - The display name the card already shows beside the title.
 * @returns The description as one line, or an empty string.
 */
function toolDescription(call: Json, displayName: string): string {
  const title = oneLine(asText(call.title));
  if (title.length === 0) return "";
  const lower = title.toLowerCase();
  const names = [displayName, asText(call.name), asText(call.kind)].map((value) =>
    value.trim().toLowerCase(),
  );
  return names.some((name) => name.length > 0 && lower === name) ? "" : title;
}

/**
 * Reads the file a tool call worked on.
 *
 * The diff a completed edit carries names it, an update's `locations` name it
 * while the call is still running, and the input names it from the first
 * message — the three arrive in that order, so the first that answers is used.
 *
 * @param call - One `tool_call` or `tool_call_update`.
 * @param input - The call's raw input, when it has one.
 * @returns The path, or null when the call did not name one.
 */
function toolFile(call: Json, input: Json | null): string | null {
  return (
    asText(readDiff(call.content)?.path) || firstLocationPath(call.locations) || toolFilePath(input)
  );
}

/**
 * Renders what a tool call produced.
 *
 * An edit's own result carries the unified patch git-style, which is what the
 * card's two-column view is drawn from; the content blocks are the fallback for
 * a service that sends no patch. A read's text opens with a line naming the file
 * and the range, which the card already shows, so it is taken off.
 *
 * @param name - The tool's display name.
 * @param call - The tool call or its newest update.
 * @returns The result to show.
 */
function toolResult(name: string, call: Json): string {
  const patch = rawPatch(call.rawOutput);
  if (patch.length > 0) return patch;

  const diff = readDiff(call.content);
  if (diff) return diffText(diff);

  const content = readToolContent(call.content);
  return name === "Read" ? withoutReadPreamble(content) : content;
}

/**
 * Reads the patch a completed file-changing call reports.
 *
 * @param rawOutput - The call's `rawOutput`.
 * @returns The unified diff, with the service's own index header removed.
 */
function rawPatch(rawOutput: unknown): string {
  const files = asArray(asRecord(asRecord(rawOutput)?.metadata)?.files);
  const patch =
    files.map((file) => asText(asRecord(file)?.patch)).find((text) => text.length > 0) ?? "";
  return fromFirstFileHeader(patch);
}

/**
 * Drops the header a service writes above a patch's first file.
 *
 * @param patch - The patch as the service reported it.
 * @returns The patch from its `---` line onwards.
 */
function fromFirstFileHeader(patch: string): string {
  if (patch.length === 0) return "";
  const lines = patch.split("\n");
  const start = lines.findIndex((line) => line.startsWith("--- "));
  return (start < 0 ? lines : lines.slice(start)).join("\n").replace(/\s+$/, "");
}

/**
 * Takes off the line that opens a read's output with the file it read.
 *
 * @param text - The read's content.
 * @returns The content without that line.
 */
function withoutReadPreamble(text: string): string {
  const newline = text.indexOf("\n");
  if (newline < 0) return text;
  return text.startsWith("Read file ") ? text.slice(newline + 1) : text;
}

function withPlan(state: ChatState, update: Json): ChatState {
  const lines = asArray(update.entries).flatMap((entry) => {
    const item = asRecord(entry);
    const content = item ? asText(item.content) : "";
    if (!content) return [];
    const status = asText(item?.status) || "pending";
    return [`- [${status}] ${content}`];
  });
  if (lines.length === 0) return state;
  const text = lines.join("\n");
  const id = `plan:${state.sessionId ?? "session"}`;
  const settled = flushAcpStreaming(state);
  const existing = settled.entries.find((entry) => entry.id === id);
  const entries = existing
    ? settled.entries.map((entry) =>
        entry.id === id && entry.role === "plan" ? { ...entry, text } : entry,
      )
    : [...settled.entries, { id, role: "plan" as const, text }];
  return { ...settled, plan: text, entries };
}

function withUsage(state: ChatState, update: Json): ChatState {
  const used = asNumber(update.used);
  const size = asNumber(update.size);
  const cost = asRecord(update.cost);
  const amount = asNumber(cost?.amount);
  const contextUsage: ContextUsage | null =
    used !== null && size !== null && size > 0
      ? {
          categories: [],
          totalTokens: used,
          maxTokens: size,
          percentage: Math.round((used / size) * 100),
          model: state.model ?? "",
        }
      : state.contextUsage;
  return {
    ...state,
    costUsd: amount ?? state.costUsd,
    costUnknown: amount === null ? state.costUnknown : false,
    contextUsage,
  };
}

function withCompaction(state: ChatState, update: Json): ChatState {
  const status = asText(update.status);
  if (status === "started") {
    return { ...state, compacting: true, summaryPending: true, compactionSummary: "" };
  }
  const summary =
    asArray(update.summary)
      .map((entry) => readChunkText(entry))
      .join("") ||
    state.compactionSummary ||
    "";
  if (status === "completed") {
    return {
      ...state,
      compacting: false,
      summaryPending: false,
      compactionSummary: "",
      entries: summary
        ? [...state.entries, { id: nextId("summary"), role: "summary", text: summary }]
        : state.entries,
    };
  }
  return {
    ...state,
    compacting: false,
    summaryPending: false,
    compactionSummary: "",
    entries: [
      ...state.entries,
      { id: nextId("notice"), role: "notice", text: "Compaction failed." },
    ],
  };
}

function withSessionInfo(state: ChatState, update: Json): ChatState {
  let next = state;
  const title = asText(update.title);
  if (title.length > 0) next = { ...next, sessionName: title };

  const meta = asRecord(update._meta);
  const compaction = asRecord(meta?.["opencode/compaction"]);
  const compactionStatus = asText(compaction?.status);
  if (compactionStatus === "started") next = { ...next, compacting: true, summaryPending: true };
  if (compactionStatus === "completed" || compactionStatus === "failed") {
    next = { ...next, compacting: false, summaryPending: false };
    if (compactionStatus === "failed") {
      next = {
        ...next,
        entries: [
          ...next.entries,
          { id: nextId("notice"), role: "notice", text: "Compaction failed." },
        ],
      };
    }
  }

  const retry = asRecord(meta?.["opencode/retry"]);
  if (retry) {
    const error = asRecord(retry.error);
    const message = asText(error?.message) || "the model call failed";
    next = {
      ...next,
      entries: [
        ...next.entries,
        {
          id: nextId("notice"),
          role: "notice",
          text: `Retrying: ${message} (attempt ${asNumber(retry.attempt) ?? 1}).`,
        },
      ],
    };
  }
  return next;
}

type ChildSession = {
  id: string;
  parentId: string;
  depth: number;
  title: string;
};

function childSession(update: Json): ChildSession | null {
  const meta = asRecord(update._meta);
  const child = asRecord(meta?.["opencode/child-session"]);
  if (!child) return null;
  const id = asText(child.id);
  if (!id) return null;
  return {
    id,
    parentId: asText(child.parentID),
    depth: asNumber(child.depth) ?? 1,
    title: asText(child.title),
  };
}

function withChildUpdate(
  state: ChatState,
  update: Json,
  child: ChildSession,
  options: AcpApplyOptions,
): ChatState {
  const id = `subagent:${child.id}`;
  let next = state;
  let agent = next.entries.find((entry) => entry.id === id);
  if (agent?.role !== "subagent") {
    next = {
      ...next,
      entries: [
        ...next.entries,
        {
          id,
          role: "subagent",
          toolUseId: child.id,
          agentId: child.id,
          label: child.title || "Subagent",
          input: "",
          result: "",
          status: "running",
          entries: [],
          streaming: "",
          streamingThinking: "",
        },
      ],
    };
    agent = next.entries.find((entry) => entry.id === id);
  }
  if (agent?.role !== "subagent") return next;

  const nested = applyAcpUpdate(
    {
      ...next,
      entries: agent.entries,
      streaming: agent.streaming ?? "",
      streamingThinking: agent.streamingThinking ?? "",
    },
    { ...update, _meta: undefined },
    options,
  );

  return {
    ...next,
    entries: next.entries.map((entry) =>
      entry.id === id && entry.role === "subagent"
        ? {
            ...entry,
            entries: nested.entries,
            streaming: nested.streaming,
            streamingThinking: nested.streamingThinking,
            status: entry.status,
          }
        : entry,
    ),
  };
}

function withSubagentAnnouncement(state: ChatState, update: Json): ChatState {
  const sessionId = asText(update.sessionId);
  if (!sessionId) return state;
  const id = `subagent:${sessionId}`;
  const existing = state.entries.find((entry) => entry.id === id);
  const title = asText(update.title) || "Subagent";
  if (existing?.role === "subagent") {
    return {
      ...state,
      entries: state.entries.map((entry) =>
        entry.id === id && entry.role === "subagent"
          ? {
              ...entry,
              label: title,
              status: asText(update.state) === "idle" ? "ok" : entry.status,
            }
          : entry,
      ),
    };
  }
  return {
    ...state,
    entries: [
      ...state.entries,
      {
        id,
        role: "subagent",
        toolUseId: sessionId,
        agentId: sessionId,
        label: title,
        input: asText(update.description),
        result: "",
        status: "running",
        entries: [],
        streaming: "",
        streamingThinking: "",
      },
    ],
  };
}

function readChunkText(content: unknown): string {
  const record = asRecord(content);
  if (!record) return "";
  if (asText(record.type) === "text") return asText(record.text);
  if (Array.isArray(content)) return content.map((entry) => readChunkText(entry)).join("");
  return asText(record.text);
}

function readToolContent(content: unknown): string {
  return asArray(content)
    .map((entry) => {
      const item = asRecord(entry);
      if (!item) return "";
      switch (asText(item.type)) {
        case "content":
          return readChunkText(item.content);
        case "diff":
          return diffText(item);
        case "terminal":
          return `[terminal ${asText(item.terminalId)}]`;
        case "session":
          return `[session ${asText(item.sessionId)}]`;
        default:
          return "";
      }
    })
    .filter((text) => text.length > 0)
    .join("\n\n");
}

function diffText(diff: Json): string {
  const path = asText(diff.path);
  const removed = patchLines(asText(diff.oldText), "-");
  const added = patchLines(asText(diff.newText), "+");
  return [
    `--- ${path}`,
    `+++ ${path}`,
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed,
    ...added,
  ].join("\n");
}

/**
 * Marks every line of one side of a diff.
 *
 * @param text - That side of the change.
 * @param marker - The character the side is marked with.
 * @returns The marked lines.
 */
function patchLines(text: string, marker: string): string[] {
  const body = text.replace(/\n$/, "");
  return body.length === 0 ? [] : body.split("\n").map((line) => `${marker}${line}`);
}

function readDiff(content: unknown): Json | null {
  for (const entry of asArray(content)) {
    const item = asRecord(entry);
    if (item && asText(item.type) === "diff") return item;
  }
  return null;
}

function firstLocationPath(locations: unknown): string | null {
  const first = asRecord(asArray(locations)[0]);
  const path = first ? asText(first.path) : "";
  return path || null;
}

function toolStatus(status: unknown): "running" | "ok" | "error" {
  switch (asText(status)) {
    case "completed":
      return "ok";
    case "failed":
    case "cancelled":
      return "error";
    default:
      return "running";
  }
}
