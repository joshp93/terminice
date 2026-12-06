import { invoke, routeInvoke, sessionChannel } from "@test/tauriMock";

vi.mock("@tauri-apps/api/core", () => import("@test/tauriMock"));

/// The settings file watcher, with the callback it was given kept for the test
/// to fire — which is how a hand-edit of the file arrives here.
const watcher = vi.hoisted(() => ({ handler: null as null | (() => void) }));
vi.mock("./lib/settingsWatcher", () => ({
  watchSettingsFile: (onChange: () => void) => {
    watcher.handler = onChange;
    return () => undefined;
  },
}));

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { DEFAULT_CHAT_FONT_SIZE, DEFAULT_COMPOSER_FONT_SIZE } from "./lib/fontSize";
import { type ClaudeEvent, createDefaultSettings, type Settings } from "./types";

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
});

const STARTUP_CWD = "D:\\apps\\demo";

/** A speech engine with its model already in place. */
const VOICE_STATUS = {
  modelPath: "C:\\Users\\demo\\.config\\terminice\\ggml-base.en.bin",
  modelPresent: true,
  modelBytes: 147_951_465,
};

/** Stored settings, complete, so a field the test does not name is still there. */
const stored = (overrides: Partial<Settings> = {}): Settings => ({
  ...createDefaultSettings(),
  defaultBackend: "claude",
  ...overrides,
});

/** Reads one of the custom properties the settings are written to. */
const cssVariable = (name: string): string => document.documentElement.style.getPropertyValue(name);

/** One JSON-RPC line the app has written to an OpenCode session. */
type AcpLine = { id?: number; method?: string };

/** Every line the app has written to the OpenCode session. */
function acpLines(): AcpLine[] {
  return invoke.mock.calls
    .filter(([command]) => command === "send_opencode_line")
    .map(([, args]) => JSON.parse(String((args as { line: string }).line)) as AcpLine);
}

/**
 * Waits for one request from the app to OpenCode.
 *
 * @param method - The JSON-RPC method to wait for.
 * @returns The newest request for it.
 */
async function waitForAcp(method: string): Promise<AcpLine> {
  await waitFor(() => expect(acpLines().some((line) => line.method === method)).toBe(true));
  const line = [...acpLines()].reverse().find((message) => message.method === method);
  if (!line) throw new Error(`no ${method} request`);
  return line;
}

/**
 * Delivers one message from OpenCode.
 *
 * @param message - The JSON-RPC message, without its `jsonrpc` field.
 */
function answerAcp(message: Record<string, unknown>): void {
  act(() => {
    sessionChannel<{ kind: "line"; line: string }>().emit({
      kind: "line",
      line: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
  });
}

/**
 * Puts text into the composer the way a paste does.
 *
 * @param element - The editor's content element.
 * @param text - The text to paste.
 */
function pasteInto(element: Element, text: string): void {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  fireEvent(element, event);
}

/**
 * Reads the text the composer is holding.
 *
 * @param element - The editor's content element.
 * @returns The lines joined, with no placeholder text.
 */
function composerText(element: HTMLElement): string {
  return [...element.querySelectorAll(".cm-line")].map((line) => line.textContent ?? "").join("\n");
}

beforeEach(() => {
  routeInvoke("startup_directory_command", () => STARTUP_CWD);
  routeInvoke("load_settings", () => stored());
  routeInvoke("save_settings", () => null);
  routeInvoke("list_sessions", () => []);
  routeInvoke("start_claude", () => "session-1");
  routeInvoke("send_claude_line", () => null);
  routeInvoke("close_claude", () => null);
  routeInvoke("voice_status", () => VOICE_STATUS);
  routeInvoke("start_voice_recording", () => null);
  routeInvoke("stop_voice_recording", () => null);
  routeInvoke("download_voice_model", () => null);
});

describe("App", () => {
  it("renders the empty workspace before a session exists", async () => {
    render(<App />);

    expect(await screen.findByText("CLAUDE")).toBeInTheDocument();
    expect(screen.getByText("Do you like my nice green jacket?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask" })).toBeInTheDocument();
  });

  it("shows the directory the backend reports at startup", async () => {
    render(<App />);

    expect(await screen.findByText(STARTUP_CWD)).toBeInTheDocument();
  });

  it("applies the stored theme and font sizes to the document", async () => {
    routeInvoke("load_settings", () =>
      stored({ theme: "light", composerFontSize: 15, chatFontSize: 12.5 }),
    );
    render(<App />);

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
    expect(cssVariable("--composer-font-size")).toBe("15px");
    expect(cssVariable("--chat-font-size")).toBe("12.5px");
  });

  it("puts the chosen code font in front of the built-in monospace stack", async () => {
    routeInvoke("load_settings", () => stored({ fontFamily: "Hack" }));
    render(<App />);

    await waitFor(() => expect(cssVariable("--font-mono")).toContain("Hack"));
    expect(cssVariable("--font-mono")).toContain("MesloLGLDZ Nerd Font Mono");
  });

  it("puts the chosen app font in front of the built-in interface stack", async () => {
    routeInvoke("load_settings", () => stored({ appFontFamily: "Georgia" }));
    render(<App />);

    await waitFor(() => expect(cssVariable("--font-ui")).toContain("Georgia"));
    expect(cssVariable("--font-ui")).toContain("Segoe UI");
  });

  it("keeps the two font settings apart", async () => {
    routeInvoke("load_settings", () => stored({ fontFamily: "Hack" }));
    render(<App />);

    await waitFor(() => expect(cssVariable("--font-mono")).toContain("Hack"));
    expect(cssVariable("--font-ui")).not.toContain("Hack");
  });

  it("leaves the font sizes at their defaults when the stored file predates them", async () => {
    routeInvoke("load_settings", () => {
      throw new Error("no settings file");
    });
    render(<App />);

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    expect(cssVariable("--composer-font-size")).toBe(`${DEFAULT_COMPOSER_FONT_SIZE}px`);
    expect(cssVariable("--chat-font-size")).toBe(`${DEFAULT_CHAT_FONT_SIZE}px`);
  });

  it("shows the model and cost once the session reports them", async () => {
    render(<App />);

    await waitFor(() => sessionChannel<ClaudeEvent>());
    const events = sessionChannel<ClaudeEvent>();

    events.emit({
      kind: "line",
      line: JSON.stringify({
        type: "system",
        subtype: "init",
        cwd: "D:\\apps\\project",
        model: "sonnet",
      }),
    });
    expect(await screen.findByText("sonnet")).toBeInTheDocument();

    events.emit({ kind: "line", line: JSON.stringify({ type: "result", total_cost_usd: 0.25 }) });
    expect(await screen.findByText("$0.250")).toBeInTheDocument();
  });

  it("reports a session that could not be started instead of crashing", async () => {
    routeInvoke("start_claude", () => {
      throw new Error("claude not found");
    });
    render(<App />);

    expect(await screen.findByText(/claude not found/)).toBeInTheDocument();
    expect(screen.queryByText("Do you like my nice green jacket?")).not.toBeInTheDocument();
  });

  it("loads the stored settings and applies the theme", async () => {
    routeInvoke("load_settings", () => stored({ enterBehaviour: "newline", theme: "light" }));
    render(<App />);

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(screen.getByRole("button", { name: "New line" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");
  });

  /// The tracker and the transcript are two halves of one workspace, so this
  /// covers the wiring that joins them rather than either half on its own.
  it("jumps from a running shell in the tracker to its card in the transcript", async () => {
    render(<App />);

    await waitFor(() => sessionChannel<ClaudeEvent>());
    sessionChannel<ClaudeEvent>().emit({
      kind: "line",
      line: JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "pnpm test" } },
          ],
        },
      }),
    });

    const tool = await waitFor(() => {
      const summary = document.querySelector(".tool-summary");
      if (!(summary instanceof HTMLElement)) throw new Error("the tool card has not rendered");
      return summary;
    });
    expect(tool).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(screen.getByRole("button", { name: "1 shell running" }));

    expect(tool).toHaveAttribute("aria-expanded", "true");
  });

  it("offers no tracker at all while the session is idle", async () => {
    render(<App />);

    await screen.findByText("CLAUDE");

    expect(screen.queryByText(/running$/)).toBeNull();
  });

  it("remembers that dictation was turned on", async () => {
    const saved: Settings[] = [];
    routeInvoke("save_settings", (args) => {
      saved.push(args.settings as Settings);
    });
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Settings" }));
    await userEvent.click(screen.getByRole("button", { name: "Hold space" }));

    await waitFor(() => expect(saved).toEqual([stored({ voiceEnabled: true })]));
  });

  it("shows the model the backend found", async () => {
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Settings" }));

    expect(await screen.findByText("141 MB on disk")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("leaves dictation off until it is asked for, whichever way the model is", async () => {
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Settings" }));

    expect(await screen.findByRole("button", { name: "Off" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("saves a theme change made from the header", async () => {
    const saved: Settings[] = [];
    routeInvoke("save_settings", (args) => {
      saved.push(args.settings as Settings);
    });
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Settings" }));
    await userEvent.click(screen.getByRole("button", { name: "Light" }));

    await waitFor(() => expect(saved).toEqual([stored({ theme: "light" })]));
    expect(document.documentElement.dataset.theme).toBe("light");
  });
});

describe("the window's own keys", () => {
  /** Every line the app has written to the session. */
  const sentLines = (): Array<Record<string, unknown>> =>
    invoke.mock.calls
      .filter(([command]) => command === "send_claude_line")
      .map(([, args]) => JSON.parse((args as { line: string }).line));

  /** Every control request the app has sent, by subtype. */
  const sentRequests = (subtype: string): Array<Record<string, unknown>> =>
    sentLines()
      .filter((line) => line.type === "control_request")
      .map((line) => line.request as Record<string, unknown>)
      .filter((request) => request?.subtype === subtype);

  /// The mode is a property of the session and Claude can change it itself, so
  /// the key that cycles it belongs to the window rather than to the box the
  /// mode happens to be shown beside.
  it("switches the permission mode from outside the composer", async () => {
    render(<App />);
    await waitFor(() => sessionChannel<ClaudeEvent>());

    screen.getByRole("button", { name: "Settings" }).focus();
    await userEvent.keyboard("{Control>}m{/Control}");

    await waitFor(() => expect(sentRequests("set_permission_mode")).toHaveLength(1));
    expect(sentRequests("set_permission_mode")[0]).toMatchObject({ mode: "plan" });
  });

  it("does not take the key when a modifier the shortcut does not name is held", async () => {
    render(<App />);
    await waitFor(() => sessionChannel<ClaudeEvent>());

    screen.getByRole("button", { name: "Settings" }).focus();
    await userEvent.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");

    expect(sentRequests("set_permission_mode")).toHaveLength(0);
  });

  /// The composer keeps Escape for its own draft, but once the keyboard is in
  /// the transcript it is the reader asking for the running turn to stop.
  it("interrupts from the transcript when the composer does not have the keyboard", async () => {
    render(<App />);
    await waitFor(() => sessionChannel<ClaudeEvent>());

    const editor = await waitFor(() => {
      const content = document.querySelector(".cm-content");
      if (!(content instanceof HTMLElement)) throw new Error("the composer has not mounted");
      return content;
    });
    await userEvent.type(editor, "do the thing");
    await userEvent.keyboard("{Enter}");

    const expandAll = await screen.findByRole("button", { name: "Expand all" });
    expandAll.focus();
    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(sentRequests("interrupt")).toHaveLength(1));
  });
});

describe("the composer's full screen", () => {
  it("fills the window on F11, and gives it back on the next press", async () => {
    const { container } = render(<App />);
    await screen.findByText("CLAUDE");

    const app = container.querySelector(".app");
    fireEvent.keyDown(document, { key: "F11" });
    expect(app).toHaveClass("composer-fullscreen");

    fireEvent.keyDown(document, { key: "F11" });
    expect(app).not.toHaveClass("composer-fullscreen");

    fireEvent.keyDown(document, { key: "f", ctrlKey: true, shiftKey: true });
    expect(app).toHaveClass("composer-fullscreen");
  });

  it("puts the window back after a message is sent from it", async () => {
    const { container } = render(<App />);
    await waitFor(() => sessionChannel<ClaudeEvent>());

    fireEvent.keyDown(document, { key: "F11" });
    expect(container.querySelector(".app")).toHaveClass("composer-fullscreen");

    const editor = await waitFor(() => {
      const content = document.querySelector(".cm-content");
      if (!(content instanceof HTMLElement)) throw new Error("the composer has not mounted");
      return content;
    });

    await userEvent.type(editor, "written with room");
    await userEvent.keyboard("{Enter}");

    expect(container.querySelector(".app")).not.toHaveClass("composer-fullscreen");
  });
});

describe("subagent navigation", () => {
  const say = (line: unknown): void => {
    act(() => {
      sessionChannel<ClaudeEvent>().emit({ kind: "line", line: JSON.stringify(line) });
    });
  };

  it("says so when there are no subagents to walk", async () => {
    render(<App />);
    await screen.findByText("CLAUDE");

    fireEvent.keyDown(document, { key: "s", altKey: true });

    expect(await screen.findByText(/no subagents found/)).toBeInTheDocument();
  });

  it("starts on Alt+S and leaves on Escape", async () => {
    render(<App />);
    await waitFor(() => sessionChannel<ClaudeEvent>());

    say({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "task-1",
            name: "Task",
            input: { description: "Explore the parser", prompt: "find things" },
          },
        ],
      },
    });
    expect(await screen.findByText("Explore the parser")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "s", altKey: true });
    expect(
      await screen.findByText(/press \[up\] and \[down\] to navigate through subagents/),
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByText(/press \[up\] and \[down\]/)).not.toBeInTheDocument(),
    );
  });
});

describe("walking the transcript", () => {
  /** Sends a line to the app, as the session would. */
  const say = (line: unknown): void => {
    act(() => {
      sessionChannel<ClaudeEvent>().emit({ kind: "line", line: JSON.stringify(line) });
    });
  };

  /// The walk ends at the reader's last message, and what is below it is the
  /// composer: the caret goes back into the box, which is the only thing in the
  /// window that can put it there.
  it("hands the caret back to the composer at the end of the walk", async () => {
    render(<App />);
    await waitFor(() => sessionChannel<ClaudeEvent>());

    say({ type: "assistant", message: { content: [{ type: "text", text: "said first" }] } });

    const editor = await waitFor(() => {
      const content = document.querySelector(".cm-content");
      if (!(content instanceof HTMLElement)) throw new Error("the composer has not mounted");
      return content;
    });

    // The reader's own message is made the way the reader makes one: a message
    // is only theirs once it has been sent, so one arriving on the stream is not
    // a row the walk could land on.
    await userEvent.type(editor, "the only message");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByText("the only message")).toBeInTheDocument());

    editor.blur();
    expect(editor).not.toHaveFocus();

    // Two presses: the first lands on the only message there is to walk to, the
    // second finds nothing below it.
    await userEvent.keyboard("{Control>}{ArrowDown}{/Control}");
    await userEvent.keyboard("{Control>}{ArrowDown}{/Control}");

    expect(editor).toHaveFocus();
  });
});

describe("the settings file", () => {
  /// The file is the one thing the window and a text editor both write, so an
  /// edit made outside the window has to be taken up rather than saved over.
  it("takes up a settings file written by something else", async () => {
    routeInvoke("load_settings", () => stored({ theme: "dark" }));
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));

    routeInvoke("load_settings", () => stored({ theme: "light", inputCostPerMillion: 0.15 }));
    await act(async () => {
      watcher.handler?.();
    });

    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
  });

  /// Adopted, not written back: the file belongs to whoever edited it, and a
  /// window that saved on reload would be fighting the reader's editor.
  it("does not write the file back when it takes it up", async () => {
    routeInvoke("load_settings", () => stored({ theme: "dark" }));
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    invoke.mockClear();

    routeInvoke("load_settings", () => stored({ theme: "light" }));
    await act(async () => {
      watcher.handler?.();
    });
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));

    expect(invoke.mock.calls.filter(([command]) => command === "save_settings")).toEqual([]);
  });
});

describe("choosing the service", () => {
  beforeEach(() => {
    routeInvoke("start_opencode", () => "opencode-1");
    routeInvoke("send_opencode_line", () => null);
    routeInvoke("close_opencode", () => null);
    routeInvoke("suggest_files", () => []);
  });

  it("asks which service when the setting says ask", async () => {
    routeInvoke("load_settings", () => stored({ defaultBackend: "ask" }));
    render(<App />);

    expect(await screen.findByRole("heading", { name: "Which agent?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /OpenCode/ })).toBeInTheDocument();
  });

  it("starts the configured service without asking", async () => {
    routeInvoke("load_settings", () => stored({ defaultBackend: "opencode" }));
    render(<App />);

    expect(await screen.findByText("OPENCODE")).toBeInTheDocument();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("start_opencode", expect.anything()));
  });

  it("asks for confirmation before switching services", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: /Service: Claude Code/ }));
    await user.click(screen.getByRole("menuitemradio", { name: /OpenCode/ }));
    expect(screen.getByRole("dialog", { name: "Switch to OpenCode?" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Switch to OpenCode" }));
    expect(await screen.findByText("OPENCODE")).toBeInTheDocument();
  });

  it("offers the five most recent sessions and opens one on click", async () => {
    const user = userEvent.setup();
    routeInvoke("list_sessions", () =>
      Array.from({ length: 6 }, (_, index) => ({
        id: `s${index}`,
        modified: 6 - index,
        bytes: 1,
        preview: `Prompt ${index}`,
        title: `session-${index}`,
      })),
    );
    render(<App />);

    expect(await screen.findByText("session-0")).toBeInTheDocument();
    expect(screen.queryByText("session-5")).toBeNull();

    await user.click(screen.getByText("session-0"));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "start_claude",
        expect.objectContaining({ resume: "s0" }),
      ),
    );
  });

  it("opens a recent session with Alt+1", async () => {
    routeInvoke("list_sessions", () => [
      { id: "s0", modified: 1, bytes: 1, preview: "First", title: "first-session" },
    ]);
    render(<App />);
    await screen.findByText("first-session");

    fireEvent.keyDown(document, { key: "1", altKey: true });
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "start_claude",
        expect.objectContaining({ resume: "s0" }),
      ),
    );
  });

  it("focuses the composer after a service is chosen from the picker", async () => {
    routeInvoke("load_settings", () => stored({ defaultBackend: "ask" }));
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: /OpenCode/ }));

    const content = await waitFor(() => {
      const field = document.querySelector(".cm-content");
      if (!(field instanceof HTMLElement)) throw new Error("the composer did not mount");
      return field;
    });

    await waitFor(() => expect(document.activeElement).toBe(content));
  });

  it("keeps the composer writable on the blank new-session page", async () => {
    routeInvoke("load_settings", () => stored({ defaultBackend: "opencode" }));
    render(<App />);

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("start_opencode", expect.anything()));

    const initialize = await waitForAcp("initialize");
    answerAcp({
      id: initialize.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {}, resume: {} },
        },
      },
    });
    const listed = await waitForAcp("session/list");
    answerAcp({ id: listed.id, result: { sessions: [] } });

    expect(acpLines().some((line) => line.method === "session/new")).toBe(false);

    const content = await waitFor(() => {
      const field = document.querySelector(".cm-content");
      if (!(field instanceof HTMLElement)) throw new Error("the composer did not mount");
      return field;
    });
    pasteInto(content, "hello");

    expect(composerText(content)).toContain("hello");
  });
});
