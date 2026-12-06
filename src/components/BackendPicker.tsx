import type { AgentBackend } from "../hooks/agentSession";
import type { DefaultBackend } from "../types";

/** Props for {@link BackendPicker}. */
export type BackendPickerProps = {
  /** Which service the settings file names as the default. */
  defaultBackend: DefaultBackend;
  /** Called with the service the reader chose. */
  onSelect: (backend: AgentBackend) => void;
};

const OPTIONS: { value: AgentBackend; name: string; detail: string }[] = [
  {
    value: "claude",
    name: "Claude Code",
    detail: "Anthropic's CLI, driven over its stream-json protocol.",
  },
  {
    value: "opencode",
    name: "OpenCode",
    detail: "OpenCode's agent, driven over the Agent Client Protocol.",
  },
];

/**
 * Asks which service this window should drive.
 *
 * It is shown only when the startup setting is `ask`; a configured default
 * opens that service directly and the toolbar's switcher is the way to change
 * it later.
 *
 * @param props - The configured default and the selection handler.
 * @returns The rendered picker.
 */
export function BackendPicker({ defaultBackend, onSelect }: BackendPickerProps) {
  return (
    <div className="backend-picker">
      <fieldset className="backend-picker-card" aria-label="Choose an agent service">
        <h1 className="backend-picker-title">Which agent?</h1>
        <p className="backend-picker-subtitle">
          This window can drive either service. You can switch later from the title bar.
        </p>
        <div className="backend-options">
          {OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className="backend-option"
              onClick={() => onSelect(option.value)}
            >
              <span className="backend-option-name">{option.name}</span>
              <span className="backend-option-detail">{option.detail}</span>
              {defaultBackend === option.value && <span className="backend-default">Default</span>}
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}
