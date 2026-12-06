import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AgentSwitcher } from "./AgentSwitcher";

describe("AgentSwitcher", () => {
  it("names the active service", () => {
    render(<AgentSwitcher backend="claude" onChoose={() => undefined} />);

    expect(screen.getByRole("button", { name: /Service: Claude Code/ })).toHaveTextContent(
      "CLAUDE",
    );
  });

  it("lists both services when opened", async () => {
    const user = userEvent.setup();
    render(<AgentSwitcher backend="claude" onChoose={() => undefined} />);

    await user.click(screen.getByRole("button", { name: /Service: Claude Code/ }));

    expect(screen.getByRole("menuitemradio", { name: /Claude Code/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: /OpenCode/ })).toBeInTheDocument();
  });

  it("does not ask to switch to the service already in use", async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    render(<AgentSwitcher backend="claude" onChoose={onChoose} />);

    await user.click(screen.getByRole("button", { name: /Service: Claude Code/ }));
    await user.click(screen.getByRole("menuitemradio", { name: /Claude Code/ }));

    expect(onChoose).not.toHaveBeenCalled();
  });

  it("reports the other service", async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    render(<AgentSwitcher backend="claude" onChoose={onChoose} />);

    await user.click(screen.getByRole("button", { name: /Service: Claude Code/ }));
    await user.click(screen.getByRole("menuitemradio", { name: /OpenCode/ }));

    expect(onChoose).toHaveBeenCalledWith("opencode");
  });

  it("closes the list on Escape", async () => {
    const user = userEvent.setup();
    render(<AgentSwitcher backend="opencode" onChoose={() => undefined} />);

    await user.click(screen.getByRole("button", { name: /Service: OpenCode/ }));
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("menu")).toBeNull();
  });
});
