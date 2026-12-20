import RBush from "rbush";
import type { CanvasElement } from "../../shared/canvas";
import { getElementBounds, type Point, type Rect } from "../lib/geometry";

interface IndexedBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  id: string;
}

export class SpatialIndex {
  private readonly tree = new RBush<IndexedBox>();
  private readonly items = new Map<string, IndexedBox>();

  sync(elements: Record<string, CanvasElement>): void {
    const nextIds = new Set(Object.keys(elements));
    // Fast path: full rebuild when structure changes drastically
    if (this.items.size === 0 || Math.abs(this.items.size - nextIds.size) > 32) {
      this.tree.clear();
      this.items.clear();
      const bulk: IndexedBox[] = [];
      for (const el of Object.values(elements)) {
        const box = this.toBox(el);
        this.items.set(el.id, box);
        bulk.push(box);
      }
      this.tree.load(bulk);
      return;
    }

    for (const [id, existing] of this.items) {
      if (!nextIds.has(id)) {
        this.tree.remove(existing);
        this.items.delete(id);
      }
    }

    for (const el of Object.values(elements)) {
      const nextBox = this.toBox(el);
      const prev = this.items.get(el.id);
      if (
        prev &&
        prev.minX === nextBox.minX &&
        prev.minY === nextBox.minY &&
        prev.maxX === nextBox.maxX &&
        prev.maxY === nextBox.maxY
      ) {
        continue;
      }
      if (prev) this.tree.remove(prev);
      this.tree.insert(nextBox);
      this.items.set(el.id, nextBox);
    }
  }

  upsert(el: CanvasElement): void {
    const prev = this.items.get(el.id);
    if (prev) this.tree.remove(prev);
    const box = this.toBox(el);
    this.tree.insert(box);
    this.items.set(el.id, box);
  }

  remove(id: string): void {
    const prev = this.items.get(id);
    if (!prev) return;
    this.tree.remove(prev);
    this.items.delete(id);
  }

  queryRect(rect: Rect): string[] {
    return this.tree
      .search({
        minX: rect.x,
        minY: rect.y,
        maxX: rect.x + rect.width,
        maxY: rect.y + rect.height,
      })
      .map((item) => item.id);
  }

  queryPoint(pt: Point, pad = 6): string[] {
    return this.tree
      .search({
        minX: pt.x - pad,
        minY: pt.y - pad,
        maxX: pt.x + pad,
        maxY: pt.y + pad,
      })
      .map((item) => item.id);
  }

  clear(): void {
    this.tree.clear();
    this.items.clear();
  }

  private toBox(el: CanvasElement): IndexedBox {
    const b = getElementBounds(el);
    return {
      minX: b.x,
      minY: b.y,
      maxX: b.x + b.width,
      maxY: b.y + b.height,
      id: el.id,
    };
  }
}
