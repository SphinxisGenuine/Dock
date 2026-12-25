import { memo, useEffect, useRef, useState } from "react";
import { Copy, Highlighter, LayoutDashboard, Trash2 } from "lucide-react";
import type { HighlightColor, PdfHighlight } from "../../shared/canvas";
import { HIGHLIGHT_COLORS, HIGHLIGHT_COLOR_ORDER } from "./highlights";

export interface PageHighlightBox {
  id: string;
  color: HighlightColor;
  x: number;
  y: number;
  w: number;
  h: number;
  area?: boolean;
}

/**
 * Highlight boxes for one page, positioned in percentages so they follow zoom/resize with zero
 * re-rendering of the page bitmap. Sits under the (transparent) text layer so selection still works.
 */
export const HighlightLayer = memo(function HighlightLayer({
  boxes,
  dark,
  flashId,
}: {
  boxes: readonly PageHighlightBox[];
  dark: boolean;
  flashId: string | null;
}) {
  if (boxes.length === 0) return null;
  return (
    <div
      aria-hidden
      style={{
        position: "absolute",
        inset: 0,
        pointerEvents: "none",
        mixBlendMode: dark ? "normal" : "multiply",
      }}
    >
      {boxes.map((b, i) => (
        <div
          key={`${b.id}-${i}`}
          className={b.id === flashId ? "pdf-hl-flash" : undefined}
          style={{
            position: "absolute",
            left: `${b.x * 100}%`,
            top: `${b.y * 100}%`,
            width: `${b.w * 100}%`,
            height: `${b.h * 100}%`,
            background: b.area
              ? "transparent"
              : dark
                ? HIGHLIGHT_COLORS[b.color].fillDark
                : HIGHLIGHT_COLORS[b.color].fill,
            border: b.area ? `2px dashed ${HIGHLIGHT_COLORS[b.color].solid}` : undefined,
            borderRadius: b.area ? 4 : 2,
          }}
        />
      ))}
    </div>
  );
});

/**
 * Rubber-band rectangle over the reader stage for area snips. Fixed to the stage's box so the
 * header stays usable; the wheel still scrolls the stage underneath.
 */
export function SnipOverlay({
  stage,
  busy,
  onSnip,
  onCancel,
}: {
  stage: HTMLElement;
  busy: boolean;
  onSnip: (rect: { left: number; top: number; right: number; bottom: number }) => void;
  onCancel: () => void;
}) {
  const [box, setBox] = useState(() => stage.getBoundingClientRect());
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  useEffect(() => {
    const update = () => setBox(stage.getBoundingClientRect());
    const ro = new ResizeObserver(update);
    ro.observe(stage);
    window.addEventListener("resize", update);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [stage, onCancel]);

  const sel = drag
    ? {
        left: Math.min(drag.x0, drag.x1),
        top: Math.min(drag.y0, drag.y1),
        right: Math.max(drag.x0, drag.x1),
        bottom: Math.max(drag.y0, drag.y1),
      }
    : null;

  return (
    <div
      onPointerDown={(e) => {
        if (e.button !== 0 || busy) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY });
      }}
      onPointerMove={(e) => {
        if (drag) setDrag({ ...drag, x1: e.clientX, y1: e.clientY });
      }}
      onPointerUp={() => {
        if (sel) onSnip(sel);
        setDrag(null);
      }}
      onWheel={(e) => stage.scrollBy({ left: e.deltaX, top: e.deltaY })}
      style={{
        position: "fixed",
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        zIndex: 70,
        cursor: busy ? "progress" : "crosshair",
        background: "rgba(15, 23, 42, 0.08)",
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 10,
          left: "50%",
          transform: "translateX(-50%)",
          padding: "5px 10px",
          borderRadius: 8,
          background: "rgba(15, 23, 42, 0.86)",
          color: "#fff",
          fontSize: 11.5,
          fontWeight: 600,
          pointerEvents: "none",
          whiteSpace: "nowrap",
        }}
      >
        {busy ? "Adding snip…" : "Drag over a figure or table to snip it · Esc to cancel"}
      </div>
      {sel && (
        <div
          style={{
            position: "absolute",
            left: sel.left - box.left,
            top: sel.top - box.top,
            width: sel.right - sel.left,
            height: sel.bottom - sel.top,
            border: "2px solid var(--accent)",
            background: "rgba(37, 99, 235, 0.1)",
            borderRadius: 3,
            pointerEvents: "none",
          }}
        />
      )}
    </div>
  );
}

interface Palette {
  surface: string;
  text: string;
  muted: string;
  border: string;
}

function ColorDots({
  active,
  onPick,
  size = 16,
}: {
  active?: HighlightColor;
  onPick: (c: HighlightColor) => void;
  size?: number;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
      {HIGHLIGHT_COLOR_ORDER.map((c) => (
        <button
          key={c}
          onMouseDown={(e) => e.preventDefault() /* keep the text selection alive */}
          onClick={() => onPick(c)}
          title={`Highlight ${c}`}
          aria-label={`Highlight ${c}`}
          style={{
            width: size,
            height: size,
            borderRadius: "50%",
            padding: 0,
            cursor: "pointer",
            background: HIGHLIGHT_COLORS[c].solid,
            border: active === c ? "2px solid var(--text-primary)" : "2px solid transparent",
            boxShadow: "0 0 0 1px rgba(0,0,0,0.12)",
          }}
        />
      ))}
    </div>
  );
}

const floatingStyle = (palette: Palette): React.CSSProperties => ({
  position: "fixed",
  zIndex: 80,
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "6px 8px",
  borderRadius: 10,
  background: palette.surface,
  color: palette.text,
  border: `1px solid ${palette.border}`,
  boxShadow: "0 10px 30px rgba(0,0,0,0.22)",
  fontSize: 12,
});

function barBtn(palette: Palette): React.CSSProperties {
  return {
    height: 26,
    padding: "0 8px",
    borderRadius: 7,
    border: `1px solid ${palette.border}`,
    background: "transparent",
    color: palette.text,
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    fontSize: 11.5,
    fontWeight: 600,
    cursor: "pointer",
  };
}

/** Clamp a fixed-position popup so it stays on screen. */
function place(anchor: { x: number; y: number }, w: number, h: number) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let top = anchor.y + 10;
  if (top + h > vh - 8) top = Math.max(8, anchor.y - h - 14);
  return { left: Math.min(Math.max(8, anchor.x - w / 2), vw - w - 8), top };
}

/** Floating bar shown under a fresh text selection. */
export function SelectionToolbar({
  anchor,
  palette,
  lastColor,
  onHighlight,
  onCopy,
  onSendToCanvas,
  onDragToCanvasStart,
}: {
  anchor: { x: number; y: number };
  palette: Palette;
  lastColor: HighlightColor;
  onHighlight: (c: HighlightColor) => void;
  onCopy: () => void;
  onSendToCanvas?: () => void;
  onDragToCanvasStart?: (e: React.DragEvent) => void;
}) {
  const pos = place(anchor, onSendToCanvas ? 360 : 230, 40);
  return (
    <div
      role="toolbar"
      aria-label="Highlight selection"
      style={{ ...floatingStyle(palette), ...pos }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <Highlighter size={14} style={{ opacity: 0.7 }} />
      <ColorDots active={lastColor} onPick={onHighlight} />
      <span style={{ width: 1, height: 18, background: palette.border }} />
      {onSendToCanvas && (
        <button
          style={barBtn(palette)}
          onClick={onSendToCanvas}
          draggable={Boolean(onDragToCanvasStart)}
          onDragStart={onDragToCanvasStart}
          title="Highlight and add as an excerpt card on the canvas (drag onto the canvas to place it)"
        >
          <LayoutDashboard size={13} />
          To canvas
        </button>
      )}
      <button style={barBtn(palette)} onClick={onCopy} title="Copy text">
        <Copy size={12} />
      </button>
    </div>
  );
}

/** Popover for an existing highlight: recolour, note, copy, delete, send to canvas. */
export function HighlightPopover({
  highlight,
  anchor,
  palette,
  onClose,
  onRecolor,
  onNote,
  onCopy,
  onDelete,
  onSendToCanvas,
  onCardCount,
}: {
  highlight: PdfHighlight;
  anchor: { x: number; y: number };
  palette: Palette;
  onClose: () => void;
  onRecolor: (c: HighlightColor) => void;
  onNote: (note: string) => void;
  onCopy: () => void;
  onDelete: () => void;
  onSendToCanvas?: () => void;
  onCardCount?: number;
}) {
  const [note, setNote] = useState(highlight.note ?? "");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pos = place(anchor, 300, 190);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose]);

  const commitNote = () => {
    if ((highlight.note ?? "") !== note.trim()) onNote(note.trim());
  };

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label="Highlight"
      style={{ ...floatingStyle(palette), ...pos, width: 300, flexDirection: "column", alignItems: "stretch", gap: 8 }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <ColorDots active={highlight.color} onPick={onRecolor} />
        <span style={{ marginLeft: "auto", color: palette.muted, fontSize: 11 }}>p. {highlight.page}</span>
      </div>
      {highlight.text && (
        <div
          style={{
            fontSize: 12,
            lineHeight: 1.45,
            maxHeight: 64,
            overflow: "hidden",
            color: palette.text,
            borderLeft: `3px solid ${HIGHLIGHT_COLORS[highlight.color].solid}`,
            paddingLeft: 8,
          }}
        >
          {highlight.text}
        </div>
      )}
      <textarea
        value={note}
        placeholder="Add a note…"
        onChange={(e) => setNote(e.target.value)}
        onBlur={commitNote}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            commitNote();
            onClose();
          }
        }}
        rows={2}
        style={{
          resize: "none",
          borderRadius: 7,
          border: `1px solid ${palette.border}`,
          background: "transparent",
          color: palette.text,
          padding: "6px 8px",
          fontSize: 12,
          fontFamily: "inherit",
          outline: "none",
        }}
      />
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        {onSendToCanvas && (
          <button style={barBtn(palette)} onClick={onSendToCanvas} title="Add as an excerpt card on the canvas">
            <LayoutDashboard size={13} />
            {onCardCount ? `On canvas (${onCardCount})` : "To canvas"}
          </button>
        )}
        {highlight.text && (
          <button style={barBtn(palette)} onClick={onCopy} title="Copy text">
            <Copy size={12} />
          </button>
        )}
        <button
          style={{ ...barBtn(palette), marginLeft: "auto", color: "var(--danger)" }}
          onClick={onDelete}
          title="Delete highlight (cards on the canvas are kept)"
        >
          <Trash2 size={12} />
        </button>
      </div>
    </div>
  );
}

/** Sidebar list of a book's highlights in reading order. */
export function HighlightsList({
  highlights,
  palette,
  currentPage,
  cardCounts,
  onJump,
  onDragStart,
}: {
  highlights: readonly PdfHighlight[];
  palette: Palette;
  currentPage: number;
  cardCounts?: ReadonlyMap<string, number>;
  onJump: (h: PdfHighlight) => void;
  onDragStart?: (h: PdfHighlight, e: React.DragEvent) => void;
}) {
  if (highlights.length === 0) {
    return (
      <div style={{ color: palette.muted, fontSize: 12, lineHeight: 1.5 }}>
        No highlights yet. Select text on a page and pick a colour.
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {highlights.map((h) => {
        const cards = cardCounts?.get(h.id) ?? 0;
        return (
          <button
            key={h.id}
            onClick={() => onJump(h)}
            draggable={Boolean(onDragStart)}
            onDragStart={onDragStart ? (e) => onDragStart(h, e) : undefined}
            title={onDragStart ? "Click to jump · drag onto the canvas to add a card" : "Jump to highlight"}
            style={{
              textAlign: "left",
              border: "none",
              borderLeft: `3px solid ${HIGHLIGHT_COLORS[h.color].solid}`,
              borderRadius: 6,
              padding: "6px 8px",
              background: h.page === currentPage ? "rgba(37,99,235,0.08)" : "transparent",
              color: palette.text,
              cursor: "pointer",
              display: "flex",
              flexDirection: "column",
              gap: 3,
            }}
          >
            <span
              style={{
                fontSize: 12,
                lineHeight: 1.4,
                display: "-webkit-box",
                WebkitLineClamp: 3,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }}
            >
              {h.kind === "area" ? <em style={{ color: palette.muted }}>Figure snip</em> : h.text}
            </span>
            <span style={{ fontSize: 10.5, color: palette.muted, display: "flex", gap: 6 }}>
              <span>p. {h.page}</span>
              {h.note && <span>· note</span>}
              {cards > 0 && <span>· on canvas</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
