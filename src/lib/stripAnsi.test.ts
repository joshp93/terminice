import { describe, expect, it } from "vitest";
import { stripAnsi } from "./stripAnsi";

describe("stripAnsi", () => {
  it("removes the colouring a CLI writes around an error", () => {
    expect(stripAnsi("\u001B[91m\u001B[1mError: \u001B[0mthe configuration is invalid")).toBe(
      "Error: the configuration is invalid",
    );
  });

  it("leaves text that carries no escapes alone", () => {
    expect(stripAnsi("plain text")).toBe("plain text");
  });
});
