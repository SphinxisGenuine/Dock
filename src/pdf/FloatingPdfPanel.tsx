import { useRef } from "react";
import type { PdfReadingState } from "../../shared/canvas";
import { useTabsStore, type FloatingPdfState } from "../store/tabsStore";
import { MarkdownReader } from "../components/MarkdownReader";
import { PdfReader } from "./PdfReader";

interface FloatingPdfPanelProps {
  floating: FloatingPdfState;
  initialState: PdfReadingState;
  onStateChange: (patch: Partial<PdfReadingState>) => void;
}

export function FloatingPdfPanel({
  floating,
  initialState,
  onStateChange,
}: FloatingPdfPanelProps) {
  const expandFloatingToTab = useTabsStore((s) => s.expandFloatingToTab);
  const closeFloating = useTabsStore((s) => s.closeFloating);
  const setFloatingDock = useTabsStore((s) => s.setFloatingDock);
  const updateFloatingRect = useTabsStore((s) => s.updateFloatingRect);

  const dragRef = useRef<{ startX: number; startY: number; x: number; y: number } | null>(null);
  const resizeRef = useRef<{ startX: number; startY: number; w: number; h: number } | null>(null);

  const onDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (floating.dock !== "float") return;
    if ((e.target as HTMLElement).closest("button, input, a")) return;
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startY: e.clientY, x: floating.x, y: floating.y };
    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      updateFloatingRect({
        x: Math.max(8, d.x + (ev.clientX - d.startX)),
        y: Math.max(48, d.y + (ev.clientY - d.startY)),
      });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const onResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      w: floating.width,
      h: floating.height,
    };
    const onMove = (ev: PointerEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      updateFloatingRect({
        width: Math.max(360, r.w + (ev.clientX - r.startX)),
        height: Math.max(320, r.h + (ev.clientY - r.startY)),
      });
    };
    const onUp = () => {
      resizeRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const panelStyle: React.CSSProperties =
    floating.dock === "left"
      ? { position: "absolute", top: 0, bottom: 0, left: 0, width: "min(48vw, 720px)", zIndex: 35 }
      : floating.dock === "right"
        ? { position: "absolute", top: 0, bottom: 0, right: 0, width: "min(48vw, 720px)", zIndex: 35 }
        : {
            position: "fixed",
            left: floating.x,
            top: floating.y,
            width: floating.width,
            height: floating.height,
            borderRadius: 12,
            zIndex: 45,
          };

  return (
    <div
      style={{
        ...panelStyle,
        overflow: "hidden",
        boxShadow: "var(--shadow-lg)",
        border: "1px solid var(--border-subtle)",
        background: "var(--bg-surface-solid)",
      }}
    >
      {floating.kind === "markdown" ? (
        <MarkdownReader
          assetId={floating.assetId}
          fileName={floating.title}
          mode="floating"
          onToggleMode={expandFloatingToTab}
          onDock={(d) => setFloatingDock(d === floating.dock ? "float" : d)}
          onClose={closeFloating}
          dragHandleProps={{ onPointerDown: onDragStart }}
        />
      ) : (
        <PdfReader
          assetId={floating.assetId}
          fileName={floating.title}
          initialState={initialState}
          mode="floating"
          onStateChange={onStateChange}
          onToggleMode={expandFloatingToTab}
          onDock={(d) => setFloatingDock(d === floating.dock ? "float" : d)}
          onClose={closeFloating}
          dragHandleProps={{ onPointerDown: onDragStart }}
        />
      )}

      {floating.dock === "float" && (
        <div
          onPointerDown={onResizeStart}
          title="Drag to resize"
          style={{
            position: "absolute",
            right: 0,
            bottom: 0,
            width: 18,
            height: 18,
            cursor: "nwse-resize",
            background: "linear-gradient(135deg, transparent 50%, rgba(127,127,127,0.4) 50%)",
            borderBottomRightRadius: 12,
          }}
        />
      )}
    </div>
  );
}
