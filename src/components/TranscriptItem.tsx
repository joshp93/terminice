import { memo } from "react";
import type { ChatEntry } from "../types";
import { ContextSummary } from "./ContextSummary";
import { MessageBubble } from "./MessageBubble";
import { OpenLogsButton } from "./OpenLogsButton";
import { ShellCard } from "./ShellCard";
import { SubagentCard } from "./SubagentCard";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolCard } from "./ToolCard";

/** Props for {@link TranscriptItem}. */
export type TranscriptItemProps = {
  entry: ChatEntry;
  /** Stops a local command that is still running. */
  onStopShell?: (id: string) => void;
};

/**
 * Renders one row of the transcript.
 *
 * Memoised because the pane re-renders for state that has nothing to do with
 * the rows: the reasoning-token counter ticks several hundred times a turn, and
 * a row that re-renders re-parses the Markdown inside it. An entry object is
 * only replaced when that entry actually changed, so the comparison almost
 * always bails.
 *
 * @param props - The entry to render.
 * @returns The rendered row.
 */
export const TranscriptItem = memo(function TranscriptItem({
  entry,
  onStopShell,
}: TranscriptItemProps) {
  switch (entry.role) {
    case "tool":
      return (
        <ToolCard
          id={entry.id}
          name={entry.name}
          description={entry.description}
          detail={entry.detail}
          input={entry.input}
          filePath={entry.filePath}
          result={entry.result}
          status={entry.status}
          hooks={entry.hooks}
          elapsedSeconds={entry.elapsedSeconds}
        />
      );
    case "subagent":
      return (
        <SubagentCard entry={entry}>
          {entry.entries.map((child) => (
            <TranscriptItem key={child.id} entry={child} />
          ))}
        </SubagentCard>
      );
    case "notice":
      return <div className="notice">{entry.text}</div>;
    case "summary":
      return <ContextSummary text={entry.text} />;
    case "thinking":
      return <ThinkingBlock id={entry.id} text={entry.text} />;
    case "shell":
      return (
        <ShellCard
          id={entry.id}
          command={entry.command}
          stdout={entry.stdout}
          stderr={entry.stderr}
          code={entry.code}
          running={entry.running}
          stopped={entry.stopped}
          onStop={onStopShell ? () => onStopShell(entry.id) : undefined}
        />
      );
    case "error":
      return (
        <div className="error-banner">
          <span className="error-text">{entry.text}</span>
          <OpenLogsButton />
        </div>
      );
    case "user":
      return (
        <div className="bubble user">
          <MessageBubble text={entry.text} preserveLineBreaks />
        </div>
      );
    default:
      return (
        <div className={`bubble ${entry.role}`}>
          <MessageBubble text={entry.text} preserveLineBreaks={false} />
        </div>
      );
  }
});
