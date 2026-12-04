import { Fragment, useMemo } from "react";
import { highlightSide } from "../lib/highlightPatch";

/** Props for {@link HighlightedCode}. */
export type HighlightedCodeProps = {
  /** The text to draw. */
  text: string;
  /** The highlight.js language, or null to draw the text as it is. */
  language: string | null;
  /** Classes for the block, such as the one that marks a failed result. */
  className?: string;
};

/**
 * Draws text in a block, in the syntax of a language when one is named.
 *
 * The runs come from the same highlighter a fenced block in a message uses, so
 * a token is coloured the same wherever it appears. They are drawn as React
 * text rather than as highlighted HTML, so nothing in the text can become
 * markup.
 *
 * @param props - The text, its language and any classes for the block.
 * @returns The rendered block.
 */
export function HighlightedCode({ text, language, className }: HighlightedCodeProps) {
  const lines = useMemo(() => highlightSide(text.split("\n"), language), [text, language]);

  return (
    <pre className={className}>
      <code>
        {lines.map((segments, line) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a line of text is identified by where it sits in the block.
          <Fragment key={line}>
            {segments.map((segment, index) =>
              segment.className ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: a run is identified by where it sits in its line.
                <span key={index} className={segment.className}>
                  {segment.text}
                </span>
              ) : (
                segment.text
              ),
            )}
            {line < lines.length - 1 ? "\n" : null}
          </Fragment>
        ))}
      </code>
    </pre>
  );
}
