import { useEffect, useRef } from "react";
import type { TextElement } from "../../shared/canvas";
import { useCanvasStore } from "../store/canvasStore";

interface TextEditorOverlayProps {
  element: TextElement;
}

export function TextEditorOverlay({ element }: TextEditorOverlayProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const applyOps = useCanvasStore((s) => s.applyOps);
  const setEditingId = useCanvasStore((s) => s.setEditingId);

  useEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, [element.id]);

  const measureAndPatch = (text: string) => {
    const lines = text.split("\n");
    const longest = lines.reduce((max, l) => Math.max(max, l.length), 1);
    const width = Math.max(120, Math.round(longest * element.fontSize * 0.6 + 24));
    const height = Math.max(element.fontSize * 1.5, Math.round(lines.length * element.fontSize * 1.38 + 8));
    applyOps(
      { type: "patch", id: element.id, patch: { text, width, height } },
      { coalesceKey: `text-edit-${element.id}` }
    );
  };

  const commit = () => {
    if (!element.text.trim()) {
      applyOps({ type: "delete", ids: [element.id] });
    }
    setEditingId(null);
  };

  const fontFamily =
    element.fontFamily === "hand"
      ? "var(--font-hand)"
      : element.fontFamily === "mono"
        ? "var(--font-mono)"
        : "var(--font-sans)";

  return (
    <textarea
      ref={ref}
      value={element.text}
      onChange={(e) => measureAndPatch(e.target.value)}
      onBlur={commit}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          commit();
        }
      }}
      style={{
        position: "absolute",
        left: element.x,
        top: element.y,
        width: Math.max(140, element.width),
        height: Math.max(element.fontSize * 1.5, element.height),
        padding: 2,
        margin: 0,
        border: "1.5px solid var(--accent)",
        borderRadius: 4,
        outline: "none",
        resize: "none",
        overflow: "hidden",
        background: "transparent",
        color: element.color,
        fontSize: element.fontSize,
        fontFamily,
        lineHeight: 1.38,
        textAlign: element.align,
        pointerEvents: "auto",
      }}
    />
  );
}
