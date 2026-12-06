import { useEffect, useRef, useState } from "react";
import type { AgentBackend } from "../hooks/agentSession";

/** Props for {@link AgentSwitcher}. */
export type AgentSwitcherProps = {
  /** The service this window is driving. */
  backend: AgentBackend;
  /** Called with the other service when the reader picks it. */
  onChoose: (backend: AgentBackend) => void;
};

const LABELS: Record<AgentBackend, string> = {
  claude: "CLAUDE",
  opencode: "OPENCODE",
};

const NAMES: Record<AgentBackend, string> = {
  claude: "Claude Code",
  opencode: "OpenCode",
};

/**
 * Names the service in the title bar and offers the other one.
 *
 * Choosing the service already in use only closes the menu; the application
 * asks for confirmation before a switch, because switching starts a new
 * session and leaves the current one behind.
 *
 * @param props - The current service and the choice handler.
 * @returns The rendered switcher.
 */
export function AgentSwitcher({ backend, onChoose }: AgentSwitcherProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="agent-switcher" ref={rootRef}>
      <button
        type="button"
        className="session-agent"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Service: ${NAMES[backend]}`}
        title="Switch service"
        onClick={() => setOpen((current) => !current)}
      >
        {LABELS[backend]}
        <span className="agent-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div className="agent-menu" role="menu" aria-label="Agent service">
          {(["claude", "opencode"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              aria-checked={value === backend}
              className={value === backend ? "agent-menu-item current" : "agent-menu-item"}
              onClick={() => {
                setOpen(false);
                if (value !== backend) onChoose(value);
              }}
            >
              <span className="agent-menu-name">{NAMES[value]}</span>
              <span className="agent-menu-detail">
                {value === backend ? "In use" : "Start a new session"}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
