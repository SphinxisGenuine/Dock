import { useEffect, useRef, useState } from "react";
import type { FrameElement } from "../../shared/canvas";
import {
  FRAME_COLORS,
  FRAME_TITLE_FONT_PX,
  FRAME_TITLE_GAP_PX,
  FRAME_TITLE_HEIGHT_PX,
} from "../canvas/frames";
import { useCanvasStore } from "../store/canvasStore";

/**
 * Inline rename field shown in place of a frame's title chip (screen-space, constant size).
 * Enter / blur commits, Escape cancels.
 */
export function FrameTitleEditor({ frame }: { frame: FrameElement }) {
  const camera = useCanvasStore((s) => s.camera);
  const applyOps = useCanvasStore((s) => s.applyOps);
  const setEditingId = useCanvasStore((s) => s.setEditingId);
  const [value, setValue] = useState(frame.title);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const doneRef = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const finish = (commit: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    const next = value.trim();
    if (commit && next !== frame.title) {
      applyOps({ type: "patch", id: frame.id, patch: { title: next } });
    }
    setEditingId(null);
  };

  const left = (frame.x - camera.x) * camera.zoom;
  const top = (frame.y - camera.y) * camera.zoom - FRAME_TITLE_HEIGHT_PX - FRAME_TITLE_GAP_PX;
  const accent = (FRAME_COLORS[frame.color] ?? FRAME_COLORS.gray).accent;

  return (
    <input
      ref={inputRef}
      value={value}
      placeholder="Frame title"
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true);
        else if (e.key === "Escape") finish(false);
      }}
      spellCheck={false}
      maxLength={120}
      aria-label="Frame title"
      style={{
        position: "absolute",
        left,
        top,
        zIndex: 28,
        height: FRAME_TITLE_HEIGHT_PX,
        width: Math.max(160, Math.min(360, value.length * 7.5 + 48)),
        padding: "0 8px",
        borderRadius: 6,
        border: `1.5px solid ${accent}`,
        outline: "none",
        background: "var(--bg-surface-solid)",
        color: "var(--text-primary)",
        font: `600 ${FRAME_TITLE_FONT_PX}px Inter, "Segoe UI", system-ui, sans-serif`,
        boxShadow: "var(--shadow-sm)",
      }}
    />
  );
}
