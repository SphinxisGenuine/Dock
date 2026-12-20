import { describe, expect, it } from "vitest";
import { createEmptyCanvas } from "../shared/canvas";

describe("scaffold smoke test", () => {
  it("creates a valid empty v1 canvas document", () => {
    const doc = createEmptyCanvas("Test Board");
    expect(doc.schemaVersion).toBe(1);
    expect(doc.title).toBe("Test Board");
    expect(doc.camera).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(doc.zOrder).toEqual([]);
    expect(doc.elements).toEqual({});
    expect(doc.assets).toEqual({});
    expect(doc.pdfReadingState).toEqual({});
  });
});
