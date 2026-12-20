import { describe, expect, it } from "vitest";
import { createEmptyCanvas, type CanvasElement, type ConnectorElement, type ShapeElement } from "../shared/canvas";
import {
  computeCurveOffsetFromPoint,
  findNearestAnchor,
  getConnectorGeometry,
  getElementBounds,
  hitTestConnectorHandle,
  hitTestElement,
  syncBoundConnectors,
} from "../src/lib/geometry";
import { useCanvasStore } from "../src/store/canvasStore";

function rect(id: string, x: number, y: number, w = 120, h = 80): ShapeElement {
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
    strokeColor: "#111",
    fillColor: "transparent",
    strokeWidth: 2,
    sketchy: false,
    seed: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function arrow(
  id: string,
  x: number,
  y: number,
  dx: number,
  dy: number,
  extra: Partial<ConnectorElement> = {}
): ConnectorElement {
  const now = new Date().toISOString();
  return {
    id,
    type: "connector",
    connectorKind: "arrow",
    x,
    y,
    width: dx,
    height: dy,
    points: [
      [0, 0],
      [dx, dy],
    ],
    opacity: 1,
    strokeColor: "#111",
    strokeWidth: 2,
    sketchy: false,
    seed: 1,
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

describe("curved connectors, anchor binding & layer controls", () => {
  it("computes quadratic Bezier midpoint, expands bounds, and hit-tests curved arrows accurately", () => {
    const a = arrow("a1", 0, 0, 200, 0, { curveOffset: 100 });
    const geom = getConnectorGeometry(a);
    expect(geom.isCurved).toBe(true);
    // Curve midpoint sits at 0.5 * curveOffset along normal (0, +1) -> (100, 50)
    expect(geom.mid.x).toBeCloseTo(100, 4);
    expect(geom.mid.y).toBeCloseTo(50, 4);

    // Bounds cover the curved belly (y = 50), not just the chord (y = 0)
    const bounds = getElementBounds(a);
    expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(50);

    // Clicking on the curved midpoint hits; clicking far off the chord misses
    expect(hitTestElement({ x: 100, y: 50 }, a, 1)).toBe(true);
    expect(hitTestElement({ x: 100, y: 0 }, a, 1)).toBe(false);
    expect(hitTestConnectorHandle({ x: 100, y: 50 }, a, 1)).toBe("curve");

    // Dragging curve back near straight chord snaps offset to 0
    expect(computeCurveOffsetFromPoint({ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 100, y: 2 })).toBe(0);
    expect(computeCurveOffsetFromPoint({ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 100, y: 50 })).toBeCloseTo(100, 4);
  });

  it("snaps arrows to box side anchors and keeps endpoints glued when boxes move or resize", () => {
    const elements: Record<string, CanvasElement> = {
      boxA: rect("boxA", 0, 0, 100, 80),
      boxB: rect("boxB", 300, 0, 100, 80),
      conn: arrow("conn", 100, 40, 200, 0, {
        startBinding: { elementId: "boxA", side: "right" },
        endBinding: { elementId: "boxB", side: "left" },
      }),
    };

    const near = findNearestAnchor({ x: 304, y: 38 }, elements, ["boxA", "boxB"], new Set(["boxA"]), 20);
    expect(near).toEqual({ elementId: "boxB", side: "left", x: 300, y: 40 });

    // Move boxB down-right and resize boxA taller -> bound arrow follows automatically!
    elements.boxA = rect("boxA", 0, 0, 100, 120);
    elements.boxB = rect("boxB", 400, 100, 100, 80);
    const patches = syncBoundConnectors(elements, new Set(["boxA", "boxB"]));
    expect(patches).toHaveLength(1);
    expect(patches[0]!.id).toBe("conn");
    expect(patches[0]!.patch).toMatchObject({
      x: 100,
      y: 60,
      width: 300,
      height: 80,
      points: [
        [0, 0],
        [300, 80],
      ],
    });
  });

  it("steps layers up/down cleanly with bringForward and sendBackward", () => {
    const doc = createEmptyCanvas("Layers");
    doc.elements = {
      a: rect("a", 0, 0),
      b: rect("b", 10, 10),
      c: rect("c", 20, 20),
    };
    doc.zOrder = ["a", "b", "c"];
    useCanvasStore.setState({ document: doc, selectedIds: ["a"], past: [], future: [] });

    useCanvasStore.getState().bringForward(["a"]);
    expect(useCanvasStore.getState().document?.zOrder).toEqual(["b", "a", "c"]);

    useCanvasStore.getState().bringForward(["a"]);
    expect(useCanvasStore.getState().document?.zOrder).toEqual(["b", "c", "a"]);

    useCanvasStore.getState().sendBackward(["a"]);
    expect(useCanvasStore.getState().document?.zOrder).toEqual(["b", "a", "c"]);

    useCanvasStore.getState().sendToBack(["c"]);
    expect(useCanvasStore.getState().document?.zOrder).toEqual(["c", "b", "a"]);

    useCanvasStore.getState().bringToFront(["c"]);
    expect(useCanvasStore.getState().document?.zOrder).toEqual(["b", "a", "c"]);
  });
});
