import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../lib/sessions";
import { EmptyChat } from "./EmptyChat";

const RECENT: SessionSummary[] = [
  {
    id: "s1",
    modified: 4,
    bytes: 10,
    preview: "First prompt",
    title: "linear-fern",
    live: false,
  },
  {
    id: "s2",
    modified: 3,
    bytes: 10,
    preview: "Second prompt",
    title: "quiet-river",
    live: false,
  },
];

describe("EmptyChat", () => {
  it("renders the placeholder caption", () => {
    render(<EmptyChat />);
    expect(screen.getByText("Do you like my nice green jacket?")).toBeInTheDocument();
  });

  it("shows a decorative logo", () => {
    const { container } = render(<EmptyChat />);
    expect(container.querySelector(".chat-empty")).not.toBeNull();
    expect(container.querySelector(".chat-empty-logo")).not.toBeNull();
  });

  it("hides the logo from assistive technology", () => {
    const { container } = render(<EmptyChat />);
    const logo = container.querySelector(".chat-empty-logo");
    expect(logo).toHaveAttribute("alt", "");
    expect(logo).toHaveAttribute("aria-hidden", "true");
    expect(logo).toHaveAttribute("draggable", "false");
  });

  it("exposes no image to the accessibility tree", () => {
    render(<EmptyChat />);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("lists the recent sessions with their service names and keys", () => {
    render(<EmptyChat recent={RECENT} />);

    expect(screen.getByText("Recent sessions")).toBeInTheDocument();
    expect(screen.getByText("linear-fern")).toBeInTheDocument();
    expect(screen.getByText("quiet-river")).toBeInTheDocument();
    expect(screen.getByText("Alt+1")).toBeInTheDocument();
    expect(screen.getByText("Alt+2")).toBeInTheDocument();
  });

  it("opens a recent session when its row is clicked", async () => {
    const user = userEvent.setup();
    const onResume = vi.fn();
    render(<EmptyChat recent={RECENT} onResume={onResume} />);

    await user.click(screen.getByText("quiet-river"));

    expect(onResume).toHaveBeenCalledWith("s2");
  });

  it("shows no recent list when the backend cannot resume", () => {
    render(<EmptyChat recent={RECENT} canResume={false} />);
    expect(screen.queryByText("Recent sessions")).toBeNull();
  });
});
