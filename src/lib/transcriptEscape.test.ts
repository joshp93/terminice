import { afterEach, describe, expect, it } from "vitest";
import { transcriptOwnsEscape } from "./transcriptEscape";

/** Puts an element in the document and answers with it. */
function place(className: string, tag = "div", parent: HTMLElement = document.body): HTMLElement {
  const element = document.createElement(tag);
  element.className = className;
  parent.append(element);
  return element;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("transcriptOwnsEscape", () => {
  it("claims a press from inside the transcript", () => {
    const pane = place("pane", "section");
    const tool = place("tool-summary", "button", pane);

    expect(transcriptOwnsEscape(tool)).toBe(true);
  });

  it("claims a press from the page when nothing has the keyboard", () => {
    expect(transcriptOwnsEscape(document.body)).toBe(true);
    expect(transcriptOwnsEscape(document.documentElement)).toBe(true);
    expect(transcriptOwnsEscape(document)).toBe(true);
  });

  it("leaves the composer's Escape to the composer", () => {
    const slot = place("composer-slot");
    const editor = place("cm-content", "div", slot);

    expect(transcriptOwnsEscape(editor)).toBe(false);
  });

  it("leaves the settings panel's Escape to the panel", () => {
    const settings = place("settings");
    const control = place("settings-open", "button", settings);

    expect(transcriptOwnsEscape(control)).toBe(false);
  });

  it("claims nothing for an event with no target", () => {
    expect(transcriptOwnsEscape(null)).toBe(false);
  });
});
