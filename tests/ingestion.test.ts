import { describe, expect, it } from "vitest";
import { classifyText, computeCascadeOffsets, formatBytes } from "../src/canvas/ingestion";

describe("ingestion helpers", () => {
  it("classifies short single-line text vs multi-line/long notes", () => {
    expect(classifyText("Quick heading")).toBe("text");
    expect(classifyText("Line 1\nLine 2")).toBe("note");
    expect(classifyText("a".repeat(120))).toBe("note");
  });

  it("computes non-overlapping cascading grid positions for multi-item drops", () => {
    const pts = computeCascadeOffsets(5, { x: 100, y: 200 }, 300, 200, 20);
    expect(pts).toHaveLength(5);
    expect(pts[0]).toEqual({ x: 100, y: 200 });
    expect(pts[1]).toEqual({ x: 420, y: 200 });
    expect(pts[4]).toEqual({ x: 100, y: 420 });
  });

  it("formats byte sizes cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2.0 MB");
  });
});
