import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";

describe("ConfirmDialog", () => {
  it("asks the question and confirms it", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog
        title="Switch to OpenCode?"
        message="This starts a new session."
        confirmLabel="Switch to OpenCode"
        onConfirm={onConfirm}
        onCancel={() => undefined}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Switch to OpenCode?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Switch to OpenCode" }));

    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("cancels with its own button", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        title="Switch?"
        message="This starts a new session."
        confirmLabel="Switch"
        onConfirm={() => undefined}
        onCancel={onCancel}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("cancels on Escape", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        title="Switch?"
        message="This starts a new session."
        confirmLabel="Switch"
        onConfirm={() => undefined}
        onCancel={onCancel}
      />,
    );

    await user.keyboard("{Escape}");

    expect(onCancel).toHaveBeenCalledOnce();
  });
});
