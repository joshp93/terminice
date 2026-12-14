import { asArray, asNumber, asRecord, asText, type Json, prettyJson } from "./json";

/**
 * Joins the parts of an input that are worth showing, omitting the empty ones.
 *
 * @param sections - The parts to join.
 * @returns The parts separated by a blank line.
 */
function joinSections(...sections: string[]): string {
  return sections.filter((section) => section.length > 0).join("\n\n");
}

/**
 * Renders the fields of an input one per line.
 *
 * String values are written as they are, so text a call carries keeps its own
 * line breaks instead of being escaped; anything else is indented JSON.
 *
 * @param record - The tool input.
 * @returns The fields as readable text.
 */
function describeFields(record: Json): string {
  const lines = Object.entries(record).map(([key, value]) =>
    typeof value === "string" ? `${key}: ${value}` : `${key}: ${prettyJson(value)}`,
  );
  return lines.length > 0 ? lines.join("\n") : prettyJson(record);
}

/**
 * Renders an edit's two sides beneath the file it changes.
 *
 * @param record - The edit's input.
 * @returns The file and the text that replaces the old text.
 */
function describeEdit(record: Json): string {
  const path = asText(record.file_path) || asText(record.filePath) || asText(record.path);
  const before = asText(record.old_string) || asText(record.oldString);
  const after = asText(record.new_string) || asText(record.newString);
  if (before.length === 0 && after.length === 0) return describeFields(record);
  return joinSections(path, `--- old\n${before}`, `--- new\n${after}`);
}

/**
 * Renders a todo list as lines a reader can scan.
 *
 * @param todos - The `todos` array of a `TodoWrite` call.
 * @returns One line per todo, or an empty string when there are none.
 */
function describeTodos(todos: unknown): string {
  return asArray(todos)
    .flatMap((entry): string[] => {
      const todo = asRecord(entry);
      const content = asText(todo?.content);
      if (content.length === 0) return [];
      return [`- [${asText(todo?.status) || "pending"}] ${content}`];
    })
    .join("\n");
}

/**
 * Renders a tool call's input for display.
 *
 * The tools that carry content show that content — a written file's text, an
 * edit's two sides, a command, a todo list — rather than the JSON encoding of
 * it. Everything else is shown as one field per line, falling back to JSON.
 *
 * @param name - The tool name reported by Claude.
 * @param input - The tool input payload.
 * @returns The input as text.
 */
export function describeToolInput(name: string, input: unknown): string {
  const record = asRecord(input);
  if (!record) return typeof input === "string" ? input : prettyJson(input ?? {});

  switch (name) {
    case "Bash":
    case "PowerShell":
      return asText(record.command) || describeFields(record);
    case "Read": {
      const path =
        asText(record.file_path) ||
        asText(record.filePath) ||
        asText(record.notebook_path) ||
        asText(record.path);
      const offset = asNumber(record.offset);
      const limit = asNumber(record.limit);
      const range =
        offset === null ? "" : `from line ${offset}${limit === null ? "" : `, ${limit} lines`}`;
      return joinSections(path, range) || describeFields(record);
    }
    case "Write":
      return (
        joinSections(
          asText(record.file_path) || asText(record.filePath) || asText(record.path),
          asText(record.content),
        ) || describeFields(record)
      );
    case "Edit":
      return describeEdit(record);
    case "NotebookEdit":
      return (
        joinSections(
          asText(record.notebook_path) || asText(record.filePath),
          asText(record.new_source),
        ) || describeFields(record)
      );
    case "Glob":
    case "Grep": {
      const path = asText(record.path);
      return (
        joinSections(asText(record.pattern), path.length > 0 ? `in ${path}` : "") ||
        describeFields(record)
      );
    }
    case "WebFetch":
      return joinSections(asText(record.url), asText(record.prompt)) || describeFields(record);
    case "WebSearch":
      return asText(record.query) || describeFields(record);
    case "Task":
    case "Agent":
      return (
        joinSections(asText(record.description), asText(record.prompt)) || describeFields(record)
      );
    case "TodoWrite":
      return describeTodos(record.todos) || describeFields(record);
    default:
      return describeFields(record);
  }
}
