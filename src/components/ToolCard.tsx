import { looksLikePatch } from "../lib/diffLines";
import { elapsedLabel } from "../lib/elapsedLabel";
import { capForCard, clipLine } from "../lib/outputLimits";
import { languageForToolInput, languageForToolResult } from "../lib/toolLanguage";
import type { HookNote } from "../lib/toolResults";
import { DiffView } from "./DiffView";
import { useExpansion } from "./ExpansionContext";
import { HighlightedCode } from "./HighlightedCode";

/** Props for {@link ToolCard}. */
export type ToolCardProps = {
  /** The entry's id, which is how the pane tracks which cards are open. */
  id: string;
  name: string;
  /** The description the call gave itself, when it gave one. */
  description: string;
  /** A one-line summary of the input. */
  detail: string;
  /** The full input, shown when expanded. */
  input: string;
  /** The file the call named, which is the language its content is drawn in. */
  filePath: string | null;
  /** The tool's output, shown when expanded. */
  result: string;
  status: "running" | "ok" | "error";
  /** Hooks that ran around this call, which may have changed what ran. */
  hooks: HookNote[];
  /** How long the CLI last said the call had been running. */
  elapsedSeconds?: number;
};

/** How many lines of output a collapsed card shows. */
const PREVIEW_LINES = 15;

/**
 * Takes the first lines of a result, and counts what is left.
 *
 * Each line is shortened as well as counted, so output written without line
 * breaks in it cannot fill the card by wrapping.
 *
 * @param text - The full result.
 * @param count - How many lines to keep.
 * @returns The lines to show and how many were held back.
 */
function previewOf(text: string, count: number): { lines: string[]; hidden: number } {
  const trimmed = text.replace(/\s+$/, "");
  if (trimmed.length === 0) return { lines: [], hidden: 0 };
  const lines = trimmed.split("\n");
  return {
    lines: lines.slice(0, count).map((line) => clipLine(line)),
    hidden: Math.max(0, lines.length - count),
  };
}

/**
 * Renders a tool call, collapsed to its summary and the start of its output.
 *
 * Collapsed, the command stays visible and so does the start of what the tool
 * printed, which is enough to read a run without opening anything. Expanding
 * reveals the exact input, the whole output and any hook that ran around it.
 *
 * @param props - The call and its result.
 * @returns The rendered tool card.
 */
export function ToolCard({
  id,
  name,
  description,
  detail,
  input,
  filePath,
  result,
  status,
  hooks,
  elapsedSeconds,
}: ToolCardProps) {
  const { isOpen, toggle } = useExpansion();
  const title = description.length > 0 ? description : detail;
  const subtitle =
    description.length > 0 && detail.length > 0 && detail !== description ? detail : "";
  const expandable = input.length > 0 || result.length > 0;
  const open = expandable && isOpen(id);
  const preview = previewOf(result, PREVIEW_LINES);
  const previewText = preview.lines.join("\n") + (preview.hidden > 0 ? "\n…" : "");
  const shownResult = open ? capForCard(result) : "";
  const patch = looksLikePatch(result);
  const inputLanguage = languageForToolInput(name, filePath);
  const resultLanguage = languageForToolResult(name, filePath);
  const notable = hooks.filter(
    (hook) => (hook.exitCode !== null && hook.exitCode !== 0) || hook.output.trim().length > 0,
  );

  return (
    <div className={open ? "tool-card open" : "tool-card"}>
      <button
        type="button"
        className="tool-summary"
        aria-expanded={open}
        disabled={!expandable}
        onClick={() => toggle(id)}
      >
        <span className={`tool-status ${status}`} aria-hidden="true" />
        <span className="tool-heading">
          <span className="tool-title-line">
            <span className="tool-name">{name}</span>
            {title.length > 0 && <span className="tool-title">{title}</span>}
          </span>
          {subtitle.length > 0 && <span className="tool-detail">{subtitle}</span>}
        </span>
        {status === "running" && elapsedSeconds !== undefined && (
          <span className="tool-elapsed">{elapsedLabel(elapsedSeconds)}</span>
        )}
        {expandable && (
          <span className="tool-disclosure">
            {open ? "hide" : preview.hidden > 0 ? `show ${preview.hidden} more` : "show"}
          </span>
        )}
      </button>

      {hooks.length > 0 && (
        <div className="tool-hooks">
          {hooks.map((hook) => (
            <span
              key={hook.hookId}
              className={
                hook.exitCode !== null && hook.exitCode !== 0 ? "hook-chip failed" : "hook-chip"
              }
              title={hook.output}
            >
              {hook.name}
              {hook.exitCode !== null && hook.exitCode !== 0 ? ` · exit ${hook.exitCode}` : ""}
            </span>
          ))}
        </div>
      )}

      {!open && preview.lines.length > 0 && (
        <button
          type="button"
          className={`tool-preview${status === "error" ? " failed" : ""}${patch ? " diff-host" : ""}`}
          aria-label={`Expand ${name} output`}
          onClick={() => toggle(id)}
        >
          {patch ? (
            <DiffView lines={preview.lines} hidden={preview.hidden} filePath={filePath} />
          ) : (
            <HighlightedCode text={previewText} language={resultLanguage} />
          )}
        </button>
      )}

      {open && (
        <div className="tool-body">
          {input.length > 0 && (
            <div className="tool-section">
              <span className="tool-section-title">Input</span>
              <HighlightedCode text={input} language={inputLanguage} />
            </div>
          )}
          {result.length > 0 && (
            <div className="tool-section">
              <span className="tool-section-title">Output</span>
              {patch ? (
                <DiffView lines={shownResult.split("\n")} filePath={filePath} />
              ) : (
                <HighlightedCode
                  text={shownResult}
                  language={resultLanguage}
                  className={status === "error" ? "failed" : undefined}
                />
              )}
            </div>
          )}
          {notable.length > 0 && (
            <div className="tool-section">
              <span className="tool-section-title">Hooks</span>
              {notable.map((hook) => (
                <pre key={hook.hookId}>
                  {`${hook.name} → ${hook.outcome}\n${hook.output}`.trim()}
                </pre>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
