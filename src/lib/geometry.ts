import type { CameraState, CanvasElement } from "../../shared/canvas";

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

export function getElementBounds(el: CanvasElement): Rect {
  if (el.type === "stroke" || el.type === "connector") {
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

export function hitTestHandle(worldPt: Point, rect: Rect, zoom: number): HandleId | null {
  const radius = 8 / Math.max(0.25, zoom);
  for (const handle of getResizeHandles(rect)) {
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

  if (el.type === "stroke" || el.type === "connector") {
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
