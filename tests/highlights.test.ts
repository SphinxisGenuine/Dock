import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyCanvas, type PdfHighlight } from "../shared/canvas";
import {
  cleanExcerptText,
  hitTestHighlight,
  highlightsToMarkdown,
  mergeLineBoxes,
  sortHighlights,
} from "../src/pdf/highlights";
import { useCanvasStore } from "../src/store/canvasStore";

const now = "2026-01-01T00:00:00.000Z";

function hl(id: string, page: number, y: number, extra: Partial<PdfHighlight> = {}): PdfHighlight {
  return {
    id,
    assetId: "a1",
    page,
    rects: [{ page, x: 0.1, y, w: 0.5, h: 0.03 }],
    text: `text ${id}`,
    color: "yellow",
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

describe("highlight helpers", () => {
  it("cleans PDF text: de-hyphenates line breaks and collapses whitespace", () => {
    expect(cleanExcerptText("  distrib-\n uted   systems\nare\thard ")).toBe("distributed systems are hard");
    expect(cleanExcerptText("state-of-the-art")).toBe("state-of-the-art");
    expect(cleanExcerptText("soft\u00adhyphen")).toBe("softhyphen");
  });

  it("merges span boxes into one box per line", () => {
    const merged = mergeLineBoxes([
      { left: 10, top: 100, width: 40, height: 12 },
      { left: 52, top: 101, width: 30, height: 11 },
      { left: 10, top: 120, width: 60, height: 12 },
      { left: 0, top: 0, width: 0, height: 12 }, // empty box dropped
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ left: 10, width: 72 });
  });

  it("hit-tests highlights on the right page, most recent first", () => {
    const list = [hl("old", 2, 0.2), hl("new", 2, 0.2), hl("other", 3, 0.2)];
    expect(hitTestHighlight(list, 2, 0.3, 0.21)?.id).toBe("new");
    expect(hitTestHighlight(list, 2, 0.9, 0.21)).toBeNull();
    expect(hitTestHighlight(list, 4, 0.3, 0.21)).toBeNull();
  });

  it("sorts by page then position and exports Markdown", () => {
    const sorted = sortHighlights([hl("c", 5, 0.1), hl("b", 2, 0.8), hl("a", 2, 0.1)]);
    expect(sorted.map((h) => h.id)).toEqual(["a", "b", "c"]);
    const md = highlightsToMarkdown("Book", [hl("a", 2, 0.1, { note: "my thought" })]);
    expect(md).toContain("## Highlights: Book");
    expect(md).toContain("> text a");
    expect(md).toContain("(p. 2)");
    expect(md).toContain("my thought");
  });
});

describe("highlight store actions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCanvasStore.setState({ loadState: "ready", document: createEmptyCanvas("b"), past: [], future: [] });
  });

  it("adds, updates and removes highlights per asset without touching elements or history", () => {
    const store = useCanvasStore.getState();
    const elementsBefore = store.document!.elements;
    store.addPdfHighlight(hl("h1", 1, 0.1));
    store.addPdfHighlight(hl("h2", 1, 0.5));
    let doc = useCanvasStore.getState().document!;
    expect(doc.pdfHighlights?.a1?.map((h) => h.id)).toEqual(["h1", "h2"]);
    expect(doc.elements).toBe(elementsBefore);
    expect(useCanvasStore.getState().past).toHaveLength(0);

    useCanvasStore.getState().updatePdfHighlight("a1", "h1", { color: "blue", note: "n" });
    doc = useCanvasStore.getState().document!;
    expect(doc.pdfHighlights?.a1?.[0]).toMatchObject({ color: "blue", note: "n" });

    useCanvasStore.getState().removePdfHighlight("a1", "h1");
    doc = useCanvasStore.getState().document!;
    expect(doc.pdfHighlights?.a1?.map((h) => h.id)).toEqual(["h2"]);
  });

  it("works on older canvases that have no pdfHighlights field", () => {
    const legacy = createEmptyCanvas("old");
    delete legacy.pdfHighlights;
    useCanvasStore.setState({ document: legacy });
    useCanvasStore.getState().addPdfHighlight(hl("h1", 1, 0.1));
    expect(useCanvasStore.getState().document?.pdfHighlights?.a1).toHaveLength(1);
  });
});
