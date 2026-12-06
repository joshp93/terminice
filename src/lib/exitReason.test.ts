import { describe, expect, it } from "vitest";
import { exitReason } from "./exitReason";

describe("exitReason", () => {
  it("names the code when the process said nothing", () => {
    expect(exitReason(1, [])).toBe("OpenCode exited with code 1.");
  });

  it("keeps the last of what stderr said, without its colouring", () => {
    const reason = exitReason(1, [
      "\u001B[91m\u001B[1mError: \u001B[0mConfiguration is invalid",
      "Missing key mcp.servers.enabled",
      "",
    ]);

    expect(reason).toBe(
      "OpenCode exited with code 1.\n\nError: Configuration is invalid\nMissing key mcp.servers.enabled",
    );
  });

  it("keeps only the last three lines", () => {
    const reason = exitReason(2, ["one", "two", "three", "four"]);

    expect(reason).toContain("two\nthree\nfour");
    expect(reason).not.toContain("one");
  });
});
