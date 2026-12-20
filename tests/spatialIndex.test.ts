import { describe, expect, it } from "vitest";
import type { CanvasElement, ShapeElement } from "../shared/canvas";
import { SpatialIndex } from "../src/canvas/spatialIndex";
import {
  getElementBounds,
  hitTestElement,
  resizeRect,
  screenToWorld,
  worldToScreen,
  zoomAroundPoint,
} from "../src/lib/geometry";

function rectEl(id: string, x: number, y: number, w = 100, h = 80): ShapeElement {
  const now = new Date().toISOString();
  return {
    id,
    type: "shape",
    shapeKind: "rectangle",
    x,
    y,
    width: w,
    height: h,
    opacity: 1,
    strokeColor: "#000",
    fillColor: "#fff",
    strokeWidth: 2,
    sketchy: false,
    seed: 1,
    createdAt: now,
    updatedAt: now,
  };
}

describe("SpatialIndex", () => {
  it("culls accurately by viewport rect, updates moved items, and removes deleted items", () => {
    const index = new SpatialIndex();
    const elements: Record<string, CanvasElement> = {
      a: rectEl("a", 0, 0),
      b: rectEl("b", 500, 500),
      c: rectEl("c", 2000, 2000),
    };
    index.sync(elements);

    expect(index.queryRect({ x: -10, y: -10, width: 200, height: 200 })).toEqual(["a"]);
    expect(index.queryRect({ x: 400, y: 400, width: 300, height: 300 })).toEqual(["b"]);

    // Move c near origin and remove a
    const nextElements: Record<string, CanvasElement> = {
      b: elements.b!,
      c: rectEl("c", 20, 20),
    };
    index.sync(nextElements);

    expect(index.queryRect({ x: -10, y: -10, width: 200, height: 200 })).toEqual(["c"]);
    expect(index.queryPoint({ x: 550, y: 540 })).toEqual(["b"]);
  });

  it("handles bulk sync of 1,000+ elements quickly", () => {
    const index = new SpatialIndex();
    const elements: Record<string, CanvasElement> = {};
    for (let i = 0; i < 1200; i += 1) {
      const col = i % 40;
      const row = Math.floor(i / 40);
      elements[`el-${i}`] = rectEl(`el-${i}`, col * 200, row * 200);
    }

    const start = performance.now();
    index.sync(elements);
    const hits = index.queryRect({ x: 0, y: 0, width: 900, height: 700 });
    const elapsed = performance.now() - start;

    expect(hits.length).toBe(20);
    expect(elapsed).toBeLessThan(200);
  });
});

describe("geometry helpers", () => {
  it("preserves world coordinate under cursor when zooming", () => {
    const cam = { x: 100, y: 50, zoom: 1.2 };
    const screenPt = { x: 400, y: 300 };
    const before = screenToWorld(screenPt, cam);
    const zoomed = zoomAroundPoint(cam, screenPt, 2.4);
    const after = screenToWorld(screenPt, zoomed);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);

    const roundTrip = worldToScreen(after, zoomed);
    expect(roundTrip.x).toBeCloseTo(screenPt.x, 6);
    expect(roundTrip.y).toBeCloseTo(screenPt.y, 6);
  });

  it("computes hit tests and aspect-locked resizes", () => {
    const r = rectEl("r", 10, 10, 200, 100);
    expect(hitTestElement({ x: 100, y: 50 }, r, 1)).toBe(true);
    expect(hitTestElement({ x: 500, y: 500 }, r, 1)).toBe(false);

    const resized = resizeRect(getElementBounds(r), "se", 100, 10, true);
    expect(resized.width).toBe(300);
    expect(resized.height).toBe(150);
  });
});
