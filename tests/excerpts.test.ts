import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyCanvas,
  type CanvasElement,
  type ExcerptElement,
  type FrameElement,
  type PdfElement,
  type PdfHighlight,
} from "../shared/canvas";
import {
  HIGHLIGHT_DRAG_TYPE,
  computeExcerptPlacement,
  estimateExcerptSize,
  excerptCardCounts,
  readHighlightDragData,
  setHighlightDragData,
} from "../src/pdf/excerpts";
import type { ConnectorElement } from "../shared/canvas";
import { useCanvasStore } from "../src/store/canvasStore";
import { useTabsStore } from "../src/store/tabsStore";

const now = "2026-01-01T00:00:00.000Z";

const pdf: PdfElement = {
  id: "pdf1",
  type: "pdf",
  x: 100,
  y: 50,
  width: 220,
  height: 300,
  opacity: 1,
  assetId: "book",
  fileName: "book.pdf",
  title: "The Book",
  pageCount: 300,
  createdAt: now,
  updatedAt: now,
};

function highlight(id: string, text = "A memorable passage from the book."): PdfHighlight {
  return {
    id,
    assetId: "book",
    page: 12,
    rects: [{ page: 12, x: 0.1, y: 0.1, w: 0.5, h: 0.03 }],
    text,
    color: "green",
    note: "why it matters",
    createdAt: now,
    updatedAt: now,
  };
}

describe("excerpt placement", () => {
  it("sizes cards from text length with a cap", () => {
    expect(estimateExcerptSize("short").height).toBe(84);
    expect(estimateExcerptSize("x".repeat(5000)).height).toBe(64 + 12 * 20);
    expect(estimateExcerptSize("", true).height).toBe(250);
  });

  it("stacks cards in a column to the right of the book card", () => {
    const size = { width: 300, height: 100 };
    const first = computeExcerptPlacement({ pdf1: pdf }, ["pdf1"], "book", size, { x: 0, y: 0 });
    expect(first).toEqual({ x: 100 + 220 + 48, y: 50 });

    const existing = { id: "e1", type: "excerpt", assetId: "book", x: first.x, y: 50, width: 300, height: 120 } as ExcerptElement;
    const second = computeExcerptPlacement({ pdf1: pdf, e1: existing }, ["pdf1", "e1"], "book", size, { x: 0, y: 0 });
    expect(second).toEqual({ x: first.x, y: 50 + 120 + 16 });
  });

  it("falls back to the given centre when the book is not on the canvas", () => {
    const pos = computeExcerptPlacement({}, [], "book", { width: 300, height: 100 }, { x: 1000, y: 500 });
    expect(pos).toEqual({ x: 850, y: 450 });
  });

  it("memoizes card counts on the elements object", () => {
    const els: Record<string, CanvasElement> = {
      e1: { id: "e1", type: "excerpt", assetId: "book", highlightId: "h1" } as ExcerptElement,
      e2: { id: "e2", type: "excerpt", assetId: "book", highlightId: "h1" } as ExcerptElement,
    };
    const a = excerptCardCounts(els, "book");
    expect(a.counts.get("h1")).toBe(2);
    expect(excerptCardCounts(els, "book")).toBe(a);
    expect(excerptCardCounts({ ...els }, "book").key).toBe(a.key);
  });
});

describe("addExcerptCard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCanvasStore.setState({
      loadState: "ready",
      document: createEmptyCanvas("b"),
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      past: [],
      future: [],
    });
  });

  it("creates a linked card next to the book, selects it, and is undoable", () => {
    useCanvasStore.getState().applyOps({ type: "upsert", element: pdf });
    const id = useCanvasStore.getState().addExcerptCard(highlight("h1"), "The Book");
    const doc = useCanvasStore.getState().document!;
    const card = doc.elements[id!] as ExcerptElement;
    expect(card).toMatchObject({
      type: "excerpt",
      assetId: "book",
      highlightId: "h1",
      page: 12,
      color: "green",
      note: "why it matters",
      sourceTitle: "The Book",
      x: 368,
      y: 50,
    });
    expect(useCanvasStore.getState().selectedIds).toEqual([id]);
    useCanvasStore.getState().undo();
    expect(useCanvasStore.getState().document!.elements[id!]).toBeUndefined();
  });

  it("joins the frame it lands in", () => {
    const frame: FrameElement = {
      id: "f",
      type: "frame",
      x: 0,
      y: 0,
      width: 1200,
      height: 900,
      opacity: 1,
      title: "Reading",
      color: "blue",
      createdAt: now,
      updatedAt: now,
    };
    useCanvasStore.getState().applyOps([
      { type: "upsert", element: frame },
      { type: "upsert", element: pdf },
    ]);
    const id = useCanvasStore.getState().addExcerptCard(highlight("h1"), "The Book");
    expect(useCanvasStore.getState().document!.elements[id!]?.frameId).toBe("f");
  });

  it("places at an explicit drop point", () => {
    const id = useCanvasStore.getState().addExcerptCard(highlight("h1"), "The Book", { at: { x: 500, y: 400 } });
    const card = useCanvasStore.getState().document!.elements[id!]!;
    expect(card.x).toBe(350);
    expect(card.y).toBe(376);
  });
});

describe("reader jump requests", () => {
  it("is consumed only by the matching reader", () => {
    useTabsStore.getState().requestJump({ assetId: "book", page: 7, highlightId: "h1" });
    expect(useTabsStore.getState().consumeJump("other")).toBeNull();
    expect(useTabsStore.getState().consumeJump("book")).toEqual({ assetId: "book", page: 7, highlightId: "h1" });
    expect(useTabsStore.getState().pendingJump).toBeNull();
  });
});

describe("phase 3: sync, arrows, drag payload", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCanvasStore.setState({
      loadState: "ready",
      document: createEmptyCanvas("b"),
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      past: [],
      future: [],
      excerptArrows: false,
    });
  });

  it("recolouring or noting a highlight updates its cards without adding undo steps", () => {
    const store = useCanvasStore.getState();
    const h = highlight("h1");
    store.addPdfHighlight(h);
    const id = store.addExcerptCard(h, "The Book")!;
    const pastLen = useCanvasStore.getState().past.length;
    useCanvasStore.getState().updatePdfHighlight("book", "h1", { color: "pink", note: "new note" });
    const card = useCanvasStore.getState().document!.elements[id] as ExcerptElement;
    expect(card.color).toBe("pink");
    expect(card.note).toBe("new note");
    expect(useCanvasStore.getState().past.length).toBe(pastLen);
  });

  it("adds a bound arrow to the book card when the preference is on (one undo step)", () => {
    useCanvasStore.getState().applyOps({ type: "upsert", element: pdf });
    useCanvasStore.setState({ excerptArrows: true });
    const id = useCanvasStore.getState().addExcerptCard(highlight("h1"), "The Book")!;
    const conns = Object.values(useCanvasStore.getState().document!.elements).filter(
      (el): el is ConnectorElement => el.type === "connector"
    );
    expect(conns).toHaveLength(1);
    expect(conns[0]!.startBinding).toEqual({ elementId: id, side: "left" });
    expect(conns[0]!.endBinding).toEqual({ elementId: "pdf1", side: "right" });
    useCanvasStore.getState().undo();
    const after = Object.values(useCanvasStore.getState().document!.elements);
    expect(after.some((el) => el.type === "connector" || el.type === "excerpt")).toBe(false);
  });

  it("round-trips the drag payload and ignores other drags", () => {
    const data = new Map<string, string>();
    const dt = {
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k) ?? "",
      get types() {
        return [...data.keys()];
      },
      effectAllowed: "all",
    } as unknown as DataTransfer;
    expect(readHighlightDragData(dt)).toBeNull();
    setHighlightDragData(dt, { assetId: "book", highlightId: "h1", sourceTitle: "The Book" }, "quote");
    expect(data.has(HIGHLIGHT_DRAG_TYPE)).toBe(true);
    expect(data.get("text/plain")).toBe("quote");
    expect(readHighlightDragData(dt)).toEqual({ assetId: "book", highlightId: "h1", sourceTitle: "The Book" });
  });
});

describe("phase 4: snips and Markdown export", () => {
  it("resolves a snip to the page with most overlap, clipped, as fractions", async () => {
    const { resolveSnipRect } = await import("../src/pdf/snip");
    const pages: Array<[number, { left: number; top: number; right: number; bottom: number }]> = [
      [1, { left: 0, top: 0, right: 400, bottom: 600 }],
      [2, { left: 420, top: 0, right: 820, bottom: 600 }],
    ];
    const r = resolveSnipRect({ left: 380, top: 60, right: 620, bottom: 360 }, pages);
    expect(r).toEqual({ page: 2, x: 0, y: 0.1, w: 0.5, h: 0.5 });
    expect(resolveSnipRect({ left: 10, top: 10, right: 15, bottom: 15 }, pages)).toBeNull();
    expect(resolveSnipRect({ left: 900, top: 10, right: 990, bottom: 90 }, pages)).toBeNull();
  });

  it("creates a Markdown note left of the book card", () => {
    vi.useFakeTimers();
    useCanvasStore.setState({ loadState: "ready", document: createEmptyCanvas("b"), past: [], future: [] });
    useCanvasStore.getState().applyOps({ type: "upsert", element: pdf });
    const id = useCanvasStore.getState().addHighlightsNote("book", "The Book", "## Highlights: The Book\n\n> q\n");
    const note = useCanvasStore.getState().document!.elements[id!]!;
    expect(note.type).toBe("note");
    expect(note.x + note.width).toBe(pdf.x - 48);
    expect(note.y).toBe(pdf.y);
  });
});
