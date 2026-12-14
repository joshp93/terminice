import { describe, expect, it } from "vitest";
import { describeToolInput } from "./describeToolInput";

describe("describeToolInput", () => {
  it("shows a command as it was written", () => {
    expect(describeToolInput("Bash", { command: "pnpm test" })).toBe("pnpm test");
  });

  it("shows the file a read names", () => {
    expect(describeToolInput("Read", { file_path: "src/App.tsx" })).toBe("src/App.tsx");
  });

  it("shows the range a read asked for", () => {
    expect(describeToolInput("Read", { file_path: "src/App.tsx", offset: 20, limit: 40 })).toBe(
      "src/App.tsx\n\nfrom line 20, 40 lines",
    );
  });

  it("shows what a write will put in the file, with its own line breaks", () => {
    expect(
      describeToolInput("Write", {
        file_path: "src/app.ts",
        content: "const a = 1;\nconst b = 2;\n",
      }),
    ).toBe("src/app.ts\n\nconst a = 1;\nconst b = 2;\n");
  });

  it("shows both sides of an edit", () => {
    expect(
      describeToolInput("Edit", {
        file_path: "src/app.ts",
        old_string: "const a = 1;",
        new_string: "const a = 2;",
      }),
    ).toBe("src/app.ts\n\n--- old\nconst a = 1;\n\n--- new\nconst a = 2;");
  });

  it("reads the camelCase keys a service sends instead of Claude's", () => {
    expect(
      describeToolInput("Edit", {
        path: "src/app.ts",
        oldString: "const a = 1;",
        newString: "const a = 2;",
      }),
    ).toBe("src/app.ts\n\n--- old\nconst a = 1;\n\n--- new\nconst a = 2;");
    expect(describeToolInput("Read", { path: "src/App.tsx" })).toBe("src/App.tsx");
    expect(describeToolInput("Read", { filePath: "src/App.tsx" })).toBe("src/App.tsx");
    expect(describeToolInput("Write", { path: "src/app.ts", content: "const a = 1;" })).toBe(
      "src/app.ts\n\nconst a = 1;",
    );
    expect(describeToolInput("Write", { filePath: "src/app.ts", content: "const a = 1;" })).toBe(
      "src/app.ts\n\nconst a = 1;",
    );
    expect(
      describeToolInput("Edit", {
        filePath: "src/app.ts",
        oldString: "const a = 1;",
        newString: "const a = 2;",
      }),
    ).toBe("src/app.ts\n\n--- old\nconst a = 1;\n\n--- new\nconst a = 2;");
  });

  it("shows a search pattern and the path it is limited to", () => {
    expect(describeToolInput("Grep", { pattern: "TODO", path: "src" })).toBe("TODO\n\nin src");
  });

  it("shows a todo list one item per line", () => {
    expect(
      describeToolInput("TodoWrite", {
        todos: [
          { content: "Read the parser", status: "completed" },
          { content: "Fix the parser", status: "in_progress" },
        ],
      }),
    ).toBe("- [completed] Read the parser\n- [in_progress] Fix the parser");
  });

  it("shows an unknown tool's fields rather than their JSON encoding", () => {
    expect(describeToolInput("SomeMcpTool", { query: "find\nthe\nthing", limit: 5 })).toBe(
      "query: find\nthe\nthing\nlimit: 5",
    );
  });

  it("keeps an empty input as an empty object", () => {
    expect(describeToolInput("Bash", {})).toBe("{}");
  });
});
