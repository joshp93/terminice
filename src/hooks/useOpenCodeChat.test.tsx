import { invoke, resetTauriMock, routeInvoke, sessionChannel } from "@test/tauriMock";

vi.mock("@tauri-apps/api/core", () => import("@test/tauriMock"));

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Json } from "../lib/json";
import { useOpenCodeChat } from "./useOpenCodeChat";

type OpenCodeEvent =
  | { kind: "line"; line: string }
  | { kind: "stderr"; line: string }
  | { kind: "exit"; code: number | null };

type Sent = {
  jsonrpc: "2.0";
  id?: number;
  method?: string;
  params?: Json;
  result?: unknown;
  error?: unknown;
};

const CWD = "D:\\apps\\demo";

const CONFIG_OPTIONS = [
  {
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "qwen/qwen3.8-max",
    options: [{ value: "qwen/qwen3.8-max", name: "Qwen3.8 Max" }],
  },
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    currentValue: "build",
    options: [
      { value: "build", name: "Build" },
      { value: "plan", name: "Plan" },
    ],
  },
];

/**
 * Reads every JSON-RPC message the hook has written.
 *
 * @returns The messages, in order.
 */
function sent(): Sent[] {
  return invoke.mock.calls
    .filter(([command]) => command === "send_opencode_line")
    .map(([, args]) => JSON.parse(String((args as { line: string }).line)) as Sent);
}

/**
 * Finds the newest request for one method.
 *
 * @param method - The JSON-RPC method.
 * @returns The request, or undefined when it has not been sent.
 */
function request(method: string): Sent | undefined {
  return [...sent()].reverse().find((message) => message.method === method);
}

/**
 * Delivers one JSON-RPC message from the agent.
 *
 * @param message - The message to deliver.
 */
function receive(message: Json): void {
  act(() => {
    sessionChannel<OpenCodeEvent>().emit({
      kind: "line",
      line: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
  });
}

/**
 * Answers the newest request for a method.
 *
 * @param method - The method to answer.
 * @param result - The result to answer it with.
 * @returns The request that was answered.
 */
function answer(method: string, result: unknown): Sent {
  const message = request(method);
  if (!message?.id) throw new Error(`no ${method} request to answer`);
  receive({ id: message.id, result });
  return message;
}

/**
 * Opens a window and walks it through initialize and the session list.
 *
 * No session is created here: the hook creates one when the first message is
 * sent, so this is the blank new-session page.
 *
 * @returns The hook's view, before any session exists.
 */
async function openSession() {
  const view = renderHook(() => useOpenCodeChat(CWD));

  await waitFor(() => expect(request("initialize")).toBeDefined());
  answer("initialize", {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { list: {}, resume: {} },
    },
  });

  await waitFor(() => expect(request("session/list")).toBeDefined());
  answer("session/list", {
    sessions: [
      {
        sessionId: "ses_0",
        cwd: CWD,
        title: "Earlier session",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ],
  });

  await waitFor(() => expect(view.result.current.recent[0]?.title).toBe("Earlier session"));
  return view;
}

/**
 * Starts the session by sending its first message.
 *
 * @param view - The hook's view.
 * @param text - The first message, which is what creates the session.
 * @returns The prompt request that followed the creation.
 */
async function startSession(
  view: { result: { current: ReturnType<typeof useOpenCodeChat> } },
  text = "hello",
) {
  act(() => view.result.current.send(text));
  await waitFor(() => expect(request("session/new")).toBeDefined());
  answer("session/new", { sessionId: "ses_1", configOptions: CONFIG_OPTIONS });
  await waitFor(() => expect(request("session/prompt")).toBeDefined());
  return request("session/prompt");
}

beforeEach(() => {
  resetTauriMock();
  routeInvoke("start_opencode", () => "opencode-1");
  routeInvoke("send_opencode_line", () => null);
  routeInvoke("close_opencode", () => null);
  routeInvoke("suggest_files", () => []);
});

describe("useOpenCodeChat", () => {
  it("does not create a session until the first message", async () => {
    const view = await openSession();

    expect(view.result.current.label).toBe("OPENCODE");
    expect(view.result.current.state.sessionId).toBeNull();
    expect(sent().some((message) => message.method === "session/new")).toBe(false);

    await startSession(view, "hello");

    await waitFor(() => expect(view.result.current.state.sessionId).toBe("ses_1"));
    expect(view.result.current.state.model).toBe("qwen/qwen3.8-max");
    expect(view.result.current.state.permissionMode).toBe("build");
    expect(view.result.current.recent[0]?.title).toBe("Earlier session");
  });

  it("reports what stderr said when the process exits with a code", async () => {
    const view = await openSession();

    act(() => {
      sessionChannel<OpenCodeEvent>().emit({
        kind: "stderr",
        line: "\u001B[91mError: \u001B[0mConfiguration is invalid",
      });
      sessionChannel<OpenCodeEvent>().emit({ kind: "exit", code: 1 });
    });

    await waitFor(() =>
      expect(view.result.current.state.entries).toContainEqual(
        expect.objectContaining({
          role: "error",
          text: "OpenCode exited with code 1.\n\nError: Configuration is invalid",
        }),
      ),
    );
    expect(view.result.current.status).toBe("closed (1)");
  });

  it("streams a prompt and settles it with usage", async () => {
    const view = await openSession();

    await startSession(view, "hello");
    const prompt = request("session/prompt");
    expect(prompt?.params).toMatchObject({
      sessionId: "ses_1",
      prompt: [{ type: "text", text: "hello" }],
    });

    receive({
      method: "session/update",
      params: {
        sessionId: "ses_1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Hi" },
        },
      },
    });
    expect(view.result.current.state.streaming).toBe("Hi");

    answer("session/prompt", {
      stopReason: "end_turn",
      usage: { inputTokens: 10, outputTokens: 5 },
    });

    await waitFor(() => expect(view.result.current.state.busy).toBe(false));
    expect(view.result.current.state.entries).toContainEqual(
      expect.objectContaining({ role: "assistant", text: "Hi" }),
    );
    expect(view.result.current.state.tokens).toMatchObject({ input: 10, output: 5 });
  });

  it("answers a permission request with the chosen ACP option", async () => {
    const view = await openSession();
    await startSession(view);

    receive({
      id: 99,
      method: "session/request_permission",
      params: {
        sessionId: "ses_1",
        toolCall: {
          toolCallId: "call-1",
          title: "Write file",
          rawInput: { path: "src/app.ts" },
        },
        options: [
          { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      },
    });

    await waitFor(() => expect(view.result.current.prompt?.kind).toBe("permission"));
    act(() => view.result.current.resolve({ kind: "permission", choice: "allow" }));

    await waitFor(() => expect(sent().some((message) => message.id === 99)).toBe(true));
    expect(sent().find((message) => message.id === 99)?.result).toEqual({
      outcome: { outcome: "selected", optionId: "allow-once" },
    });
    expect(view.result.current.prompt).toBeNull();
  });

  it("sends a typed answer to the question's own free-text field", async () => {
    const view = await openSession();
    await startSession(view);

    receive({
      id: 77,
      method: "elicitation/create",
      params: {
        sessionId: "ses_1",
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
                { const: "Red", title: "Red" },
                { const: "Blue", title: "Blue" },
              ],
            },
            q0_custom: {
              type: "string",
              title: "Colour (other)",
              description: "Type your own answer",
            },
            q1: { type: "string", title: "Why?" },
            q1_custom: {
              type: "string",
              title: "Why? (other)",
              description: "Type your own answer",
            },
          },
        },
      },
    });

    await waitFor(() => expect(view.result.current.prompt?.kind).toBe("question"));
    expect(view.result.current.prompt).toMatchObject({
      questions: [{ header: "q0" }, { header: "q1" }],
    });

    act(() =>
      view.result.current.resolve({
        kind: "question",
        answers: { "Pick a colour": "Mauve", "Why?": "Because" },
        annotations: {},
      }),
    );

    await waitFor(() => expect(sent().some((message) => message.id === 77)).toBe(true));
    expect(sent().find((message) => message.id === 77)?.result).toEqual({
      action: "accept",
      content: { q0_custom: "Mauve", q1: "Because" },
    });
    expect(view.result.current.prompt).toBeNull();
  });

  it("sends a tick-any answer as the array the schema asks for", async () => {
    const view = await openSession();
    await startSession(view);

    receive({
      id: 78,
      method: "elicitation/create",
      params: {
        sessionId: "ses_1",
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
                  { const: "Left the house", title: "Left the house" },
                  { const: "Had a hot drink", title: "Had a hot drink" },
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
      },
    });

    await waitFor(() => expect(view.result.current.prompt?.kind).toBe("question"));
    act(() =>
      view.result.current.resolve({
        kind: "question",
        answers: {
          "Which of these have you done in the last 24 hours? Tick every one that applies.":
            "Left the house, Had a hot drink",
        },
        annotations: {},
      }),
    );

    await waitFor(() => expect(sent().some((message) => message.id === 78)).toBe(true));
    expect(sent().find((message) => message.id === 78)?.result).toEqual({
      action: "accept",
      content: { q0: ["Left the house", "Had a hot drink"] },
    });
  });

  it("cancels the running prompt and reports the cancellation", async () => {
    const view = await openSession();
    await startSession(view, "hello");

    act(() => view.result.current.interrupt());
    expect(
      sent().some(
        (message) => message.method === "session/cancel" && message.params?.sessionId === "ses_1",
      ),
    ).toBe(true);

    answer("session/prompt", { stopReason: "cancelled" });
    await waitFor(() =>
      expect(view.result.current.state.entries).toContainEqual(
        expect.objectContaining({ role: "notice", text: "The turn was cancelled." }),
      ),
    );
    expect(view.result.current.state.busy).toBe(false);
  });

  it("shows a queued message when its own turn starts, after the answer before it", async () => {
    const view = await openSession();
    await startSession(view, "first");

    receive({
      method: "session/update",
      params: {
        sessionId: "ses_1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Reply one" },
        },
      },
    });

    act(() => view.result.current.send("second"));
    act(() => view.result.current.send("third"));

    const users = () =>
      view.result.current.state.entries.flatMap((entry) =>
        entry.role === "user" ? [{ text: entry.text, queued: entry.queued === true }] : [],
      );
    const marks = () => Object.fromEntries(users().map((entry) => [entry.text, entry.queued]));
    const shown = () =>
      view.result.current.state.entries.flatMap((entry) =>
        entry.role === "user" && entry.queued !== true ? [entry.text] : [],
      );

    expect(marks()).toEqual({ first: false, second: true, third: true });

    answer("session/prompt", { stopReason: "end_turn" });

    await waitFor(() => expect(marks()).toEqual({ first: false, second: false, third: true }));
    expect(shown()).toEqual(["first", "second"]);
    expect(view.result.current.state.entries.at(-1)).toMatchObject({
      role: "user",
      text: "second",
    });

    await waitFor(() =>
      expect(sent().filter((message) => message.method === "session/prompt")).toHaveLength(2),
    );
    answer("session/prompt", { stopReason: "end_turn" });

    await waitFor(() => expect(marks()).toEqual({ first: false, second: false, third: false }));
    expect(shown()).toEqual(["first", "second", "third"]);
    expect(view.result.current.state.entries.at(-1)).toMatchObject({
      role: "user",
      text: "third",
    });
  });

  it("resumes a stored session through session/load", async () => {
    const view = await openSession();

    act(() => view.result.current.resume("ses_0"));

    await waitFor(() =>
      expect(invoke.mock.calls.filter(([command]) => command === "start_opencode")).toHaveLength(2),
    );
    await waitFor(() => expect(request("initialize")).toBeDefined());
    answer("initialize", {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {}, resume: {} },
      },
    });

    await waitFor(() => expect(request("session/load")).toBeDefined());
    const load = request("session/load");
    expect(load?.params).toMatchObject({ sessionId: "ses_0", cwd: CWD });
    answer("session/load", { configOptions: CONFIG_OPTIONS });

    await waitFor(() => expect(view.result.current.state.sessionId).toBe("ses_0"));
    expect(view.result.current.state.sessionName).toBe("Earlier session");
  });
});
