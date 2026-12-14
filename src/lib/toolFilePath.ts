import { asRecord, asText } from "./json";

/** The input fields a tool names the file it works on with. */
const PATH_FIELDS = ["file_path", "filePath", "path", "notebook_path"];

/**
 * Reads the file a tool call worked on from its input.
 *
 * An edit's result is rendered from the CLI's `structuredPatch`, which carries
 * hunk headers and no `+++` line naming the file — so the path a diff is drawn
 * in the language of has to come from the call rather than from its output. The
 * card's input has already been rendered as text by then, so this reads the
 * call's raw payload rather than the text the card holds.
 *
 * @param input - The call's input as the CLI sent it.
 * @returns The path, or null when the call did not name one.
 */
export function toolFilePath(input: unknown): string | null {
  const record = asRecord(input);
  if (!record) return null;

  for (const field of PATH_FIELDS) {
    const value = asText(record[field]);
    if (value.length > 0) return value;
  }

  return null;
}
