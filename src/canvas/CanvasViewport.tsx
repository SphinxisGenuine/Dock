import { useEffect, useRef, useState, type ReactNode } from "react";
import { useCanvasStore } from "../store/canvasStore";
import { CanvasEngine } from "./CanvasEngine";
import { ingestDrop, ingestPaste } from "./ingestion";
import { copySelectionToClipboard, pasteBoardItems } from "./clipboard";
import { useTabsStore } from "../store/tabsStore";
import { HIGHLIGHT_DRAG_TYPE, readHighlightDragData } from "../pdf/excerpts";

interface CanvasViewportProps {
  engine: CanvasEngine;
  renderOverlay?: (visibleIds: string[]) => ReactNode;
  children?: ReactNode;
}

export function CanvasViewport({ engine, renderOverlay, children }: CanvasViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hudCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayLayerRef = useRef<HTMLDivElement | null>(null);
  const zoomBtnRef = useRef<HTMLButtonElement | null>(null);
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState<false | "files" | "highlight">(false);

  const document = useCanvasStore((s) => s.document);
  const selectedIds = useCanvasStore((s) => s.selectedIds);
  const theme = useCanvasStore((s) => s.theme);
  const activeTool = useCanvasStore((s) => s.activeTool);
  const editingId = useCanvasStore((s) => s.editingId);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    engine.mount(el, setVisibleIds, hudCanvasRef.current ?? undefined);
    return () => engine.destroy();
  }, [engine]);

  useEffect(() => {
    if (!document) return;
    const cam = useCanvasStore.getState().camera;
    engine.sync({
      document,
      camera: cam,
      selectedIds,
      theme,
      activeTool,
      editingId,
    });
    if (overlayLayerRef.current) {
      overlayLayerRef.current.style.transform = `scale(${cam.zoom}) translate(${-cam.x}px, ${-cam.y}px)`;
    }
    if (zoomBtnRef.current) {
      zoomBtnRef.current.textContent = `${Math.round(cam.zoom * 100)}%`;
    }
  }, [engine, document, selectedIds, theme, activeTool, editingId]);

  // Subscribe to camera imperatively so pan/zoom never re-renders overlay React nodes
  useEffect(() => {
    const syncCamera = (cam: { x: number; y: number; zoom: number }) => {
      const state = useCanvasStore.getState();
      if (state.document) {
        engine.sync({
          document: state.document,
          camera: cam,
          selectedIds: state.selectedIds,
          theme: state.theme,
          activeTool: state.activeTool,
          editingId: state.editingId,
        });
      }
      if (overlayLayerRef.current) {
        overlayLayerRef.current.style.transform = `scale(${cam.zoom}) translate(${-cam.x}px, ${-cam.y}px)`;
      }
      if (zoomBtnRef.current) {
        zoomBtnRef.current.textContent = `${Math.round(cam.zoom * 100)}%`;
      }
    };
    return useCanvasStore.subscribe((state, prev) => {
      if (state.camera !== prev.camera) syncCamera(state.camera);
    });
  }, [engine]);

  useEffect(() => {
    const isTyping = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    // Board shortcuts apply only while the board is showing and no page text is selected
    const boardHasFocus = (e: ClipboardEvent) =>
      !isTyping(e.target) && useTabsStore.getState().activeTabId === "canvas";

    const onPaste = (e: ClipboardEvent) => {
      if (!boardHasFocus(e)) return;
      const html = e.clipboardData?.getData("text/html") ?? "";
      if (html && pasteBoardItems(html, engine.getViewportWorldRect(0))) {
        e.preventDefault();
        return;
      }
      ingestPaste(e, engine.getViewportCenterWorld());
    };
    const onCopyOrCut = (e: ClipboardEvent) => {
      if (!boardHasFocus(e)) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      copySelectionToClipboard(e, e.type === "cut");
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("copy", onCopyOrCut);
    window.addEventListener("cut", onCopyOrCut);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("copy", onCopyOrCut);
      window.removeEventListener("cut", onCopyOrCut);
    };
  }, [engine]);

  const initialCam = useCanvasStore.getState().camera;
  const zoomPct = Math.round(initialCam.zoom * 100);

  return (
    <div
      ref={containerRef}
      onDragOver={(e) => {
        e.preventDefault();
        const kind = e.dataTransfer.types.includes(HIGHLIGHT_DRAG_TYPE) ? "highlight" : "files";
        if (kind === "highlight") e.dataTransfer.dropEffect = "copy";
        if (isDraggingOver !== kind) setIsDraggingOver(kind);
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
        const worldPt = engine.screenToWorld(screenPt);
        // Highlight dragged out of the PDF reader -> excerpt card at the drop point
        const hl = readHighlightDragData(e.dataTransfer);
        if (hl) {
          const store = useCanvasStore.getState();
          const highlight = store.document?.pdfHighlights?.[hl.assetId]?.find((h) => h.id === hl.highlightId);
          if (highlight) store.addExcerptCard(highlight, hl.sourceTitle, { at: worldPt });
          return;
        }
        if (ingestDrop(e.nativeEvent, worldPt) && window.__TAURI_INTERNALS__) {
          // A drop from another app doesn't activate Dock: bring it forward so it stays open
          void import("@tauri-apps/api/core").then(({ invoke }) => invoke("focus_main_window")).catch(() => undefined);
        }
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
          position: "relative",
          zIndex: 1,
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
            zIndex: 5,
            pointerEvents: "none",
            overflow: "hidden",
          }}
        >
          <div
            ref={overlayLayerRef}
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              transformOrigin: "0 0",
              transform: `scale(${initialCam.zoom}) translate(${-initialCam.x}px, ${-initialCam.y}px)`,
              willChange: "transform",
            }}
          >
            {renderOverlay(visibleIds)}
          </div>
        </div>
      )}

      <canvas
        ref={hudCanvasRef}
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 15,
          display: "block",
          width: "100%",
          height: "100%",
          pointerEvents: "none",
        }}
      />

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
          {isDraggingOver === "highlight"
            ? "Drop to add the highlight as an excerpt card"
            : "Drop links, images, PDFs, or files onto canvas"}
        </div>
      )}

      {children}

      <div
        style={{
          position: "absolute",
          bottom: 16,
          left: 16,
          height: 30,
          display: "inline-flex",
          alignItems: "center",
          borderRadius: 8,
          background: "var(--bg-surface)",
          backdropFilter: "blur(10px)",
          boxShadow: "var(--shadow-sm)",
          color: "var(--text-secondary)",
          zIndex: 25,
          overflow: "hidden",
        }}
      >
        <button
          onClick={() => engine.zoomBy(1 / 1.2)}
          title="Zoom out (Ctrl+- or Ctrl+Wheel)"
          aria-label="Zoom out"
          style={{
            width: 28,
            height: "100%",
            border: "none",
            background: "transparent",
            color: "inherit",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          −
        </button>
        <button
          ref={zoomBtnRef}
          onClick={() => engine.resetZoom()}
          title="Reset zoom (Ctrl+0 / Shift+0) · Fit all (Shift+1)"
          style={{
            height: "100%",
            minWidth: 48,
            padding: "0 6px",
            border: "none",
            borderLeft: "1px solid var(--border-subtle)",
            borderRight: "1px solid var(--border-subtle)",
            background: "transparent",
            color: "inherit",
            fontSize: 12,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {zoomPct}%
        </button>
        <button
          onClick={() => engine.zoomBy(1.2)}
          title="Zoom in (Ctrl++ or Ctrl+Wheel)"
          aria-label="Zoom in"
          style={{
            width: 28,
            height: "100%",
            border: "none",
            background: "transparent",
            color: "inherit",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          +
        </button>
      </div>
    </div>
  );
}
