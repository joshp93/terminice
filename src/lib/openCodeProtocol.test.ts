import { describe, expect, it } from "vitest";
import type { ChatEntry, ChatState } from "../types";
import { createChatState } from "../types";
import { withUserMessage } from "./claudeProtocol";
import { looksLikePatch } from "./diffLines";
import {
  applyAcpUpdate,
  flushAcpStreaming,
  permissionPrompt,
  questionPrompt,
  readAcpSessionList,
  readAvailableCommands,
  readConfigOptions,
  settleAcpAgents,
  withAcpError,
  withAcpMessageTakenUp,
  withAcpTurnOver,
  withConfigOptions,
  withoutQueuedMessages,
} from "./openCodeProtocol";

const CONFIG = {
  configOptions: [
    {
      id: "model",
      name: "Model",
      category: "model",
      currentValue: "qwen/qwen3.8-max",
      options: [
        {
          value: "qwen/qwen3.8-max",
          name: "Qwen3.8 Max",
          description: "The flagship",
        },
      ],
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      currentValue: "build",
      options: [
        { value: "build", name: "Build", description: "Write code" },
        { value: "plan", name: "Plan", description: "Plan first" },
      ],
    },
  ],
};

describe("readConfigOptions", () => {
  it("reads the model and agent catalogues and their current values", () => {
    const reading = readConfigOptions(CONFIG);

    expect(reading.model).toBe("qwen/qwen3.8-max");
    expect(reading.mode).toBe("build");
    expect(reading.models).toEqual([
      {
        value: "qwen/qwen3.8-max",
        resolvedModel: "qwen/qwen3.8-max",
        displayName: "Qwen3.8 Max",
        description: "The flagship",
        supportedEffortLevels: [],
      },
    ]);
    expect(reading.agents.map((agent) => agent.name)).toEqual(["build", "plan"]);
  });

  it("puts the catalogue on the chat state", () => {
    const state = withConfigOptions(createChatState(), CONFIG);

    expect(state.model).toBe("qwen/qwen3.8-max");
    expect(state.permissionMode).toBe("build");
    expect(state.catalogue?.models).toHaveLength(1);
    expect(state.catalogue?.agents).toHaveLength(2);
  });
});

describe("readAvailableCommands", () => {
  it("reads the command, its hint and its description", () => {
    expect(
      readAvailableCommands({
        availableCommands: [
          { name: "compact", description: "Compact the session" },
          {
            name: "review",
            description: "Review a change",
            input: { hint: "the change to review" },
          },
        ],
      }),
    ).toEqual([
      { name: "compact", description: "Compact the session", argumentHint: "" },
      {
        name: "review",
        description: "Review a change",
        argumentHint: "the change to review",
      },
    ]);
  });
});

describe("readAcpSessionList", () => {
  it("uses the service's title and drops child sessions", () => {
    const sessions = readAcpSessionList({
      sessions: [
        {
          sessionId: "s1",
          cwd: "/work",
          title: "Fix the queue",
          updatedAt: "2026-01-02T12:00:00Z",
        },
        { sessionId: "s2", cwd: "/work" },
        {
          sessionId: "child",
          cwd: "/work",
          _meta: { "opencode/child-session": { id: "child" } },
        },
      ],
    });

    expect(sessions.map((session) => session.id)).toEqual(["s1", "s2"]);
    expect(sessions[0]).toMatchObject({ title: "Fix the queue", preview: "Fix the queue" });
    expect(sessions[1]).toMatchObject({ title: "Untitled session" });
  });
});

describe("applyAcpUpdate", () => {
  it("streams reasoning and text, then commits them when a tool starts", () => {
    let state = createChatState();

    state = applyAcpUpdate(state, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "thinking" },
    });
    state = applyAcpUpdate(state, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Hello" },
    });

    expect(state.streamingThinking).toBe("");
    expect(state.entries[0]).toMatchObject({ role: "thinking", text: "thinking" });
    expect(state.streaming).toBe("Hello");

    state = applyAcpUpdate(state, {
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      title: "Read file",
      status: "pending",
      rawInput: { path: "src/app.ts" },
    });

    expect(state.streaming).toBe("");
    expect(state.entries).toContainEqual(
      expect.objectContaining({ role: "assistant", text: "Hello" }),
    );
    expect(state.entries).toContainEqual(
      expect.objectContaining({
        role: "tool",
        name: "Read file",
        toolUseId: "call-1",
        status: "running",
      }),
    );
  });

  it("merges a tool update into the call it belongs to", () => {
    let state = applyAcpUpdate(createChatState(), {
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      title: "Read file",
      status: "in_progress",
    });

    state = applyAcpUpdate(state, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "the file" } }],
      locations: [{ path: "/work/src/app.ts" }],
    });

    const tool = state.entries.find((entry) => entry.role === "tool");
    expect(tool).toMatchObject({
      status: "ok",
      result: "the file",
      filePath: "/work/src/app.ts",
    });
  });

  it("reads usage as the context bar and the session cost", () => {
    const state = applyAcpUpdate(createChatState(), {
      sessionUpdate: "usage_update",
      used: 500,
      size: 2000,
      cost: { amount: 0.12, currency: "USD" },
    });

    expect(state.contextUsage).toMatchObject({
      totalTokens: 500,
      maxTokens: 2000,
      percentage: 25,
    });
    expect(state.costUsd).toBe(0.12);
    expect(state.costUnknown).toBe(false);
  });

  it("reports a compaction and writes its summary", () => {
    let state = applyAcpUpdate(createChatState(), {
      sessionUpdate: "compaction_update",
      status: "started",
    });
    expect(state.compacting).toBe(true);

    state = applyAcpUpdate(state, {
      sessionUpdate: "compaction_update",
      status: "completed",
      summary: [{ type: "text", text: "The summary" }],
    });

    expect(state.compacting).toBe(false);
    expect(state.entries).toContainEqual(
      expect.objectContaining({ role: "summary", text: "The summary" }),
    );
  });

  it("takes the service's title from a session info update", () => {
    const state = applyAcpUpdate(createChatState(), {
      sessionUpdate: "session_info_update",
      title: "Fix the queue",
    });
    expect(state.sessionName).toBe("Fix the queue");
  });

  it("routes a child session's updates into its subagent card", () => {
    const meta = {
      "opencode/child-session": {
        id: "child-1",
        parentID: "parent",
        depth: 1,
        title: "Explore",
      },
    };
    let state = applyAcpUpdate(createChatState(), {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "child work" },
      _meta: meta,
    });
    state = applyAcpUpdate(state, {
      sessionUpdate: "tool_call",
      toolCallId: "child-1:call-1",
      title: "Search",
      _meta: meta,
    });

    const agent = state.entries.find(
      (entry): entry is Extract<ChatEntry, { role: "subagent" }> => entry.role === "subagent",
    );
    expect(agent).toMatchObject({ agentId: "child-1", label: "Explore", status: "running" });
    expect(agent?.entries).toContainEqual(
      expect.objectContaining({ role: "assistant", text: "child work" }),
    );
    expect(agent?.entries).toContainEqual(
      expect.objectContaining({ role: "tool", name: "Search" }),
    );

    const settled = settleAcpAgents(state);
    const closed = settled.entries.find((entry) => entry.role === "subagent");
    expect(closed).toMatchObject({ status: "ok" });
  });
});

describe("flushAcpStreaming", () => {
  it("commits any text that has not been flushed", () => {
    const state: ChatState = {
      ...createChatState(),
      streaming: "unfinished",
      streamingThinking: "thought",
    };
    const flushed = flushAcpStreaming(state);

    expect(flushed.streaming).toBe("");
    expect(flushed.streamingThinking).toBe("");
    expect(flushed.entries).toContainEqual(
      expect.objectContaining({ role: "thinking", text: "thought" }),
    );
    expect(flushed.entries).toContainEqual(
      expect.objectContaining({ role: "assistant", text: "unfinished" }),
    );
  });
});

describe("permissionPrompt", () => {
  it("maps ACP options onto the allow, always and deny card", () => {
    const prompt = permissionPrompt("req-1", {
      sessionId: "s1",
      toolCall: {
        toolCallId: "call-1",
        title: "Write file",
        rawInput: { path: "src/app.ts" },
      },
      options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        { optionId: "allow-always", name: "Always allow", kind: "allow_always" },
        { optionId: "reject", name: "Reject", kind: "reject_once" },
      ],
    });

    expect(prompt).toMatchObject({
      kind: "permission",
      requestId: "req-1",
      toolName: "Write file",
      toolUseId: "call-1",
    });
    expect(prompt?.choices.map((choice) => choice.id)).toEqual(["allow", "always", "deny"]);
  });
});

describe("questionPrompt", () => {
  it("maps a form schema's fields and options", () => {
    const prompt = questionPrompt("req-2", {
      sessionId: "s1",
      mode: "form",
      message: "How should I proceed?",
      requestedSchema: {
        type: "object",
        properties: {
          strategy: {
            type: "string",
            title: "Strategy",
            description: "Which approach?",
            enum: ["safe", "fast"],
          },
        },
      },
    });

    expect(prompt?.questions).toEqual([
      {
        question: "Which approach?",
        header: "strategy",
        options: [
          { label: "safe", description: "", preview: "" },
          { label: "fast", description: "", preview: "" },
        ],
        multiSelect: false,
      },
    ]);
  });

  it("reads an array field as a multi-select question", () => {
    const prompt = questionPrompt("req-3", {
      sessionId: "s1",
      mode: "form",
      requestedSchema: {
        type: "object",
        properties: {
          files: { type: "array", items: { enum: ["a.ts", "b.ts"] } },
        },
      },
    });

    expect(prompt?.questions[0]).toMatchObject({
      header: "files",
      multiSelect: true,
    });
    expect(prompt?.questions[0]?.options.map((option) => option.label)).toEqual(["a.ts", "b.ts"]);
  });

  it("leaves out the free-text field OpenCode pairs with every question", () => {
    const prompt = questionPrompt("req-4", {
      sessionId: "s1",
      mode: "form",
      toolCallId: "call-1",
      requestedSchema: {
        type: "object",
        properties: {
          q0: {
            type: "string",
            title: "Colour",
            description: "Pick a colour",
            oneOf: [
              { const: "Red", title: "Red", description: "Red" },
              { const: "Green", title: "Green", description: "Green" },
              { const: "Blue", title: "Blue", description: "Blue" },
            ],
          },
          q0_custom: {
            type: "string",
            title: "Colour (other)",
            description: "Type your own answer",
          },
          q1: {
            type: "string",
            title: "If you had to describe today's weather in exactly one word, what would it be?",
            description: "",
          },
          q1_custom: {
            type: "string",
            title: "Weather (other)",
            description: "Type your own answer",
          },
        },
      },
    });

    expect(prompt?.questions.map((question) => question.question)).toEqual([
      "Pick a colour",
      "If you had to describe today's weather in exactly one word, what would it be?",
    ]);
    expect(prompt?.questions.map((question) => question.header)).toEqual(["q0", "q1"]);
    expect(prompt?.questions[0]?.options.map((option) => option.label)).toEqual([
      "Red",
      "Green",
      "Blue",
    ]);
    expect(prompt?.questions[1]?.options).toEqual([]);
  });

  it("reads a tick-any question's options from items.anyOf", () => {
    const prompt = questionPrompt("req-5", {
      sessionId: "s1",
      mode: "form",
      toolCallId: "call-2",
      requestedSchema: {
        type: "object",
        properties: {
          q0: {
            type: "array",
            title: "Last 24 hours",
            description:
              "Which of these have you done in the last 24 hours? Tick every one that applies.",
            items: {
              anyOf: [
                { const: "Left the house", title: "Left the house", description: "You went out." },
                {
                  const: "Laughed at something",
                  title: "Laughed at something",
                  description: "Something made you laugh.",
                },
                {
                  const: "Had a hot drink",
                  title: "Had a hot drink",
                  description: "Tea, coffee or similar.",
                },
              ],
            },
          },
          q0_custom: {
            type: "string",
            title: "Last 24 hours (other)",
            description: "Add your own answer",
          },
        },
      },
    });

    expect(prompt?.questions).toHaveLength(1);
    expect(prompt?.questions[0]).toMatchObject({ header: "q0", multiSelect: true });
    expect(prompt?.questions[0]?.options.map((option) => option.label)).toEqual([
      "Left the house",
      "Laughed at something",
      "Had a hot drink",
    ]);
    expect(prompt?.questions[0]?.options[1]?.description).toBe("Something made you laugh.");
  });
});

/** The path the tool tests use, in the form the service reported it. */
const FILE = "C:\\work\\src\\app.ts";

/**
 * Applies a `tool_call` and then its updates to an empty state.
 *
 * @param call - The opening `tool_call`.
 * @param updates - The updates that follow it.
 * @returns The tool entry they built.
 */
function toolState(call: Record<string, unknown>, updates: Record<string, unknown>[]): ChatEntry {
  let state = applyAcpUpdate(createChatState(), {
    sessionUpdate: "tool_call",
    ...call,
  });
  for (const update of updates) {
    state = applyAcpUpdate(state, {
      sessionUpdate: "tool_call_update",
      toolCallId: call.toolCallId,
      ...update,
    });
  }
  const tool = state.entries.find((entry) => entry.role === "tool");
  if (!tool) throw new Error("no tool entry");
  return tool;
}

describe("tool calls from a service that names them its own way", () => {
  it("draws an edit as Edit with its file, and its patch as a diff", () => {
    const tool = toolState(
      {
        toolCallId: "edit-1",
        name: "edit",
        title: "edit",
        kind: "edit",
        status: "pending",
        rawInput: {},
      },
      [
        {
          status: "in_progress",
          title: "edit",
          kind: "edit",
          locations: [{ path: FILE }],
          rawInput: { path: FILE, oldString: "const a = 1;", newString: "const a = 2;" },
        },
        {
          status: "completed",
          locations: [{ path: FILE }],
          content: [
            { type: "content", content: { type: "text", text: "Edited app.ts (1 replacement)" } },
            {
              type: "diff",
              path: FILE,
              oldText: "const a = 1;\n",
              newText: "const a = 2;\n",
            },
          ],
          rawOutput: {
            metadata: {
              files: [
                {
                  file: "app.ts",
                  patch:
                    "Index: app.ts\n===================================================================\n--- app.ts\n+++ app.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n",
                },
              ],
            },
          },
        },
      ],
    );

    expect(tool).toMatchObject({
      name: "Edit",
      description: "",
      detail: FILE,
      filePath: FILE,
      status: "ok",
    });
    if (tool.role !== "tool") throw new Error("not a tool entry");
    expect(tool.input).toBe(`${FILE}\n\n--- old\nconst a = 1;\n\n--- new\nconst a = 2;`);
    expect(tool.result).toBe(`--- app.ts\n+++ app.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;`);
    expect(looksLikePatch(tool.result)).toBe(true);
  });

  it("draws a read as Read and keeps only the code it returned", () => {
    const tool = toolState(
      {
        toolCallId: "read-1",
        name: "read",
        title: "read",
        kind: "read",
        status: "pending",
        rawInput: {},
      },
      [
        {
          status: "in_progress",
          locations: [{ path: FILE }],
          rawInput: { path: FILE },
        },
        {
          status: "completed",
          locations: [{ path: FILE }],
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: `Read file ${FILE}, lines 1-2\n1: const a = 1;\n2: export { a };`,
              },
            },
          ],
        },
      ],
    );

    expect(tool).toMatchObject({
      name: "Read",
      description: "",
      detail: FILE,
      filePath: FILE,
      result: "1: const a = 1;\n2: export { a };",
    });
  });

  it("takes a shell's title as its description and its command as its detail", () => {
    const tool = toolState(
      {
        toolCallId: "shell-1",
        name: "shell",
        title: "shell",
        kind: "execute",
        status: "pending",
        rawInput: { cwd: "C:\\work" },
      },
      [
        {
          status: "in_progress",
          kind: "execute",
          title: "cat notes.md",
          rawInput: { command: "cat notes.md", workdir: "C:\\work" },
        },
        {
          status: "completed",
          content: [{ type: "content", content: { type: "text", text: "alpha\nbeta" } }],
        },
      ],
    );

    expect(tool).toMatchObject({
      name: "Bash",
      description: "cat notes.md",
      detail: "cat notes.md",
      result: "alpha\nbeta",
      status: "ok",
    });
  });

  it("shows a write's content under the file it writes", () => {
    const tool = toolState(
      {
        toolCallId: "write-1",
        name: "write",
        title: "write",
        kind: "edit",
        status: "pending",
        rawInput: {},
      },
      [
        {
          status: "in_progress",
          locations: [{ path: FILE }],
          rawInput: { path: FILE, content: "const a = 1;\n" },
        },
        {
          status: "completed",
          content: [
            {
              type: "content",
              content: { type: "text", text: "Created file successfully: app.ts" },
            },
          ],
        },
      ],
    );

    expect(tool).toMatchObject({
      name: "Write",
      description: "",
      detail: FILE,
      filePath: FILE,
    });
    if (tool.role !== "tool") throw new Error("not a tool entry");
    expect(tool.input).toBe(`${FILE}\n\nconst a = 1;\n`);
  });

  it("drops a title that repeats the tool name when only the title names the tool", () => {
    const tool = toolState(
      {
        toolCallId: "read-2",
        title: "read",
        status: "pending",
        rawInput: { filePath: FILE },
      },
      [{ status: "in_progress" }],
    );

    expect(tool).toMatchObject({
      name: "Read",
      description: "",
      detail: FILE,
      filePath: FILE,
    });
  });

  it("summarises a script tool from its code instead of repeating its name", () => {
    const tool = toolState(
      {
        toolCallId: "script-1",
        name: "ctx_execute",
        title: "ctx_execute",
        status: "in_progress",
        rawInput: { language: "javascript", code: "const answer = 42;\nconsole.log(answer);" },
      },
      [],
    );

    expect(tool).toMatchObject({
      name: "ctx_execute",
      description: "",
      detail: "const answer = 42;",
    });
  });

  it("names the permission card's tool the same way", () => {
    const prompt = permissionPrompt("req-1", {
      sessionId: "s1",
      toolCall: {
        toolCallId: "edit-1",
        name: "edit",
        title: "edit",
        kind: "edit",
        rawInput: { path: FILE, oldString: "a", newString: "b" },
      },
      options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
    });

    expect(prompt).toMatchObject({ toolName: "Edit", title: FILE });
    expect(prompt?.body).toContain("--- old");
  });
});

/** What each user entry is marked as. */
function queuedMarks(state: ChatState): boolean[] {
  return state.entries.flatMap((entry) => (entry.role === "user" ? [entry.queued === true] : []));
}

describe("the OpenCode queue", () => {
  it("keeps messages queued when a turn ends, and takes one up at a time", () => {
    let state = withUserMessage(createChatState(), "first");
    state = withUserMessage(state, "second", true, "uuid-2");
    state = withUserMessage(state, "third", true, "uuid-3");
    const second = state.entries.find((entry) => entry.role === "user" && entry.text === "second");
    const third = state.entries.find((entry) => entry.role === "user" && entry.text === "third");
    if (!second || !third) throw new Error("missing queued messages");

    const ended = withAcpTurnOver(state);

    expect(ended.busy).toBe(false);
    expect(queuedMarks(ended)).toEqual([false, true, true]);

    const taken = withAcpMessageTakenUp(ended, second.id);

    expect(queuedMarks(taken)).toEqual([false, true, false]);
    expect(taken.entries.at(-1)?.id).toBe(second.id);
  });

  it("drops the messages that never ran", () => {
    let state = withUserMessage(createChatState(), "first");
    state = withUserMessage(state, "second", true, "uuid-2");

    const dropped = withoutQueuedMessages(state);

    expect(dropped.entries.map((entry) => entry.role)).toEqual(["user"]);
    expect(dropped.entries[0]).toMatchObject({ role: "user", text: "first" });
  });

  it("records a failure without settling the queue", () => {
    let state = withUserMessage(createChatState(), "first");
    state = withUserMessage(state, "second", true, "uuid-2");

    const failed = withAcpError(state, "the turn failed");

    expect(queuedMarks(failed)).toEqual([false, true]);
    expect(failed.entries.at(-1)).toMatchObject({ role: "error", text: "the turn failed" });
  });
});
