import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { applyAcpUpdate } from "../lib/openCodeProtocol";
import { MAX_CARD_OUTPUT, MAX_PREVIEW_LINE } from "../lib/outputLimits";
import type { HookNote } from "../lib/toolResults";
import { createChatState } from "../types";
import { ExpansionProvider } from "./ExpansionContext";
import { ToolCard, type ToolCardProps } from "./ToolCard";

function Harness(props: Omit<ToolCardProps, "id">) {
  const [open, setOpen] = useState(false);

  return (
    <ExpansionProvider value={{ isOpen: () => open, toggle: () => setOpen((current) => !current) }}>
      <ToolCard id="tool-1" {...props} />
    </ExpansionProvider>
  );
}

const base: Omit<ToolCardProps, "id"> = {
  name: "Bash",
  description: "",
  detail: "ls -la",
  input: '{"command":"ls -la"}',
  filePath: null,
  result: "",
  status: "ok",
  hooks: [],
};

const hook = (overrides: Partial<HookNote>): HookNote => ({
  hookId: "hook-1",
  name: "PreToolUse:Bash",
  event: "PreToolUse",
  outcome: "allow",
  exitCode: 0,
  output: "",
  ...overrides,
});

const summary = (): HTMLElement => {
  const button = document.querySelector(".tool-summary");
  if (!(button instanceof HTMLElement)) throw new Error("the card has no summary");
  return button;
};

const numberedLines = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

describe("ToolCard", () => {
  it("shows the tool name and its one-line detail", () => {
    render(<Harness {...base} />);
    expect(summary()).toHaveTextContent("Bash");
    expect(summary()).toHaveTextContent("ls -la");
  });

  /// An edit's patch is hunks alone — the CLI's `structuredPatch` has no `+++`
  /// line — so the file the language comes from is the one the call named. Here
  /// the preview (which is drawn before anything is expanded) is checked.
  it("draws a patch in the language its call names", () => {
    render(
      <Harness
        {...base}
        name="Edit"
        detail="App.tsx"
        input=""
        filePath={"D:\\apps\\terminice\\src\\App.tsx"}
        result={"@@ -1,1 +1,1 @@\n-const a = 1;\n+const b = 1;"}
      />,
    );

    expect(document.querySelector(".tool-preview .hljs-keyword")).toHaveTextContent("const");
  });

  /// The shape OpenCode's ACP reports for an edit: the tool is named `edit`, its
  /// title repeats the name, the file is a `path`, and the patch is under
  /// `rawOutput.metadata.files` rather than in the content blocks.
  it("draws an OpenCode edit as Edit with its file, and its patch as a diff", () => {
    const file = "C:\\work\\src\\app.ts";
    let state = applyAcpUpdate(createChatState(), {
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      name: "edit",
      title: "edit",
      kind: "edit",
      status: "pending",
      rawInput: {},
    });
    state = applyAcpUpdate(state, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      status: "in_progress",
      locations: [{ path: file }],
      rawInput: { path: file, oldString: "const a = 1;", newString: "const a = 2;" },
    });
    state = applyAcpUpdate(state, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      status: "completed",
      rawOutput: {
        metadata: {
          files: [{ patch: "--- app.ts\n+++ app.ts\n@@ -1 +1 @@\n-const a = 1;\n+const a = 2;\n" }],
        },
      },
    });

    const entry = state.entries.find((item) => item.role === "tool");
    if (entry?.role !== "tool") throw new Error("the edit produced no tool entry");

    render(
      <Harness
        {...base}
        name={entry.name}
        description={entry.description}
        detail={entry.detail}
        input={entry.input}
        filePath={entry.filePath}
        result={entry.result}
        status={entry.status}
      />,
    );

    expect(summary().querySelector(".tool-name")).toHaveTextContent("Edit");
    expect(summary().querySelector(".tool-title")).toHaveTextContent(file);
    expect(document.querySelector(".tool-preview .diff")).not.toBeNull();
    expect(document.querySelector(".tool-preview .hljs-keyword")).toHaveTextContent("const");
  });

  it("uses a description as the title, with the input underneath it", () => {
    render(
      <Harness {...base} name="PowerShell" description="Sign in to AWS" detail="aws sso login" />,
    );

    expect(summary()).toHaveTextContent("Sign in to AWS");
    expect(summary()).toHaveTextContent("aws sso login");
    expect(summary()).toHaveTextContent("PowerShell");
  });

  it("puts the tool's own name before the title, as it always has", () => {
    render(
      <Harness {...base} name="PowerShell" description="Sign in to AWS" detail="aws sso login" />,
    );

    expect(summary().textContent?.startsWith("PowerShell")).toBe(true);
  });

  it("shows the input as the title when there is no description", () => {
    render(<Harness {...base} name="PowerShell" detail="Get-ChildItem" />);

    expect(summary()).toHaveTextContent("Get-ChildItem");
    expect(summary()).toHaveTextContent("PowerShell");
  });

  it("omits the detail when there is none", () => {
    render(<Harness {...base} detail="" />);
    expect(summary()).toHaveTextContent("Bash");
    expect(screen.queryByText("ls -la")).toBeNull();
  });

  it("marks a running call on the status dot", () => {
    const { container } = render(<Harness {...base} status="running" />);
    expect(container.querySelector(".tool-status.running")).not.toBeNull();
  });

  it("shows how long a running call has been going", () => {
    render(<Harness {...base} status="running" elapsedSeconds={65} />);
    expect(summary()).toHaveTextContent("1m 05s");
  });

  it("stops showing the heartbeat once the call is over", () => {
    render(<Harness {...base} status="ok" elapsedSeconds={65} />);
    expect(summary()).not.toHaveTextContent("1m 05s");
  });

  it("marks a successful call on the status dot", () => {
    const { container } = render(<Harness {...base} status="ok" />);
    expect(container.querySelector(".tool-status.ok")).not.toBeNull();
  });

  it("marks a failed call on the status dot", () => {
    const { container } = render(<Harness {...base} status="error" />);
    expect(container.querySelector(".tool-status.error")).not.toBeNull();
  });

  it("previews only the first fifteen lines of a result", () => {
    render(<Harness {...base} result={numberedLines(20)} />);
    const preview = screen.getByRole("button", { name: "Expand Bash output" });
    expect(preview).toHaveTextContent("line 15");
    expect(preview).not.toHaveTextContent("line 16");
    expect(preview).toHaveTextContent("…");
  });

  it("counts the hidden lines in the disclosure", () => {
    render(<Harness {...base} result={numberedLines(20)} />);
    expect(summary()).toHaveTextContent("show 5 more");
  });

  it("offers a plain show when there is nothing hidden", () => {
    render(<Harness {...base} result="short" />);
    expect(summary()).toHaveTextContent("show");
    expect(summary()).not.toHaveTextContent("more");
  });

  it("marks the error preview as failed", () => {
    render(<Harness {...base} status="error" result={numberedLines(4)} />);
    expect(screen.getByRole("button", { name: "Expand Bash output" })).toHaveClass("failed");
  });

  it("reveals the exact input and the whole output when opened", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness {...base} result={numberedLines(5)} />);

    await user.click(summary());

    expect(container.querySelector(".tool-card.open")).not.toBeNull();
    expect(screen.getByText("Input")).toBeInTheDocument();
    expect(screen.getByText("Output")).toBeInTheDocument();
    expect(container.querySelector(".tool-body code")).toHaveTextContent('{"command":"ls -la"}');
    expect(container.querySelector(".tool-body")).toHaveTextContent(/line 5/);
    expect(summary()).toHaveTextContent("hide");
  });

  it("marks a failed output block when expanded", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness {...base} status="error" result="it broke" />);

    await user.click(summary());

    expect(container.querySelector(".tool-body pre.failed")).toHaveTextContent("it broke");
  });

  it("drops the collapsed preview once open", async () => {
    const user = userEvent.setup();
    render(<Harness {...base} result={numberedLines(5)} />);

    await user.click(summary());

    expect(screen.queryByRole("button", { name: "Expand Bash output" })).toBeNull();
  });

  it("highlights a command as shell", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness {...base} input="if true; then echo hi; fi" result="" />);

    await user.click(summary());

    expect(container.querySelector(".tool-body .hljs-keyword")).toHaveTextContent("if");
  });

  it("highlights a PowerShell command as PowerShell", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <Harness
        {...base}
        name="PowerShell"
        detail="Get-ChildItem"
        input="Get-ChildItem -Path ."
        result=""
      />,
    );

    await user.click(summary());

    expect(container.querySelector(".tool-body .hljs-built_in")).toHaveTextContent("Get-ChildItem");
  });

  it("highlights the content a write names in its file's language", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <Harness
        {...base}
        name="Write"
        detail="app.ts"
        input="const a = 1;"
        filePath="src/app.ts"
        result="done"
      />,
    );

    await user.click(summary());

    expect(container.querySelector(".tool-body .hljs-keyword")).toHaveTextContent("const");
  });

  it("highlights the file a read returned", () => {
    const { container } = render(
      <Harness
        {...base}
        name="Read"
        detail="app.ts"
        input="src/app.ts"
        filePath="src/app.ts"
        result="const a = 1;"
      />,
    );

    expect(container.querySelector(".tool-preview .hljs-keyword")).toHaveTextContent("const");
  });

  it("draws an input plain when there is no language to draw it in", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <Harness {...base} name="SomeMcpTool" input="const a = 1;" result="done" />,
    );

    await user.click(summary());

    expect(container.querySelector(".tool-body .hljs-keyword")).toBeNull();
  });

  it("shows a chip for every hook that ran around the call", () => {
    render(
      <Harness
        {...base}
        hooks={[
          hook({ hookId: "h1", name: "PreToolUse:Bash" }),
          hook({ hookId: "h2", name: "PostToolUse:Bash" }),
        ]}
      />,
    );
    expect(screen.getByText("PreToolUse:Bash")).toBeInTheDocument();
    expect(screen.getByText("PostToolUse:Bash")).toBeInTheDocument();
  });

  it("names the exit code on a failing hook chip", () => {
    const { container } = render(
      <Harness {...base} hooks={[hook({ name: "PreToolUse:Bash", exitCode: 2 })]} />,
    );
    expect(container.querySelector(".hook-chip.failed")).toHaveTextContent(
      "PreToolUse:Bash · exit 2",
    );
  });

  it("lists only the failing or talkative hooks in the expanded body", async () => {
    const user = userEvent.setup();
    render(
      <Harness
        {...base}
        hooks={[
          hook({
            hookId: "h1",
            name: "PreToolUse:Bash",
            exitCode: 2,
            outcome: "deny",
            output: "nope",
          }),
          hook({ hookId: "h2", name: "PostToolUse:Bash", exitCode: 0, output: "" }),
        ]}
      />,
    );

    await user.click(summary());

    expect(screen.getByText("Hooks")).toBeInTheDocument();
    expect(screen.getByText(/PreToolUse:Bash → deny/)).toBeInTheDocument();
    expect(screen.queryByText(/PostToolUse:Bash →/)).toBeNull();
  });

  it("disables the summary when there is no input or output to reveal", () => {
    render(<Harness {...base} input="" result="" />);
    expect(summary()).toBeDisabled();
    expect(summary()).not.toHaveTextContent("show");
  });

  it("cannot be opened while it has nothing to reveal", async () => {
    const user = userEvent.setup();
    render(<Harness {...base} input="" result="" />);

    await user.click(summary());

    expect(summary()).toHaveAttribute("aria-expanded", "false");
  });

  it("opens from the keyboard", async () => {
    const user = userEvent.setup();
    render(<Harness {...base} result={numberedLines(3)} />);

    await user.tab();
    expect(summary()).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(summary()).toHaveAttribute("aria-expanded", "true");
  });

  /// Fifteen long lines are still fifteen lines, so counting them is not enough
  /// to keep a collapsed card small: a tool that returned a minified document
  /// would otherwise lay the whole of it out behind the preview.
  it("shortens a line too long for the collapsed card", () => {
    render(<Harness {...base} result={`${"x".repeat(MAX_PREVIEW_LINE + 500)}TAIL`} />);

    const preview = screen.getByRole("button", { name: "Expand Bash output" });

    expect(preview).toHaveTextContent(`${"x".repeat(MAX_PREVIEW_LINE)}…`);
    expect(preview).not.toHaveTextContent("TAIL");
  });

  it("still counts lines when it shortens them", () => {
    render(
      <Harness {...base} result={`${"x".repeat(MAX_PREVIEW_LINE + 500)}\n${numberedLines(15)}`} />,
    );

    expect(summary()).toHaveTextContent("show 1 more");
  });

  it("caps the output it renders once opened", async () => {
    const user = userEvent.setup();
    render(<Harness {...base} result={`${"x".repeat(MAX_CARD_OUTPUT)}TAIL`} />);

    await user.click(summary());

    expect(
      screen.getByText(new RegExp(`output truncated at ${MAX_CARD_OUTPUT} characters`)),
    ).toBeInTheDocument();
    expect(screen.queryByText(/TAIL/)).toBeNull();
  });
});

describe("a tool that changed a file", () => {
  const edit: Omit<ToolCardProps, "id"> = {
    ...base,
    name: "Edit",
    detail: "src/app.ts",
    input: "",
    result: "@@ -1,3 +1,3 @@\n kept\n-gone\n+arrived",
  };

  const editSummary = summary;

  it("draws the patch a line at a time in the preview", () => {
    const { container } = render(<Harness {...edit} />);

    expect(container.querySelector(".tool-preview.diff-host")).not.toBeNull();
    expect(container.querySelectorAll(".diff-line")).toHaveLength(4);
  });

  /// Each line carries what it is, which is what the tint is applied by.
  it("tints what was added and what was taken away", () => {
    const { container } = render(<Harness {...edit} />);

    expect(container.querySelector(".diff-line.addition")).toHaveTextContent("+arrived");
    expect(container.querySelector(".diff-line.removal")).toHaveTextContent("-gone");
  });

  it("draws the patch a line at a time once opened too", async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness {...edit} />);

    await user.click(editSummary());

    const body = container.querySelector(".tool-body");
    expect(body?.querySelectorAll(".diff-line")).toHaveLength(4);
    expect(body?.querySelector("pre")).toBeNull();
  });

  it("leaves a result that is not a patch alone", () => {
    const { container } = render(<Harness {...base} input="" result={"plain\noutput"} />);

    expect(container.querySelector(".diff")).toBeNull();
    expect(container.querySelector(".tool-preview pre")).not.toBeNull();
  });
});
