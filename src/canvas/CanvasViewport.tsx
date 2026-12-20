import { useEffect, useRef, useState, type ReactNode } from "react";
import { useCanvasStore } from "../store/canvasStore";
import { CanvasEngine } from "./CanvasEngine";
import { ingestDrop, ingestPaste } from "./ingestion";

interface CanvasViewportProps {
  engine: CanvasEngine;
  renderOverlay?: (visibleIds: string[]) => ReactNode;
  children?: ReactNode;
}

export function CanvasViewport({ engine, renderOverlay, children }: CanvasViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  const document = useCanvasStore((s) => s.document);
  const selectedIds = useCanvasStore((s) => s.selectedIds);
  const theme = useCanvasStore((s) => s.theme);
  const activeTool = useCanvasStore((s) => s.activeTool);
  const editingId = useCanvasStore((s) => s.editingId);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    engine.mount(el, setVisibleIds);
    return () => engine.destroy();
  }, [engine]);

  useEffect(() => {
    if (!document) return;
    engine.sync({
      document,
      selectedIds,
      theme,
      activeTool,
      editingId,
    });
  }, [engine, document, selectedIds, theme, activeTool, editingId]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      ingestPaste(e, engine.getViewportCenterWorld());
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [engine]);

  const cam = document?.camera ?? { x: 0, y: 0, zoom: 1 };
  const zoomPct = Math.round(cam.zoom * 100);

  return (
    <div
      ref={containerRef}
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDraggingOver) setIsDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingOver(false);
        const rect = containerRef.current?.getBoundingClientRect();
        const screenPt = rect
          ? { x: e.clientX - rect.left, y: e.clientY - rect.top }
          : { x: 0, y: 0 };
        ingestDrop(e.nativeEvent, engine.screenToWorld(screenPt));
      }}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        userSelect: "none",
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          display: "block",
          width: "100%",
          height: "100%",
          touchAction: "none",
        }}
      />

      {renderOverlay && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              transformOrigin: "0 0",
              transform: `scale(${cam.zoom}) translate(${-cam.x}px, ${-cam.y}px)`,
              willChange: "transform",
            }}
          >
            {renderOverlay(visibleIds)}
          </div>
        </div>
      )}

      {isDraggingOver && (
        <div
          style={{
            position: "absolute",
            inset: 12,
            borderRadius: 16,
            border: "2px dashed var(--accent)",
            background: "rgba(37, 99, 235, 0.06)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            zIndex: 50,
            fontSize: 15,
            fontWeight: 600,
            color: "var(--accent)",
          }}
        >
          Drop links, images, PDFs, or files onto canvas
        </div>
      )}

      {children}

      <button
        onClick={() => engine.resetZoom()}
        title="Reset zoom (Shift+0) · Fit all (Shift+1)"
        style={{
          position: "absolute",
          bottom: 16,
          left: 16,
          height: 30,
          padding: "0 10px",
          borderRadius: 8,
          border: "none",
          background: "var(--bg-surface)",
          backdropFilter: "blur(10px)",
          boxShadow: "var(--shadow-sm)",
          color: "var(--text-secondary)",
          fontSize: 12,
          fontWeight: 600,
          cursor: "pointer",
          zIndex: 25,
        }}
      >
        {zoomPct}%
      </button>
    </div>
  );
}
