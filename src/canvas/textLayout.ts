import type { CanvasElement, TextElement } from "../../shared/canvas";

/**
 * One text layout for standalone text elements, shared by the canvas renderer, the inline
 * editor and resizing, so the selection box always hugs what is drawn and editing never
 * moves or reflows the text.
 *
 * Two sizing modes:
 * - auto width (default): the box is as wide as the longest line; lines never wrap.
 * - fixed width (`fixedWidth: true`, set by dragging a side handle): lines wrap at the width
 *   the user chose; only the height follows the content.
 */

export const TEXT_PAD = 2;
export const TEXT_LINE_HEIGHT = 1.38;
/** Extra room past the longest line so the caret never scrolls the editor sideways. */
const CARET_SLACK = 2;
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 200;

export type TextStyleInput = Pick<
  TextElement,
  "text" | "fontSize" | "fontFamily" | "bold" | "italic" | "width" | "fixedWidth"
>;

export function textFontFamily(family: TextElement["fontFamily"]): string {
  switch (family) {
    case "hand":
      return '"Segoe Print", "Comic Sans MS", "Bradley Hand", cursive';
    case "serif":
      return 'Georgia, "Times New Roman", serif';
    case "mono":
      return "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
    default:
      return 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif';
  }
}

export function textFont(el: Pick<TextElement, "fontSize" | "fontFamily" | "bold" | "italic">): string {
  return `${el.italic ? "italic " : ""}${el.bold ? "700 " : "400 "}${el.fontSize}px ${textFontFamily(el.fontFamily)}`;
}

let measureCtx: CanvasRenderingContext2D | null = null;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (measureCtx) return measureCtx;
  if (typeof document === "undefined") return null;
  measureCtx = document.createElement("canvas").getContext("2d");
  return measureCtx;
}

function measure(ctx: CanvasRenderingContext2D | null, s: string, fontSize: number): number {
  return ctx ? ctx.measureText(s).width : s.length * fontSize * 0.6;
}

/** Split one paragraph into lines no wider than maxWidth, breaking inside a word only when it alone is too wide. */
function wrapParagraph(ctx: CanvasRenderingContext2D | null, para: string, maxWidth: number, fontSize: number): string[] {
  if (!para) return [""];
  const out: string[] = [];
  let current = "";
  for (const part of para.split(/(\s+)/)) {
    if (!part) continue;
    const candidate = current + part;
    if (measure(ctx, candidate, fontSize) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (/^\s+$/.test(part)) {
      // Trailing whitespace hangs past the edge instead of starting the next line
      out.push(current);
      current = "";
      continue;
    }
    if (current) out.push(current.trimEnd());
    current = "";
    // Word wider than the box: hard-break it by characters
    let chunk = "";
    for (const ch of part) {
      if (chunk && measure(ctx, chunk + ch, fontSize) > maxWidth) {
        out.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    current = chunk;
  }
  out.push(current);
  return out;
}

export interface TextLayout {
  lines: string[];
  /** Box size, padding included. */
  width: number;
  height: number;
  lineHeight: number;
}

/**
 * Lay text out. When `wrapAt` is given, lines wrap at that box width; otherwise the box takes the
 * natural width of the longest line.
 */
export function layoutText(el: TextStyleInput, wrapAt?: number): TextLayout {
  const ctx = getMeasureCtx();
  if (ctx) ctx.font = textFont(el);
  const lineHeight = el.fontSize * TEXT_LINE_HEIGHT;
  const paragraphs = el.text.split("\n");
  let lines: string[];
  let width: number;
  if (wrapAt !== undefined) {
    const inner = Math.max(1, wrapAt - TEXT_PAD * 2 - CARET_SLACK);
    lines = paragraphs.flatMap((p) => wrapParagraph(ctx, p, inner, el.fontSize));
    width = wrapAt;
  } else {
    lines = paragraphs;
    const longest = lines.reduce((max, l) => Math.max(max, measure(ctx, l, el.fontSize)), 0);
    width = Math.ceil(Math.max(longest, el.fontSize * 0.6) + TEXT_PAD * 2 + CARET_SLACK);
  }
  const height = Math.ceil(Math.max(1, lines.length) * lineHeight + TEXT_PAD * 2);
  return { lines, width, height, lineHeight };
}

/** The box a text element should have for its current content and style. */
export function fitTextBox(el: TextStyleInput): { width: number; height: number } {
  const layout = layoutText(el, el.fixedWidth ? el.width : undefined);
  return { width: layout.width, height: layout.height };
}

/** Lines as drawn: wrapped at the element's stored width (auto-width boxes never wrap, they fit). */
export function layoutForRender(el: TextStyleInput): TextLayout {
  return layoutText(el, el.width);
}

export function clampFontSize(size: number): number {
  return Math.round(Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size)) * 2) / 2;
}

/**
 * Boards saved before this layout existed sized text from a character-count guess, so their
 * boxes don't hug the text. Correct the heights in memory (the next save keeps the fix).
 */
export function normalizeTextHeights<T extends { elements: Record<string, CanvasElement> }>(doc: T): T {
  let elements: Record<string, CanvasElement> | null = null;
  for (const el of Object.values(doc.elements)) {
    if (el.type !== "text") continue;
    const { height } = layoutForRender(el);
    if (Math.abs(height - el.height) > 1) {
      elements ??= { ...doc.elements };
      elements[el.id] = { ...el, height };
    }
  }
  return elements ? { ...doc, elements } : doc;
}
