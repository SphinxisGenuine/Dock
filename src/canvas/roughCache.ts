import rough from "roughjs";
import type { Drawable } from "roughjs/bin/core";
import type { ConnectorElement, ShapeElement } from "../../shared/canvas";

export interface CachedDrawable {
  key: string;
  drawable: Drawable;
}

const generator = rough.generator();

function shapeKey(el: ShapeElement): string {
  return [
    el.id,
    el.shapeKind,
    el.seed,
    Math.round(el.width * 10),
    Math.round(el.height * 10),
    el.strokeColor,
    el.fillColor,
    el.strokeWidth,
    el.sketchy ? 1 : 0,
  ].join("|");
}

function connectorKey(el: ConnectorElement): string {
  const pts = el.points.map((p) => `${Math.round(p[0] * 10)},${Math.round(p[1] * 10)}`).join(";");
  return [
    el.id,
    el.connectorKind,
    el.seed,
    pts,
    Math.round((el.curveOffset ?? 0) * 10),
    el.strokeColor,
    el.strokeWidth,
    el.sketchy ? 1 : 0,
  ].join("|");
}

export class RoughDrawableCache {
  private readonly cache = new Map<string, CachedDrawable>();
  private readonly maxEntries: number;

  constructor(maxEntries = 1200) {
    this.maxEntries = maxEntries;
  }

  getShape(el: ShapeElement): { drawable: Drawable; cacheHit: boolean } {
    const key = shapeKey(el);
    const existing = this.cache.get(el.id);
    if (existing && existing.key === key) {
      return { drawable: existing.drawable, cacheHit: true };
    }

    const opts = {
      seed: el.seed,
      stroke: el.strokeColor,
      strokeWidth: el.strokeWidth,
      fill: el.fillColor !== "transparent" ? el.fillColor : undefined,
      fillStyle: "hachure" as const,
      roughness: 1.35,
      bowing: 1.1,
    };

    const w = Math.max(1, el.width);
    const h = Math.max(1, el.height);
    let drawable: Drawable;

    if (el.shapeKind === "ellipse") {
      drawable = generator.ellipse(w / 2, h / 2, w, h, opts);
    } else if (el.shapeKind === "diamond") {
      drawable = generator.polygon(
        [
          [w / 2, 0],
          [w, h / 2],
          [w / 2, h],
          [0, h / 2],
        ],
        opts
      );
    } else {
      drawable = generator.rectangle(0, 0, w, h, opts);
    }

    this.store(el.id, { key, drawable });
    return { drawable, cacheHit: false };
  }

  getConnector(el: ConnectorElement): { drawable: Drawable; cacheHit: boolean } {
    const key = connectorKey(el);
    const existing = this.cache.get(el.id);
    if (existing && existing.key === key) {
      return { drawable: existing.drawable, cacheHit: true };
    }

    const p0 = el.points[0] ?? [0, 0];
    const p1 = el.points[el.points.length - 1] ?? [el.width, el.height];
    const offset = el.curveOffset ?? 0;
    const dx = p1[0] - p0[0];
    const dy = p1[1] - p0[1];
    const len = Math.hypot(dx, dy);

    let drawable: Drawable;
    if (len > 1 && Math.abs(offset) >= 0.5) {
      const mx = (p0[0] + p1[0]) / 2;
      const my = (p0[1] + p1[1]) / 2;
      const nx = -dy / len;
      const ny = dx / len;
      const midX = mx + nx * offset * 0.5;
      const midY = my + ny * offset * 0.5;
      drawable = generator.curve(
        [
          [p0[0], p0[1]],
          [midX, midY],
          [p1[0], p1[1]],
        ],
        {
          seed: el.seed,
          stroke: el.strokeColor,
          strokeWidth: el.strokeWidth,
          roughness: 1.0,
        }
      );
    } else {
      drawable = generator.line(p0[0], p0[1], p1[0], p1[1], {
        seed: el.seed,
        stroke: el.strokeColor,
        strokeWidth: el.strokeWidth,
        roughness: 1.1,
      });
    }

    this.store(el.id, { key, drawable });
    return { drawable, cacheHit: false };
  }

  delete(id: string): void {
    this.cache.delete(id);
  }

  clear(): void {
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }

  private store(id: string, entry: CachedDrawable): void {
    if (this.cache.size >= this.maxEntries && !this.cache.has(id)) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(id, entry);
  }
}
