import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BackendPicker } from "./BackendPicker";

describe("BackendPicker", () => {
  it("offers both services", () => {
    render(<BackendPicker defaultBackend="ask" onSelect={() => undefined} />);

    expect(screen.getByRole("button", { name: /Claude Code/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /OpenCode/ })).toBeInTheDocument();
  });

  it("marks the configured default", () => {
    render(<BackendPicker defaultBackend="opencode" onSelect={() => undefined} />);

    expect(screen.getByText("Default")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /OpenCode/ })).toHaveTextContent("Default");
  });

  it("reports the chosen service", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<BackendPicker defaultBackend="ask" onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: /OpenCode/ }));

    expect(onSelect).toHaveBeenCalledWith("opencode");
  });
});
