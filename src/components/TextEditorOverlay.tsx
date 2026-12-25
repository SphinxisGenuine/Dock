import { useEffect, useRef } from "react";
import type { TextElement } from "../../shared/canvas";
import { useCanvasStore } from "../store/canvasStore";

interface TextEditorOverlayProps {
  element: TextElement;
}

export function measureTextBox(
  text: string,
  fontSize: number,
  bold?: boolean
): { width: number; height: number } {
  const lines = text.split("\n");
  const longest = lines.reduce((max, l) => Math.max(max, l.length), 1);
  const charFactor = bold ? 0.66 : 0.6;
  return {
    width: Math.max(120, Math.round(longest * fontSize * charFactor + 28)),
    height: Math.max(
      Math.round(fontSize * 1.55),
      Math.round(lines.length * fontSize * 1.38 + 10)
    ),
  };
}

export function TextEditorOverlay({ element }: TextEditorOverlayProps) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const applyOps = useCanvasStore((s) => s.applyOps);
  const setEditingId = useCanvasStore((s) => s.setEditingId);
  const setStyle = useCanvasStore((s) => s.setStyle);

  const elementRef = useRef(element);
  elementRef.current = element;

  useEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, [element.id]);

  const measureAndPatch = (text: string) => {
    const { width, height } = measureTextBox(text, element.fontSize, element.bold);
    applyOps(
      { type: "patch", id: element.id, patch: { text, width, height } },
      { coalesceKey: `text-edit-${element.id}` }
    );
  };

  const commit = () => {
    const cur = elementRef.current;
    if (!cur.text.trim()) {
      applyOps({ type: "delete", ids: [cur.id] });
    }
    setEditingId(null);
  };

  useEffect(() => {
    const onOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (ref.current && (target === ref.current || ref.current.contains(target))) return;
      if (target.closest(".toolbar-wrap")) return;
      commit();
    };
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    window.addEventListener("blur", commit);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointerDown, true);
      window.removeEventListener("blur", commit);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [element.id]);

  const fontFamily =
    element.fontFamily === "hand"
      ? "var(--font-hand)"
      : element.fontFamily === "serif"
        ? 'Georgia, "Times New Roman", serif'
        : element.fontFamily === "mono"
          ? "var(--font-mono)"
          : "var(--font-sans)";

  return (
    <textarea
      ref={ref}
      value={element.text}
      onChange={(e) => measureAndPatch(e.target.value)}
      onBlur={(e) => {
        // Keep editor alive when clicking toolbar formatting controls (B/I/U/font/size)
        const next = e.relatedTarget as HTMLElement | null;
        if (next && next.closest(".toolbar-wrap")) {
          requestAnimationFrame(() => ref.current?.focus());
          return;
        }
        commit();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          commit();
          return;
        }
        if (e.ctrlKey || e.metaKey) {
          const k = e.key.toLowerCase();
          if (k === "b") {
            e.preventDefault();
            const next = !element.bold;
            const sized = measureTextBox(element.text, element.fontSize, next);
            setStyle({ bold: next });
            applyOps({ type: "patch", id: element.id, patch: { bold: next, ...sized } });
          } else if (k === "i") {
            e.preventDefault();
            const next = !element.italic;
            setStyle({ italic: next });
            applyOps({ type: "patch", id: element.id, patch: { italic: next } });
          } else if (k === "u") {
            e.preventDefault();
            const next = !element.underline;
            setStyle({ underline: next });
            applyOps({ type: "patch", id: element.id, patch: { underline: next } });
          }
        }
      }}
      style={{
        position: "absolute",
        left: element.x,
        top: element.y,
        width: Math.max(140, element.width),
        height: Math.max(Math.round(element.fontSize * 1.55), element.height),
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
        fontWeight: element.bold ? 700 : 400,
        fontStyle: element.italic ? "italic" : "normal",
        textDecoration: element.underline ? "underline" : "none",
        lineHeight: 1.38,
        textAlign: element.align,
        pointerEvents: "auto",
      }}
    />
  );
}
