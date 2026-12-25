import type { PdfHighlightRect } from "../../shared/canvas";

const MAX_SNIP_EDGE = 1800;

export interface ClientRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Pick the page a dragged rectangle belongs to (largest overlap) and express the clipped
 * rectangle as page fractions. Returns null for tiny or off-page drags.
 */
export function resolveSnipRect(
  sel: ClientRectLike,
  pages: Iterable<[number, ClientRectLike]>
): PdfHighlightRect | null {
  let best: { page: number; rect: ClientRectLike; area: number; box: ClientRectLike } | null = null;
  for (const [page, box] of pages) {
    const left = Math.max(sel.left, box.left);
    const top = Math.max(sel.top, box.top);
    const right = Math.min(sel.right, box.right);
    const bottom = Math.min(sel.bottom, box.bottom);
    const area = Math.max(0, right - left) * Math.max(0, bottom - top);
    if (area > 0 && (!best || area > best.area)) best = { page, rect: { left, top, right, bottom }, area, box };
  }
  if (!best) return null;
  const { rect, box } = best;
  if (rect.right - rect.left < 12 || rect.bottom - rect.top < 12) return null;
  const pw = box.right - box.left;
  const ph = box.bottom - box.top;
  return {
    page: best.page,
    x: (rect.left - box.left) / pw,
    y: (rect.top - box.top) / ph,
    w: (rect.right - rect.left) / pw,
    h: (rect.bottom - rect.top) / ph,
  };
}

/** Crop a region (page fractions) out of an already-rendered page canvas into a PNG. */
export function cropPageCanvas(canvas: HTMLCanvasElement, r: PdfHighlightRect): Promise<Blob | null> {
  const sx = Math.round(r.x * canvas.width);
  const sy = Math.round(r.y * canvas.height);
  const sw = Math.max(1, Math.round(r.w * canvas.width));
  const sh = Math.max(1, Math.round(r.h * canvas.height));
  const scale = Math.min(1, MAX_SNIP_EDGE / Math.max(sw, sh));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(sw * scale));
  out.height = Math.max(1, Math.round(sh * scale));
  const ctx = out.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
  return new Promise((resolve) => out.toBlob((b) => resolve(b), "image/png"));
}
