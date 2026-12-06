import type { AgentBackend, AgentSession } from "./agentSession";
import { useClaudeChat } from "./useClaudeChat";
import { useOpenCodeChat } from "./useOpenCodeChat";

/**
 * Selects the session implementation for the chosen service.
 *
 * Both hooks are called unconditionally, because React requires it; each is
 * inert unless its backend is the chosen one. Switching therefore closes one
 * service's sessions through its effect cleanup and starts the other's.
 *
 * @param backend - The chosen service, or null while the picker is open.
 * @param cwd - The directory sessions run in.
 * @param nodeVersionManager - Whether a session may ask fnm or nvm for node.
 * @returns The active backend's session.
 */
export function useAgentChat(
  backend: AgentBackend | null,
  cwd: string | null,
  nodeVersionManager = true,
): AgentSession {
  const claude = useClaudeChat(cwd, nodeVersionManager, backend === "claude");
  const opencode = useOpenCodeChat(cwd, nodeVersionManager, backend === "opencode");
  return backend === "opencode" ? opencode : claude;
}
