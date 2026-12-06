import logo from "../../assets/logo/terminice-logo.png";
import type { SessionSummary } from "../lib/sessions";

/** Props for {@link EmptyChat}. */
export type EmptyChatProps = {
  /** The most recent sessions, newest first. */
  recent?: SessionSummary[];
  /** Opens one of the recent sessions. */
  onResume?: (id: string) => void;
  /** Whether this backend can reopen a past session. */
  canResume?: boolean;
};

/**
 * Formats a session's last write time for the recent list.
 *
 * @param millis - Milliseconds since the epoch.
 * @returns A short local date and time, or an empty string when unknown.
 */
function formatTime(millis: number): string {
  if (!millis) return "";
  return new Date(millis).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Renders the placeholder shown before anything has been said.
 *
 * Under the caption it offers the five most recent sessions, each with the key
 * that opens it from the keyboard. The list is a convenience rather than the
 * only way in; `/resume` still has the full history.
 *
 * @param props - The recent sessions and the handler that opens one.
 * @returns The rendered placeholder.
 */
export function EmptyChat({ recent = [], onResume, canResume = true }: EmptyChatProps) {
  const shown = canResume ? recent.slice(0, 5) : [];

  return (
    <div className="chat-empty">
      <img className="chat-empty-logo" src={logo} alt="" draggable={false} aria-hidden="true" />
      <p className="chat-empty-caption">Do you like my nice green jacket?</p>
      {shown.length > 0 && (
        <section className="recent-sessions" aria-label="Recent sessions">
          <p className="recent-title">Recent sessions</p>
          <div className="recent-list">
            {shown.map((session, index) => (
              <button
                key={session.id}
                type="button"
                className="recent-session"
                onClick={() => onResume?.(session.id)}
                title={session.title || session.preview || session.id}
              >
                <span className="recent-key">Alt+{index + 1}</span>
                <span className="recent-name">
                  {session.title || session.preview || session.id.slice(0, 8)}
                </span>
                {session.modified > 0 && (
                  <span className="recent-time">{formatTime(session.modified)}</span>
                )}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
