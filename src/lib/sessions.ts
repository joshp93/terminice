import { invoke } from "@tauri-apps/api/core";
import type { Json } from "./json";

/** A past session, as offered by the resume menu. */
export type SessionSummary = {
  id: string;
  /** Last write time, in milliseconds since the epoch. */
  modified: number;
  bytes: number;
  /** The first thing that was asked, for recognition. */
  preview: string;
  /** The service's own name for the session, when it has one. */
  title?: string;
  /** True when this session is still loaded and can be reattached to. */
  live: boolean;
};

/** One frame replayed from a stored transcript, shaped like a live one. */
export type ReplayFrame = Json;

/**
 * Lists past sessions for a working directory.
 *
 * @param cwd - The directory the sessions ran in.
 * @param limit - The most sessions to return.
 * @returns The sessions, newest first.
 */
export async function listSessions(cwd: string, limit: number): Promise<SessionSummary[]> {
  try {
    const sessions = await invoke<Omit<SessionSummary, "live">[]>("list_sessions", { cwd, limit });
    return sessions.map((session) => ({ ...session, live: false }));
  } catch {
    return [];
  }
}

/**
 * Reads a stored session as frames the chat can replay.
 *
 * The frames are the same shapes the live stream uses, so the transcript is
 * rebuilt by the same reducers — including its tool and subagent cards.
 *
 * @param cwd - The directory the session ran in.
 * @param id - The session id.
 * @param limit - The most recent prompts to include.
 * @returns The frames, oldest first.
 */
export async function readSessionReplay(
  cwd: string,
  id: string,
  limit: number,
): Promise<ReplayFrame[]> {
  try {
    return await invoke<ReplayFrame[]>("read_session_replay", { cwd, id, limit });
  } catch {
    return [];
  }
}

/**
 * Records that a session is waiting on a decision.
 *
 * Written as soon as the prompt arrives rather than when the session ends, so
 * that a crash or a hard close cannot lose it.
 *
 * @param sessionId - The session holding the prompt.
 * @param tool - The tool it is waiting to run.
 * @returns Nothing; a failure to record is swallowed.
 */
export function rememberInterrupted(sessionId: string, tool: string): void {
  if (sessionId.length === 0) return;
  void invoke("remember_interrupted", { sessionId, tool }).catch(() => undefined);
}

/**
 * Forgets that a session was waiting, once the decision has been made.
 *
 * @param sessionId - The session that was waiting.
 * @returns Nothing; a failure to record is swallowed.
 */
export function forgetInterrupted(sessionId: string): void {
  if (sessionId.length === 0) return;
  void invoke("forget_interrupted", { sessionId }).catch(() => undefined);
}

/**
 * Reads and clears what a session was waiting on, if anything.
 *
 * @param sessionId - The session to ask about.
 * @returns The tool it was waiting on, or null when there is no record.
 */
export async function takeInterrupted(sessionId: string): Promise<string | null> {
  try {
    return await invoke<string | null>("take_interrupted", { sessionId });
  } catch {
    return null;
  }
}
