import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyCanvas,
  type CanvasElement,
  type ConnectorElement,
  type FrameElement,
  type ShapeElement,
} from "../shared/canvas";
import {
  FRAME_COLLAPSED_HEIGHT,
  computeHiddenIds,
  computeMembershipPatches,
  findContainingFrame,
  getFrameTitleRect,
  sortFramesReadingOrder,
} from "../src/canvas/frames";
import { getElementBounds, hitTestElement } from "../src/lib/geometry";
import { useCanvasStore } from "../src/store/canvasStore";

const now = new Date().toISOString();

function rect(id: string, x: number, y: number, frameId?: string): ShapeElement {
  return {
    id,
    type: "shape",
    shapeKind: "rectangle",
    x,
    y,
    width: 100,
    height: 60,
    opacity: 1,
    strokeColor: "#111",
    fillColor: "transparent",
    strokeWidth: 2,
    sketchy: false,
    seed: 1,
    frameId,
    createdAt: now,
    updatedAt: now,
  };
}

function frame(id: string, x: number, y: number, w: number, h: number, extra: Partial<FrameElement> = {}): FrameElement {
  return {
    id,
    type: "frame",
    x,
    y,
    width: w,
    height: h,
    opacity: 1,
    title: id,
    color: "gray",
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

function toRecord(...els: CanvasElement[]): Record<string, CanvasElement> {
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

describe("frame geometry & membership", () => {
  it("picks the smallest expanded frame containing the element center", () => {
    const big = frame("big", 0, 0, 1000, 1000);
    const small = frame("small", 100, 100, 300, 300);
    const collapsed = frame("col", 120, 120, 200, 200, { collapsed: true });
    const el = rect("r", 150, 150);
    expect(findContainingFrame(el, getElementBounds(el), [big, small, collapsed])).toBe("small");
    const outside = rect("o", 2000, 2000);
    expect(findContainingFrame(outside, getElementBounds(outside), [big, small])).toBeUndefined();
  });

  it("never nests frames", () => {
    const big = frame("big", 0, 0, 1000, 1000);
    const inner = frame("inner", 10, 10, 50, 50);
    expect(findContainingFrame(inner, getElementBounds(inner), [big])).toBeUndefined();
  });

  it("only reports membership changes", () => {
    const f = frame("f", 0, 0, 500, 500);
    const stays = rect("stays", 10, 10, "f");
    const joins = rect("joins", 20, 20);
    const leaves = rect("leaves", 900, 900, "f");
    const els = toRecord(f, stays, joins, leaves);
    const patches = computeMembershipPatches(els, Object.keys(els), getElementBounds);
    expect(patches).toEqual(
      expect.arrayContaining([
        { id: "joins", frameId: "f" },
        { id: "leaves", frameId: undefined },
      ])
    );
    expect(patches).toHaveLength(2);
  });

  it("leaves members of a collapsed frame alone", () => {
    const f = frame("f", 0, 0, 500, 500, { collapsed: true });
    const member = rect("m", 900, 900, "f");
    expect(computeMembershipPatches(toRecord(f, member), ["m"], getElementBounds)).toEqual([]);
  });

  it("hides members of collapsed frames and connectors attached to them", () => {
    const f = frame("f", 0, 0, 500, 500, { collapsed: true });
    const inside = rect("in", 10, 10, "f");
    const outside = rect("out", 900, 900);
    const conn: ConnectorElement = {
      id: "c",
      type: "connector",
      connectorKind: "arrow",
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      points: [
        [0, 0],
        [1, 1],
      ],
      startBinding: { elementId: "in", side: "right" },
      endBinding: { elementId: "out", side: "left" },
      opacity: 1,
      strokeColor: "#000",
      strokeWidth: 2,
      sketchy: false,
      seed: 1,
      createdAt: now,
      updatedAt: now,
    };
    const hidden = computeHiddenIds(toRecord(f, inside, outside, conn));
    expect([...hidden].sort()).toEqual(["c", "in"]);
    expect(computeHiddenIds(toRecord(frame("g", 0, 0, 10, 10), inside)).size).toBe(0);
  });

  it("collapsed frames shrink to a title bar and only their border is clickable when expanded", () => {
    const f = frame("f", 0, 0, 400, 300);
    expect(hitTestElement({ x: 200, y: 150 }, f, 1)).toBe(false); // body passes clicks through
    expect(hitTestElement({ x: 1, y: 150 }, f, 1)).toBe(true); // border
    const c = { ...f, collapsed: true };
    expect(getElementBounds(c).height).toBe(FRAME_COLLAPSED_HEIGHT);
    expect(hitTestElement({ x: 200, y: 20 }, c, 1)).toBe(true);
  });

  it("keeps the title chip a constant screen size", () => {
    const f = frame("f", 100, 100, 800, 600);
    const at1 = getFrameTitleRect(f, 1, 80);
    const at2 = getFrameTitleRect(f, 2, 80);
    expect(at1.height).toBeCloseTo(at2.height * 2);
    expect(at1.y + at1.height).toBeLessThan(f.y);
  });

  it("sorts frames in reading order", () => {
    const a = frame("a", 600, 0, 400, 300);
    const b = frame("b", 0, 10, 400, 300);
    const c = frame("c", 0, 800, 400, 300);
    expect(sortFramesReadingOrder([c, a, b]).map((f) => f.id)).toEqual(["b", "a", "c"]);
  });
});

describe("frame store actions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useCanvasStore.setState({
      loadState: "ready",
      document: createEmptyCanvas("board"),
      camera: { x: 0, y: 0, zoom: 1 },
      selectedIds: [],
      editingId: null,
      past: [],
      future: [],
    });
  });

  it("wraps the selection in a padded frame and adopts members (one undo step)", () => {
    const store = useCanvasStore.getState();
    store.applyOps([
      { type: "upsert", element: rect("a", 0, 0) },
      { type: "upsert", element: rect("b", 300, 200) },
    ]);
    store.select(["a", "b"]);
    const id = useCanvasStore.getState().wrapSelectionInFrame("Research");
    expect(id).toBeTruthy();
    const doc = useCanvasStore.getState().document!;
    const f = doc.elements[id!] as FrameElement;
    expect(f.type).toBe("frame");
    expect(f.title).toBe("Research");
    expect(f.x).toBeLessThan(0);
    expect(f.x + f.width).toBeGreaterThan(400);
    expect(doc.elements.a?.frameId).toBe(id);
    expect(doc.elements.b?.frameId).toBe(id);
    expect(useCanvasStore.getState().selectedIds).toEqual([id]);

    useCanvasStore.getState().undo();
    const after = useCanvasStore.getState().document!;
    expect(after.elements[id!]).toBeUndefined();
    expect(after.elements.a?.frameId).toBeUndefined();
  });

  it("new items created inside a frame join it; re-upserts keep membership", () => {
    const store = useCanvasStore.getState();
    store.applyOps({ type: "upsert", element: frame("f", 0, 0, 500, 500) });
    useCanvasStore.getState().applyOps({ type: "upsert", element: rect("inside", 50, 50) });
    useCanvasStore.getState().applyOps({ type: "upsert", element: rect("outside", 900, 900) });
    let doc = useCanvasStore.getState().document!;
    expect(doc.elements.inside?.frameId).toBe("f");
    expect(doc.elements.outside?.frameId).toBeUndefined();

    // A full re-upsert without frameId (as drawing tools do) must not drop membership
    useCanvasStore.getState().applyOps({ type: "upsert", element: { ...rect("inside", 60, 60) } });
    doc = useCanvasStore.getState().document!;
    expect(doc.elements.inside?.frameId).toBe("f");
  });

  it("deleting a frame keeps its contents and releases them; undo restores membership", () => {
    const store = useCanvasStore.getState();
    store.applyOps([
      { type: "upsert", element: frame("f", 0, 0, 500, 500) },
      { type: "upsert", element: rect("m", 10, 10, "f") },
    ]);
    useCanvasStore.getState().applyOps({ type: "delete", ids: ["f"] });
    let doc = useCanvasStore.getState().document!;
    expect(doc.elements.f).toBeUndefined();
    expect(doc.elements.m).toBeDefined();
    expect(doc.elements.m?.frameId).toBeUndefined();

    useCanvasStore.getState().undo();
    doc = useCanvasStore.getState().document!;
    expect(doc.elements.f).toBeDefined();
    expect(doc.elements.m?.frameId).toBe("f");
  });
});
