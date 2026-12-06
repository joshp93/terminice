import type { Prompt, PromptResolution } from "../lib/dialogModels";
import type { SessionSummary } from "../lib/sessions";
import type { ChatState } from "../types";

/** The service a session is driven through. */
export type AgentBackend = "claude" | "opencode";

/**
 * What the active backend can do.
 *
 * The UI reads these rather than the backend name, so a feature that OpenCode
 * does not expose is hidden instead of being shown as a control that does
 * nothing.
 */
export type AgentCapabilities = {
  /** Fast mode is a Claude Code feature. */
  fastMode: boolean;
  /** Pre/post-tool hook events are only reported by Claude Code. */
  hooks: boolean;
  /** Predicted next prompts are only reported by Claude Code. */
  promptSuggestions: boolean;
  /** A permission/agent mode can be changed from the header. */
  permissionModes: boolean;
  /** The `@` menu can ask the backend for matching files. */
  fileSuggestions: boolean;
  /** MCP servers can be listed and refreshed. */
  mcp: boolean;
  /** Plugins and skills can be listed. */
  plugins: boolean;
  /** A plan can be approved or rejected as a decision. */
  planApproval: boolean;
  /** Past sessions can be listed and resumed. */
  resume: boolean;
  /** Child sessions are shown as subagent cards. */
  subagents: boolean;
};

/** The session API both backends implement, and the UI consumes. */
export type AgentSession = {
  state: ChatState;
  status: string;
  /** The prompt the backend is waiting on, if any. */
  prompt: Prompt | null;
  /** Past sessions for the resume menu. */
  resumable: SessionSummary[];
  /** The five most recent sessions, for the empty-chat list. */
  recent: SessionSummary[];
  /** What this backend supports. */
  capabilities: AgentCapabilities;
  backend: AgentBackend;
  /** The name shown in the title bar. */
  label: string;
  send: (text: string) => void;
  /** Takes a message back out of the queue, before it has run. */
  unqueue: (id: string) => void;
  runShell: (command: string) => void;
  stopShell: (id: string) => void;
  interrupt: () => void;
  resolve: (resolution: PromptResolution) => void;
  setPermissionMode: (mode: string) => void;
  setModel: (value: string) => void;
  cyclePermissionMode: () => void;
  refreshSessions: () => void;
  refreshMcp: () => void;
  startNew: () => void;
  resume: (id: string) => void;
  notice: (text: string) => void;
  suggestFiles: (query: string) => Promise<string[]>;
};

/** Everything Claude Code can do. */
export const CLAUDE_CAPABILITIES: AgentCapabilities = {
  fastMode: true,
  hooks: true,
  promptSuggestions: true,
  permissionModes: true,
  fileSuggestions: true,
  mcp: true,
  plugins: true,
  planApproval: true,
  resume: true,
  subagents: true,
};

/** Everything OpenCode can do through ACP. */
export const OPENCODE_CAPABILITIES: AgentCapabilities = {
  fastMode: false,
  hooks: false,
  promptSuggestions: false,
  permissionModes: true,
  fileSuggestions: true,
  mcp: false,
  plugins: false,
  planApproval: false,
  resume: true,
  subagents: true,
};
