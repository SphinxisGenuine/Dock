import { describe, expect, it } from "vitest";
import { clampFontSize, fitTextBox, layoutForRender, layoutText } from "../src/canvas/textLayout";

const base = { fontSize: 20, fontFamily: "sans" as const, width: 0 };

describe("text layout", () => {
  it("auto-width boxes grow with the longest line and never wrap", () => {
    const short = fitTextBox({ ...base, text: "hi" });
    const long = fitTextBox({ ...base, text: "hi there, a much longer line" });
    expect(long.width).toBeGreaterThan(short.width);
    expect(long.height).toBe(short.height);
    expect(layoutForRender({ ...base, text: "hi there, a much longer line", width: long.width }).lines).toHaveLength(1);
  });

  it("fixed-width boxes keep their width and wrap, growing in height", () => {
    const text = "one two three four five six seven eight nine ten";
    const box = fitTextBox({ ...base, text, width: 120, fixedWidth: true });
    expect(box.width).toBe(120);
    expect(layoutText({ ...base, text, width: 120 }, 120).lines.length).toBeGreaterThan(1);
    expect(box.height).toBeGreaterThan(fitTextBox({ ...base, text: "one" }).height);
  });

  it("breaks a word longer than the box", () => {
    const lines = layoutText({ ...base, text: "x".repeat(60), width: 100 }, 100).lines;
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join("")).toBe("x".repeat(60));
  });

  it("clamps scaled font sizes", () => {
    expect(clampFontSize(2)).toBe(8);
    expect(clampFontSize(999)).toBe(200);
    expect(clampFontSize(17.3)).toBe(17.5);
  });
});
