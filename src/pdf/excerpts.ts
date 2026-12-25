import type { CanvasElement, ExcerptElement, PdfHighlight } from "../../shared/canvas";

export const EXCERPT_WIDTH = 300;
const EXCERPT_GAP_X = 48;
const EXCERPT_GAP_Y = 16;

/** Card size from text length (≈37 chars per line at 13.5px in a 300px card), capped so long quotes clamp. */
export function estimateExcerptSize(text: string, hasImage = false): { width: number; height: number } {
  if (hasImage) return { width: EXCERPT_WIDTH, height: 250 };
  const lines = Math.max(1, Math.min(12, Math.ceil(text.length / 37)));
  return { width: EXCERPT_WIDTH, height: 64 + lines * 20 };
}

/**
 * Where a new excerpt card goes: in a column to the right of the book's PDF card, stacked under
 * earlier excerpts from the same book; otherwise centred on `fallbackCenter`.
 */
export function computeExcerptPlacement(
  elements: Record<string, CanvasElement>,
  zOrder: readonly string[],
  assetId: string,
  size: { width: number; height: number },
  fallbackCenter: { x: number; y: number }
): { x: number; y: number } {
  let pdf: CanvasElement | undefined;
  for (const id of zOrder) {
    const el = elements[id];
    if (el?.type === "pdf" && el.assetId === assetId) {
      pdf = el;
      break;
    }
  }
  if (!pdf) {
    return { x: fallbackCenter.x - size.width / 2, y: fallbackCenter.y - size.height / 2 };
  }
  const colX = pdf.x + pdf.width + EXCERPT_GAP_X;
  let bottom = -Infinity;
  for (const el of Object.values(elements)) {
    if (el.type === "excerpt" && el.assetId === assetId && Math.abs(el.x - colX) < 2) {
      bottom = Math.max(bottom, el.y + el.height);
    }
  }
  return { x: colX, y: bottom === -Infinity ? pdf.y : bottom + EXCERPT_GAP_Y };
}

export function buildExcerptElement(
  highlight: PdfHighlight,
  sourceTitle: string,
  position: { x: number; y: number },
  size: { width: number; height: number }
): ExcerptElement {
  const now = new Date().toISOString();
  return {
    id: `excerpt-${crypto.randomUUID().slice(0, 8)}`,
    type: "excerpt",
    x: position.x,
    y: position.y,
    width: size.width,
    height: size.height,
    opacity: 1,
    assetId: highlight.assetId,
    highlightId: highlight.id,
    page: highlight.page,
    text: highlight.text,
    color: highlight.color,
    sourceTitle,
    note: highlight.note,
    imageAssetId: highlight.imageAssetId,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Highlight id -> number of excerpt cards for one asset. Memoized on the elements object identity,
 * so store selectors calling it on every update (e.g. camera moves) stay O(1) between edits.
 */
const cardCountCache = new Map<string, { elements: Record<string, CanvasElement>; key: string; counts: Map<string, number> }>();

export function excerptCardCounts(
  elements: Record<string, CanvasElement> | undefined,
  assetId: string
): { key: string; counts: Map<string, number> } {
  if (!elements) return { key: "", counts: new Map() };
  const cached = cardCountCache.get(assetId);
  if (cached && cached.elements === elements) return cached;
  const counts = new Map<string, number>();
  for (const el of Object.values(elements)) {
    if (el.type === "excerpt" && el.assetId === assetId && el.highlightId) {
      counts.set(el.highlightId, (counts.get(el.highlightId) ?? 0) + 1);
    }
  }
  const key = [...counts.entries()].map(([k, v]) => `${k}:${v}`).sort().join(",");
  const entry = { elements, key, counts };
  // Keep the cache bounded to the readers actually open
  if (cardCountCache.size > 8) cardCountCache.clear();
  cardCountCache.set(assetId, entry);
  return entry;
}
