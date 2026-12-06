/** The character that starts a terminal escape sequence. */
const ESCAPE = String.fromCharCode(27);

/** Matches the escape sequences a terminal uses to colour and place text. */
const ANSI_ESCAPE = new RegExp(`${ESCAPE}\\[[0-?]*[ -/]*[@-~]`, "g");

/**
 * Removes the terminal escape sequences from a line of output.
 *
 * @param text - The text to read.
 * @returns The text without its colouring and cursor moves.
 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE, "");
}
