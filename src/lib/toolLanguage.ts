import { languageOfPath } from "./highlightPatch";

/** The tools whose input is the content of a file. */
const FILE_TOOLS = ["Read", "Write", "Edit", "NotebookEdit"];

/**
 * Reads the language a tool call's input is drawn in.
 *
 * A command is shell, and a file tool's input is the file it names. Everything
 * else is a report of parameters rather than code, so it is drawn plain.
 *
 * @param name - The tool that ran.
 * @param filePath - The file the call named, when it named one.
 * @returns The highlight.js language, or null when the input is not code.
 */
export function languageForToolInput(name: string, filePath: string | null): string | null {
  if (name === "Bash") return "bash";
  if (name === "PowerShell") return "powershell";
  return FILE_TOOLS.includes(name) ? languageOfPath(filePath) : null;
}

/**
 * Reads the language a tool call's result is drawn in.
 *
 * Only a read returns the content of a file. Every other result is a report
 * about what happened, which has no language of its own.
 *
 * @param name - The tool that ran.
 * @param filePath - The file the call named, when it named one.
 * @returns The highlight.js language, or null when the result is not code.
 */
export function languageForToolResult(name: string, filePath: string | null): string | null {
  return name === "Read" ? languageOfPath(filePath) : null;
}
