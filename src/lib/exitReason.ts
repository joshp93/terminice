import { stripAnsi } from "./stripAnsi";

/** The most stderr lines kept for the message. */
const TAIL_LINES = 3;

/** The most characters of stderr kept for the message. */
const TAIL_LIMIT = 600;

/**
 * Explains a non-zero OpenCode exit, with the last thing it said on stderr.
 *
 * A process that refuses to start says why on stderr and then exits, so the exit
 * code on its own sends the reader looking in the wrong place. The last few
 * lines are kept, because a CLI tends to end a failure with its cause.
 *
 * @param code - The exit code the process ended with.
 * @param stderr - The lines it wrote to stderr, oldest first.
 * @returns The message shown in the transcript.
 */
export function exitReason(code: number, stderr: readonly string[]): string {
  const said = stderr
    .map((line) => stripAnsi(line).trim())
    .filter((line) => line.length > 0)
    .slice(-TAIL_LINES)
    .join("\n")
    .slice(0, TAIL_LIMIT);

  const closing = `OpenCode exited with code ${code}.`;
  return said.length > 0 ? `${closing}\n\n${said}` : closing;
}
