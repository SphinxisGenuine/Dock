import type { HighlightColor, PdfHighlight, PdfHighlightRect } from "../../shared/canvas";

export const HIGHLIGHT_COLOR_ORDER: HighlightColor[] = ["yellow", "green", "blue", "pink", "purple"];

/** `fill` is drawn over the page; `solid` is used for chips, card accents and list markers. */
export const HIGHLIGHT_COLORS: Record<HighlightColor, { fill: string; fillDark: string; solid: string }> = {
  yellow: { fill: "rgba(250, 204, 21, 0.42)", fillDark: "rgba(250, 204, 21, 0.3)", solid: "#eab308" },
  green: { fill: "rgba(74, 222, 128, 0.4)", fillDark: "rgba(74, 222, 128, 0.28)", solid: "#22c55e" },
  blue: { fill: "rgba(96, 165, 250, 0.4)", fillDark: "rgba(96, 165, 250, 0.3)", solid: "#3b82f6" },
  pink: { fill: "rgba(244, 114, 182, 0.4)", fillDark: "rgba(244, 114, 182, 0.3)", solid: "#ec4899" },
  purple: { fill: "rgba(192, 132, 252, 0.4)", fillDark: "rgba(192, 132, 252, 0.3)", solid: "#a855f7" },
};

const EMPTY: PdfHighlight[] = [];
export const EMPTY_HIGHLIGHTS: readonly PdfHighlight[] = EMPTY;

/**
 * Normalize text copied out of a PDF text layer: re-join words hyphenated across line breaks,
 * collapse whitespace/newlines, and trim.
 */
export function cleanExcerptText(raw: string): string {
  return raw
    .replace(/\u00ad/g, "") // soft hyphens
    .replace(/([A-Za-z\u00C0-\u024F])-\s*\n\s*([a-z\u00DF-\u024F])/g, "$1$2") // hyphenated line breaks
    .replace(/\s+/g, " ")
    .trim();
}

interface BoxLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Merge per-span selection boxes into one box per visual line (fewer DOM nodes, cleaner look).
 * Boxes on the same line (large vertical overlap) that touch or nearly touch are joined.
 */
export function mergeLineBoxes<T extends BoxLike>(boxes: T[], gapTolerance = 6): BoxLike[] {
  const sorted = boxes
    .filter((b) => b.width > 0.5 && b.height > 0.5)
    .map((b) => ({ left: b.left, top: b.top, width: b.width, height: b.height }))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const out: BoxLike[] = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last) {
      const overlap = Math.min(last.top + last.height, b.top + b.height) - Math.max(last.top, b.top);
      const sameLine = overlap > Math.min(last.height, b.height) * 0.5;
      const gap = b.left - (last.left + last.width);
      if (sameLine && gap <= gapTolerance && b.left + b.width >= last.left - gapTolerance) {
        const left = Math.min(last.left, b.left);
        const top = Math.min(last.top, b.top);
        const right = Math.max(last.left + last.width, b.left + b.width);
        const bottom = Math.max(last.top + last.height, b.top + b.height);
        last.left = left;
        last.top = top;
        last.width = right - left;
        last.height = bottom - top;
        continue;
      }
    }
    out.push(b);
  }
  return out;
}

/**
 * Convert a DOM selection range into page-relative highlight rects.
 * `pages` maps page number -> the page wrapper element (same box as the rendered page canvas).
 */
export function rangeToHighlightRects(range: Range, pages: Map<number, HTMLElement>): PdfHighlightRect[] {
  const clientRects = Array.from(range.getClientRects());
  const out: PdfHighlightRect[] = [];
  for (const [page, el] of pages) {
    const pr = el.getBoundingClientRect();
    if (pr.width <= 0 || pr.height <= 0) continue;
    const onPage = clientRects.filter(
      (r) => r.width > 0 && r.left < pr.right && r.right > pr.left && r.top < pr.bottom && r.bottom > pr.top
    );
    for (const b of mergeLineBoxes(onPage)) {
      const x = Math.max(0, (b.left - pr.left) / pr.width);
      const y = Math.max(0, (b.top - pr.top) / pr.height);
      const w = Math.min(1 - x, b.width / pr.width);
      const h = Math.min(1 - y, b.height / pr.height);
      if (w > 0 && h > 0) out.push({ page, x, y, w, h });
    }
  }
  return out;
}

/** Topmost highlight under a page-relative point (most recent wins). */
export function hitTestHighlight(
  highlights: readonly PdfHighlight[],
  page: number,
  nx: number,
  ny: number
): PdfHighlight | null {
  for (let i = highlights.length - 1; i >= 0; i -= 1) {
    const h = highlights[i]!;
    for (const r of h.rects) {
      if (r.page === page && nx >= r.x && nx <= r.x + r.w && ny >= r.y && ny <= r.y + r.h) return h;
    }
  }
  return null;
}

/** Reading order: page, then vertical position of the first box. */
export function sortHighlights(list: readonly PdfHighlight[]): PdfHighlight[] {
  const firstY = (h: PdfHighlight) => h.rects.find((r) => r.page === h.page)?.y ?? 0;
  return [...list].sort((a, b) => a.page - b.page || firstY(a) - firstY(b));
}

/** Markdown export of a book's highlights (for a note card or the clipboard). */
export function highlightsToMarkdown(title: string, list: readonly PdfHighlight[]): string {
  const lines = [`## Highlights: ${title}`, ""];
  for (const h of sortHighlights(list)) {
    if (h.kind === "area") {
      lines.push(`> *[figure snip]*`, `> (p. ${h.page})`);
    } else {
      lines.push(`> ${h.text}`, `> (p. ${h.page})`);
    }
    if (h.note?.trim()) lines.push("", h.note.trim());
    lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}
