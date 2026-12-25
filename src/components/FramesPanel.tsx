import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronsDownUp, ChevronsUpDown, Frame, LayoutList, Plus } from "lucide-react";
import type { CanvasElement, FrameElement } from "../../shared/canvas";
import { FRAME_COLORS, frameTitleText, sortFramesReadingOrder } from "../canvas/frames";
import { useCanvasStore } from "../store/canvasStore";

interface FramesPanelProps {
  elements: Record<string, CanvasElement>;
  onJump: (frameId: string) => void;
}

/** Outline of every frame on the board: jump to a section, collapse/expand, or create one. */
export function FramesPanel({ elements, onJump }: FramesPanelProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const applyOps = useCanvasStore((s) => s.applyOps);
  const setTool = useCanvasStore((s) => s.setTool);
  const selectedIds = useCanvasStore((s) => s.selectedIds);

  const { frames, counts } = useMemo(() => {
    const list: FrameElement[] = [];
    const memberCounts = new Map<string, number>();
    for (const el of Object.values(elements)) {
      if (el.type === "frame") list.push(el);
      if (el.frameId) memberCounts.set(el.frameId, (memberCounts.get(el.frameId) ?? 0) + 1);
    }
    return { frames: sortFramesReadingOrder(list), counts: memberCounts };
  }, [elements]);

  // Close on outside click / Escape
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selected = new Set(selectedIds);

  return (
    <div ref={rootRef} className="frames-panel-root" data-floating-panel>
      {open && (
        <div className="frames-panel" role="dialog" aria-label="Frames">
          <div className="frames-panel-header">
            <span>Frames</span>
            <span className="frames-panel-count">{frames.length}</span>
            <button
              className="icon-btn"
              title="New frame (F)"
              onClick={() => {
                setTool("frame");
                setOpen(false);
              }}
            >
              <Plus size={14} />
            </button>
          </div>
          {frames.length === 0 ? (
            <div className="frames-panel-empty">
              <Frame size={18} />
              <div>No frames yet</div>
              <div className="frames-panel-hint">
                Press <kbd>F</kbd> and drag, or select items and press <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>G</kbd>.
              </div>
            </div>
          ) : (
            <div className="frames-panel-list">
              {frames.map((f) => {
                const count = counts.get(f.id) ?? 0;
                return (
                  <div key={f.id} className={`frames-panel-row ${selected.has(f.id) ? "active" : ""}`}>
                    <button className="frames-panel-jump" onClick={() => onJump(f.id)} title="Zoom to frame">
                      <span className="frames-panel-dot" style={{ background: (FRAME_COLORS[f.color] ?? FRAME_COLORS.gray).accent }} />
                      <span className="frames-panel-title">{frameTitleText(f)}</span>
                      <span className="frames-panel-meta">{count}</span>
                    </button>
                    <button
                      className="icon-btn"
                      title={f.collapsed ? "Expand" : "Collapse"}
                      onClick={() => applyOps({ type: "patch", id: f.id, patch: { collapsed: !f.collapsed } })}
                    >
                      {f.collapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      <button
        className={`frames-panel-toggle ${open ? "active" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title="Frames on this board"
        aria-expanded={open}
      >
        <LayoutList size={14} />
        {frames.length > 0 && <span>{frames.length}</span>}
      </button>
    </div>
  );
}
