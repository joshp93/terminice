import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HighlightedCode } from "./HighlightedCode";

describe("HighlightedCode", () => {
  it("colours a token in the language it is given", () => {
    const { container } = render(<HighlightedCode text="const a = 1;" language="typescript" />);

    expect(container.querySelector(".hljs-keyword")).toHaveTextContent("const");
  });

  it("draws text as it is when no language is named", () => {
    const { container } = render(<HighlightedCode text="plain <text>" language={null} />);

    expect(container.querySelector("pre")).toHaveTextContent("plain <text>");
    expect(container.querySelector("code")?.textContent).toBe("plain <text>");
  });

  it("keeps the line breaks of the text", () => {
    const { container } = render(<HighlightedCode text={"one\ntwo"} language={null} />);

    expect(container.querySelector("code")?.textContent).toBe("one\ntwo");
  });

  it("does not turn text into markup", () => {
    const { container } = render(<HighlightedCode text={'<img src="x" />'} language="xml" />);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe('<img src="x" />');
  });
});
