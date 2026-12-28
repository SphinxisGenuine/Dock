import type {
  AnchorSide,
  CameraState,
  CanvasElement,
  ConnectorElement,
} from "../../shared/canvas";
import { FRAME_COLLAPSED_HEIGHT } from "../canvas/frames";

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type ConnectorHandleId = "start" | "curve" | "end";

export interface AnchorPoint {
  side: AnchorSide;
  x: number;
  y: number;
}

export interface ConnectorGeometry {
  start: Point;
  end: Point;
  cp: Point; // Quadratic Bezier control point
  mid: Point; // Actual point on curve at t = 0.5
  isCurved: boolean;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 5.0;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function worldToScreen(pt: Point, camera: CameraState): Point {
  return {
    x: (pt.x - camera.x) * camera.zoom,
    y: (pt.y - camera.y) * camera.zoom,
  };
}

export function screenToWorld(pt: Point, camera: CameraState): Point {
  return {
    x: pt.x / camera.zoom + camera.x,
    y: pt.y / camera.zoom + camera.y,
  };
}

export function zoomAroundPoint(
  camera: CameraState,
  screenPt: Point,
  nextZoomRaw: number
): CameraState {
  const nextZoom = clampZoom(nextZoomRaw);
  const worldBefore = screenToWorld(screenPt, camera);
  return {
    x: worldBefore.x - screenPt.x / nextZoom,
    y: worldBefore.y - screenPt.y / nextZoom,
    zoom: nextZoom,
  };
}

export function isConnectableElement(el: CanvasElement): boolean {
  return (
    el.type === "shape" ||
    el.type === "note" ||
    el.type === "link" ||
    el.type === "pdf" ||
    el.type === "file" ||
    el.type === "image" ||
    el.type === "excerpt"
  );
}

export function getConnectorGeometry(el: ConnectorElement): ConnectorGeometry {
  const p0 = el.points[0] ?? [0, 0];
  const p1 = el.points[el.points.length - 1] ?? [el.width, el.height];
  const start = { x: el.x + p0[0], y: el.y + p0[1] };
  const end = { x: el.x + p1[0], y: el.y + p1[1] };
  const mx = (start.x + end.x) / 2;
  const my = (start.y + end.y) / 2;
  const offset = el.curveOffset ?? 0;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);

  if (len < 0.001 || Math.abs(offset) < 0.5) {
    return {
      start,
      end,
      cp: { x: mx, y: my },
      mid: { x: mx, y: my },
      isCurved: false,
    };
  }

  const nx = -dy / len;
  const ny = dx / len;
  const cp = { x: mx + nx * offset, y: my + ny * offset };
  const mid = {
    x: 0.25 * start.x + 0.5 * cp.x + 0.25 * end.x,
    y: 0.25 * start.y + 0.5 * cp.y + 0.25 * end.y,
  };
  return { start, end, cp, mid, isCurved: true };
}

export function getAnchorPoints(el: CanvasElement): AnchorPoint[] {
  const b = getElementBounds(el);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  return [
    { side: "top", x: cx, y: b.y },
    { side: "right", x: b.x + b.width, y: cy },
    { side: "bottom", x: cx, y: b.y + b.height },
    { side: "left", x: b.x, y: cy },
  ];
}

export function getAnchorPosition(el: CanvasElement, side: AnchorSide): Point {
  const anchors = getAnchorPoints(el);
  const found = anchors.find((a) => a.side === side);
  return found ? { x: found.x, y: found.y } : { x: el.x + el.width / 2, y: el.y + el.height / 2 };
}

export function findNearestAnchor(
  worldPt: Point,
  elements: Record<string, CanvasElement>,
  candidateIds: string[],
  excludeIds: Set<string>,
  snapRadius: number
): { elementId: string; side: AnchorSide; x: number; y: number } | null {
  let best: { elementId: string; side: AnchorSide; x: number; y: number; dist: number } | null = null;
  for (const id of candidateIds) {
    if (excludeIds.has(id)) continue;
    const el = elements[id];
    if (!el || !isConnectableElement(el)) continue;
    for (const a of getAnchorPoints(el)) {
      const dist = Math.hypot(worldPt.x - a.x, worldPt.y - a.y);
      if (dist <= snapRadius && (!best || dist < best.dist)) {
        best = { elementId: id, side: a.side, x: a.x, y: a.y, dist };
      }
    }
  }
  return best ? { elementId: best.elementId, side: best.side, x: best.x, y: best.y } : null;
}

export function computeCurveOffsetFromPoint(start: Point, end: Point, dragPt: Point): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return 0;
  const nx = -dy / len;
  const ny = dx / len;
  const mx = (start.x + end.x) / 2;
  const my = (start.y + end.y) / 2;
  const proj = ((dragPt.x - mx) * nx + (dragPt.y - my) * ny) * 2;
  return Math.abs(proj) < 8 ? 0 : proj;
}

export function syncBoundConnectors(
  elements: Record<string, CanvasElement>,
  movedIds: Set<string>
): Array<{ id: string; patch: Partial<ConnectorElement> }> {
  if (movedIds.size === 0) return [];
  const patches: Array<{ id: string; patch: Partial<ConnectorElement> }> = [];
  for (const el of Object.values(elements)) {
    if (el.type !== "connector") continue;
    const startHit = el.startBinding && movedIds.has(el.startBinding.elementId);
    const endHit = el.endBinding && movedIds.has(el.endBinding.elementId);
    if (!startHit && !endHit) continue;

    const geom = getConnectorGeometry(el);
    let nextStart = geom.start;
    let nextEnd = geom.end;

    if (el.startBinding) {
      const target = elements[el.startBinding.elementId];
      if (target) nextStart = getAnchorPosition(target, el.startBinding.side);
    }
    if (el.endBinding) {
      const target = elements[el.endBinding.elementId];
      if (target) nextEnd = getAnchorPosition(target, el.endBinding.side);
    }

    const dx = nextEnd.x - nextStart.x;
    const dy = nextEnd.y - nextStart.y;
    patches.push({
      id: el.id,
      patch: {
        x: nextStart.x,
        y: nextStart.y,
        width: dx,
        height: dy,
        points: [
          [0, 0],
          [dx, dy],
        ],
      },
    });
  }
  return patches;
}

export function getElementBounds(el: CanvasElement): Rect {
  if (el.type === "frame") {
    return { x: el.x, y: el.y, width: el.width, height: el.collapsed ? FRAME_COLLAPSED_HEIGHT : el.height };
  }
  if (el.type === "connector") {
    const { start, end, mid, cp } = getConnectorGeometry(el);
    const pad = Math.max(8, (el.strokeWidth ?? 2) * 2.5);
    const minX = Math.min(start.x, end.x, mid.x, (start.x + end.x + cp.x) / 3);
    const minY = Math.min(start.y, end.y, mid.y, (start.y + end.y + cp.y) / 3);
    const maxX = Math.max(start.x, end.x, mid.x, (start.x + end.x + cp.x) / 3);
    const maxY = Math.max(start.y, end.y, mid.y, (start.y + end.y + cp.y) / 3);
    return {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(pad * 2, maxX - minX + pad * 2),
      height: Math.max(pad * 2, maxY - minY + pad * 2),
    };
  }
  if (el.type === "stroke") {
    if (el.points.length === 0) {
      return { x: el.x, y: el.y, width: Math.max(1, el.width), height: Math.max(1, el.height) };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of el.points) {
      const px = el.x + p[0];
      const py = el.y + p[1];
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const pad = Math.max(4, (el.strokeWidth ?? 2) * 1.5);
    return {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(pad * 2, maxX - minX + pad * 2),
      height: Math.max(pad * 2, maxY - minY + pad * 2),
    };
  }
  return {
    x: Math.min(el.x, el.x + el.width),
    y: Math.min(el.y, el.y + el.height),
    width: Math.abs(el.width),
    height: Math.abs(el.height),
  };
}

export function normalizeRect(a: Point, b: Point): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}

export function pointInRect(pt: Point, r: Rect, pad = 0): boolean {
  return (
    pt.x >= r.x - pad &&
    pt.x <= r.x + r.width + pad &&
    pt.y >= r.y - pad &&
    pt.y <= r.y + r.height + pad
  );
}

export function unionBounds(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function getResizeHandles(rect: Rect): Array<{ id: HandleId; x: number; y: number }> {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const x2 = rect.x + rect.width;
  const y2 = rect.y + rect.height;
  return [
    { id: "nw", x: rect.x, y: rect.y },
    { id: "n", x: cx, y: rect.y },
    { id: "ne", x: x2, y: rect.y },
    { id: "e", x: x2, y: cy },
    { id: "se", x: x2, y: y2 },
    { id: "s", x: cx, y: y2 },
    { id: "sw", x: rect.x, y: y2 },
    { id: "w", x: rect.x, y: cy },
  ];
}

export function hitTestConnectorHandle(
  worldPt: Point,
  el: ConnectorElement,
  zoom: number
): ConnectorHandleId | null {
  const { start, mid, end } = getConnectorGeometry(el);
  const radius = 10 / Math.max(0.25, zoom);
  if (Math.hypot(worldPt.x - end.x, worldPt.y - end.y) <= radius) return "end";
  if (Math.hypot(worldPt.x - start.x, worldPt.y - start.y) <= radius) return "start";
  if (Math.hypot(worldPt.x - mid.x, worldPt.y - mid.y) <= radius) return "curve";
  return null;
}

/** Screen-px distance of connection anchor dots outside the element edge (clear of resize handles). */
export const ANCHOR_OFFSET_PX = 24;
/** Screen-px hit radius of connection anchor dots. */
export const ANCHOR_HIT_RADIUS_PX = 8;

export function hitTestAnchorPoint(
  worldPt: Point,
  el: CanvasElement,
  zoom: number
): AnchorPoint | null {
  if (!isConnectableElement(el)) return null;
  const offsetOut = ANCHOR_OFFSET_PX / Math.max(0.25, zoom);
  const radius = ANCHOR_HIT_RADIUS_PX / Math.max(0.25, zoom);
  for (const a of getAnchorPoints(el)) {
    const px = a.side === "left" ? a.x - offsetOut : a.side === "right" ? a.x + offsetOut : a.x;
    const py = a.side === "top" ? a.y - offsetOut : a.side === "bottom" ? a.y + offsetOut : a.y;
    if (Math.hypot(worldPt.x - px, worldPt.y - py) <= radius) {
      return a;
    }
  }
  return null;
}

export function hitTestHandle(
  worldPt: Point,
  rect: Rect,
  zoom: number,
  exclude?: readonly HandleId[]
): HandleId | null {
  const radius = 8 / Math.max(0.25, zoom);
  for (const handle of getResizeHandles(rect)) {
    if (exclude?.includes(handle.id)) continue;
    if (Math.abs(worldPt.x - handle.x) <= radius && Math.abs(worldPt.y - handle.y) <= radius) {
      return handle.id;
    }
  }
  return null;
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function hitTestElement(worldPt: Point, el: CanvasElement, zoom: number): boolean {
  const tol = 7 / Math.max(0.25, zoom);

  if (el.type === "connector") {
    const threshold = Math.max(tol, (el.strokeWidth ?? 2) * 0.9 + 5 / Math.max(0.25, zoom));
    const { start, cp, end, isCurved } = getConnectorGeometry(el);
    if (!isCurved) {
      return distanceToSegment(worldPt, start, end) <= threshold;
    }
    const steps = 16;
    let prev = start;
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const omt = 1 - t;
      const curr = {
        x: omt * omt * start.x + 2 * omt * t * cp.x + t * t * end.x,
        y: omt * omt * start.y + 2 * omt * t * cp.y + t * t * end.y,
      };
      if (distanceToSegment(worldPt, prev, curr) <= threshold) return true;
      prev = curr;
    }
    return false;
  }

  if (el.type === "stroke") {
    const threshold = Math.max(tol, (el.strokeWidth ?? 2) * 0.8 + 4 / Math.max(0.25, zoom));
    if (el.points.length === 1) {
      const p0 = el.points[0]!;
      return Math.hypot(worldPt.x - (el.x + p0[0]), worldPt.y - (el.y + p0[1])) <= threshold;
    }
    for (let i = 0; i < el.points.length - 1; i += 1) {
      const p1 = el.points[i]!;
      const p2 = el.points[i + 1]!;
      const dist = distanceToSegment(
        worldPt,
        { x: el.x + p1[0], y: el.y + p1[1] },
        { x: el.x + p2[0], y: el.y + p2[1] }
      );
      if (dist <= threshold) return true;
    }
    return false;
  }

  if (el.type === "frame") {
    // Frames sit behind everything: only their border (or a collapsed title bar) is clickable, so
    // clicks and box-selection inside a frame reach its contents. The title chip is hit-tested by the engine.
    const b = getElementBounds(el);
    if (el.collapsed) return pointInRect(worldPt, b, tol);
    const band = 6 / Math.max(0.25, zoom);
    return pointInRect(worldPt, b, tol) && !pointInRect(worldPt, {
      x: b.x + band,
      y: b.y + band,
      width: b.width - band * 2,
      height: b.height - band * 2,
    });
  }

  const bounds = getElementBounds(el);
  if (el.type === "shape") {
    const isFilled = el.fillColor !== "transparent" && el.fillColor.length > 0;
    if (el.shapeKind === "ellipse") {
      const rx = Math.max(1, bounds.width / 2);
      const ry = Math.max(1, bounds.height / 2);
      const cx = bounds.x + rx;
      const cy = bounds.y + ry;
      const norm = ((worldPt.x - cx) ** 2) / (rx ** 2) + ((worldPt.y - cy) ** 2) / (ry ** 2);
      if (isFilled) return norm <= 1.08;
      return Math.abs(Math.sqrt(norm) - 1) * Math.min(rx, ry) <= tol + el.strokeWidth;
    }
    if (el.shapeKind === "diamond") {
      const rx = Math.max(1, bounds.width / 2);
      const ry = Math.max(1, bounds.height / 2);
      const cx = bounds.x + rx;
      const cy = bounds.y + ry;
      const manhattan = Math.abs(worldPt.x - cx) / rx + Math.abs(worldPt.y - cy) / ry;
      if (isFilled) return manhattan <= 1.05;
      return Math.abs(manhattan - 1) * Math.min(rx, ry) <= tol + el.strokeWidth;
    }
    // Rectangle
    if (isFilled) return pointInRect(worldPt, bounds, tol / 2);
    const inOuter = pointInRect(worldPt, bounds, tol);
    const inInner = pointInRect(worldPt, bounds, -tol - el.strokeWidth);
    return inOuter && !inInner;
  }

  return pointInRect(worldPt, bounds, 2 / Math.max(0.25, zoom));
}

export function resizeRect(
  startRect: Rect,
  handle: HandleId,
  dx: number,
  dy: number,
  lockAspect = false
): Rect {
  let { x, y, width, height } = startRect;
  const aspect = startRect.height > 0 ? startRect.width / startRect.height : 1;

  if (handle.includes("e")) width = Math.max(24, startRect.width + dx);
  if (handle.includes("s")) height = Math.max(24, startRect.height + dy);
  if (handle.includes("w")) {
    const nextW = Math.max(24, startRect.width - dx);
    x = startRect.x + (startRect.width - nextW);
    width = nextW;
  }
  if (handle.includes("n")) {
    const nextH = Math.max(24, startRect.height - dy);
    y = startRect.y + (startRect.height - nextH);
    height = nextH;
  }

  if (lockAspect && (handle === "nw" || handle === "ne" || handle === "sw" || handle === "se")) {
    const adjustedH = Math.max(24, width / aspect);
    if (handle.includes("n")) {
      y = startRect.y + (startRect.height - adjustedH);
    }
    height = adjustedH;
  }

  return { x, y, width, height };
}

export function handleCursor(handle: HandleId | null): string {
  switch (handle) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    default:
      return "default";
  }
}
