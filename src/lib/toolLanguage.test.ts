import { describe, expect, it } from "vitest";
import { languageForToolInput, languageForToolResult } from "./toolLanguage";

describe("languageForToolInput", () => {
  it("draws a command as shell", () => {
    expect(languageForToolInput("Bash", null)).toBe("bash");
  });

  it("draws a PowerShell command as PowerShell", () => {
    expect(languageForToolInput("PowerShell", null)).toBe("powershell");
  });

  it("draws a file tool's input in the file's language", () => {
    expect(languageForToolInput("Write", "src/app.ts")).toBe("typescript");
    expect(languageForToolInput("Edit", "src/main.py")).toBe("python");
  });

  it("draws a tool that carries no code plain", () => {
    expect(languageForToolInput("WebFetch", null)).toBeNull();
    expect(languageForToolInput("Grep", null)).toBeNull();
  });
});

describe("languageForToolResult", () => {
  it("draws the file a read returned in its own language", () => {
    expect(languageForToolResult("Read", "src/app.ts")).toBe("typescript");
  });

  it("draws a report about a call plain, even when the call named a file", () => {
    expect(languageForToolResult("Write", "src/app.ts")).toBeNull();
    expect(languageForToolResult("Edit", "src/app.ts")).toBeNull();
  });
});
