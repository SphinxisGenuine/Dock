import type { CanvasElement, FrameColor, FrameElement } from "../../shared/canvas";
import type { Rect } from "../lib/geometry";

/** Title label is drawn at a constant on-screen size so boards stay legible when zoomed out. */
export const FRAME_TITLE_FONT_PX = 12;
export const FRAME_TITLE_HEIGHT_PX = 22;
export const FRAME_TITLE_GAP_PX = 6;
export const FRAME_TITLE_PAD_X_PX = 8;
/** Height (world units) of a collapsed frame's title bar. */
export const FRAME_COLLAPSED_HEIGHT = 52;
export const FRAME_DEFAULT_WIDTH = 640;
export const FRAME_DEFAULT_HEIGHT = 420;
export const FRAME_WRAP_PADDING = 40;

export const FRAME_COLOR_ORDER: FrameColor[] = ["gray", "blue", "green", "yellow", "red", "purple"];

interface FrameSwatch {
  /** Solid accent: border, title chip, minimap outline. */
  accent: string;
  fillLight: string;
  fillDark: string;
}

export const FRAME_COLORS: Record<FrameColor, FrameSwatch> = {
  gray: { accent: "#64748b", fillLight: "rgba(100,116,139,0.07)", fillDark: "rgba(148,163,184,0.07)" },
  blue: { accent: "#2563eb", fillLight: "rgba(37,99,235,0.07)", fillDark: "rgba(96,165,250,0.09)" },
  green: { accent: "#16a34a", fillLight: "rgba(22,163,74,0.07)", fillDark: "rgba(74,222,128,0.08)" },
  yellow: { accent: "#ca8a04", fillLight: "rgba(234,179,8,0.09)", fillDark: "rgba(250,204,21,0.08)" },
  red: { accent: "#dc2626", fillLight: "rgba(220,38,38,0.06)", fillDark: "rgba(248,113,113,0.08)" },
  purple: { accent: "#9333ea", fillLight: "rgba(147,51,234,0.06)", fillDark: "rgba(192,132,252,0.08)" },
};

export function isFrame(el: CanvasElement | undefined | null): el is FrameElement {
  return el?.type === "frame";
}

export function frameTitleText(frame: FrameElement): string {
  return frame.title.trim() || "Untitled frame";
}

/** Rendered bounds of a frame body (collapsed frames shrink to a title bar). */
export function getFrameBodyRect(frame: FrameElement): Rect {
  return {
    x: frame.x,
    y: frame.y,
    width: frame.width,
    height: frame.collapsed ? FRAME_COLLAPSED_HEIGHT : frame.height,
  };
}

/**
 * World-space rect of the title chip sitting above the frame's top-left corner.
 * `textWidthPx` is the measured title width in screen pixels.
 */
export function getFrameTitleRect(frame: FrameElement, zoom: number, textWidthPx: number): Rect {
  const z = Math.max(0.05, zoom);
  const h = FRAME_TITLE_HEIGHT_PX / z;
  const w = Math.min(frame.width * z, textWidthPx + FRAME_TITLE_PAD_X_PX * 2) / z;
  return { x: frame.x, y: frame.y - h - FRAME_TITLE_GAP_PX / z, width: Math.max(w, 24 / z), height: h };
}

function center(el: CanvasElement, bounds: Rect): { x: number; y: number } {
  void el;
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

function containsPoint(r: Rect, p: { x: number; y: number }): boolean {
  return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

/**
 * Smallest expanded frame whose body contains the element's center, or undefined.
 * Frames never nest, and collapsed frames do not accept new members.
 */
export function findContainingFrame(
  el: CanvasElement,
  bounds: Rect,
  frames: FrameElement[]
): string | undefined {
  if (el.type === "frame") return undefined;
  const c = center(el, bounds);
  let best: FrameElement | undefined;
  for (const f of frames) {
    if (f.collapsed) continue;
    if (!containsPoint(f, c)) continue;
    if (!best || f.width * f.height < best.width * best.height) best = f;
  }
  return best?.id;
}

/** Ids of all members of a frame. */
export function getFrameMemberIds(elements: Record<string, CanvasElement>, frameId: string): string[] {
  const out: string[] = [];
  for (const el of Object.values(elements)) {
    if (el.frameId === frameId) out.push(el.id);
  }
  return out;
}

/**
 * Recompute `frameId` for the given element ids from geometry. Returns only the changes.
 * Members of collapsed frames are left alone (they are hidden and cannot be dropped elsewhere).
 */
export function computeMembershipPatches(
  elements: Record<string, CanvasElement>,
  ids: Iterable<string>,
  getBounds: (el: CanvasElement) => Rect
): Array<{ id: string; frameId: string | undefined }> {
  const frames = Object.values(elements).filter(isFrame);
  const patches: Array<{ id: string; frameId: string | undefined }> = [];
  for (const id of ids) {
    const el = elements[id];
    if (!el || el.type === "frame") continue;
    const current = el.frameId && isFrame(elements[el.frameId]) ? el.frameId : undefined;
    if (current && (elements[current] as FrameElement).collapsed) continue;
    const next = findContainingFrame(el, getBounds(el), frames);
    if (next !== el.frameId) patches.push({ id, frameId: next });
  }
  return patches;
}

/**
 * Ids hidden because they belong to a collapsed frame, plus connectors attached to a hidden element.
 */
export function computeHiddenIds(elements: Record<string, CanvasElement>): Set<string> {
  const hidden = new Set<string>();
  let anyCollapsed = false;
  for (const el of Object.values(elements)) {
    if (el.type === "frame" && el.collapsed) {
      anyCollapsed = true;
      break;
    }
  }
  if (!anyCollapsed) return hidden;
  for (const el of Object.values(elements)) {
    if (!el.frameId) continue;
    const f = elements[el.frameId];
    if (f?.type === "frame" && f.collapsed) hidden.add(el.id);
  }
  for (const el of Object.values(elements)) {
    if (el.type !== "connector" || hidden.has(el.id)) continue;
    const s = el.startBinding?.elementId;
    const e = el.endBinding?.elementId;
    if ((s && hidden.has(s)) || (e && hidden.has(e))) hidden.add(el.id);
  }
  return hidden;
}

/** Frames sorted in reading order (top-to-bottom, then left-to-right in rows). */
export function sortFramesReadingOrder(frames: FrameElement[]): FrameElement[] {
  return [...frames].sort((a, b) => {
    const rowTol = Math.min(a.height, b.height) * 0.5;
    if (Math.abs(a.y - b.y) > rowTol) return a.y - b.y;
    return a.x - b.x;
  });
}
