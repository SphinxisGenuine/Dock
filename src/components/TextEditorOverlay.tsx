import { useEffect, useRef } from "react";
import type { TextElement } from "../../shared/canvas";
import { TEXT_LINE_HEIGHT, TEXT_PAD, fitTextBox, textFontFamily } from "../canvas/textLayout";
import { useCanvasStore } from "../store/canvasStore";

interface TextEditorOverlayProps {
  element: TextElement;
}

/**
 * In-place editor for a text element. It sits exactly where the canvas draws the text (same
 * box, padding, font and line height), so starting to edit never moves the text, and the box
 * keeps the size mode the user gave it: auto-width grows sideways, a fixed width wraps.
 */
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
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, [element.id]);

  const patchText = (patch: Partial<TextElement>) => {
    const cur = elementRef.current;
    const next = { ...cur, ...patch };
    applyOps(
      { type: "patch", id: cur.id, patch: { ...patch, ...fitTextBox(next) } },
      { coalesceKey: `text-edit-${cur.id}` }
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

  const toggle = (key: "bold" | "italic" | "underline") => {
    const next = !elementRef.current[key];
    setStyle({ [key]: next });
    patchText({ [key]: next });
  };

  return (
    <textarea
      ref={ref}
      value={element.text}
      spellCheck={false}
      wrap={element.fixedWidth ? "soft" : "off"}
      onChange={(e) => patchText({ text: e.target.value })}
      onBlur={(e) => {
        // Keep editor alive when clicking toolbar formatting controls (B/I/U/font/size)
        const next = e.relatedTarget as HTMLElement | null;
        if (next && next.closest(".toolbar-wrap")) {
          requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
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
          if (k === "b" || k === "i" || k === "u") {
            e.preventDefault();
            toggle(k === "b" ? "bold" : k === "i" ? "italic" : "underline");
          }
        }
      }}
      onScroll={(e) => {
        // The box always fits the text; never let the textarea scroll its content out of place
        e.currentTarget.scrollTop = 0;
        e.currentTarget.scrollLeft = 0;
      }}
      style={{
        position: "absolute",
        left: element.x,
        top: element.y,
        width: element.width,
        height: element.height,
        boxSizing: "border-box",
        padding: TEXT_PAD,
        margin: 0,
        border: "none",
        // Outline drawn outside the box so it never shifts the text
        boxShadow: "0 0 0 1.5px var(--accent)",
        borderRadius: 2,
        outline: "none",
        resize: "none",
        overflow: "hidden",
        whiteSpace: element.fixedWidth ? "pre-wrap" : "pre",
        overflowWrap: element.fixedWidth ? "break-word" : "normal",
        background: "transparent",
        color: element.color,
        caretColor: element.color,
        opacity: element.opacity,
        fontSize: element.fontSize,
        fontFamily: textFontFamily(element.fontFamily),
        fontWeight: element.bold ? 700 : 400,
        fontStyle: element.italic ? "italic" : "normal",
        textDecoration: element.underline ? "underline" : "none",
        lineHeight: TEXT_LINE_HEIGHT,
        textAlign: element.align,
        pointerEvents: "auto",
      }}
    />
  );
}
