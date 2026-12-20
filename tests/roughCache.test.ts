import { describe, expect, it } from "vitest";
import type { ShapeElement } from "../shared/canvas";
import { RoughDrawableCache } from "../src/canvas/roughCache";

function makeShape(overrides: Partial<ShapeElement> = {}): ShapeElement {
  const now = new Date().toISOString();
  return {
    id: "shape-1",
    type: "shape",
    shapeKind: "rectangle",
    x: 10,
    y: 20,
    width: 140,
    height: 90,
    opacity: 1,
    strokeColor: "#1f2328",
    fillColor: "transparent",
    strokeWidth: 2,
    sketchy: true,
    seed: 42,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("RoughDrawableCache", () => {
  it("reuses cached drawable when only position changes, invalidates on geometry/style change", () => {
    const cache = new RoughDrawableCache();

    const first = cache.getShape(makeShape({ x: 10, y: 20 }));
    expect(first.cacheHit).toBe(false);

    // Moving x/y does NOT recompute rough geometry
    const moved = cache.getShape(makeShape({ x: 250, y: 400 }));
    expect(moved.cacheHit).toBe(true);
    expect(moved.drawable).toBe(first.drawable);

    // Resizing invalidates and rebuilds
    const resized = cache.getShape(makeShape({ width: 220 }));
    expect(resized.cacheHit).toBe(false);
    expect(resized.drawable).not.toBe(first.drawable);

    // Color change invalidates and rebuilds
    const recolored = cache.getShape(makeShape({ width: 220, strokeColor: "#dc2626" }));
    expect(recolored.cacheHit).toBe(false);
  });
});
