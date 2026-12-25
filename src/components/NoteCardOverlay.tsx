import { memo, useEffect, useMemo, useRef } from "react";
import { Type } from "lucide-react";
import type { NoteElement, TextElement } from "../../shared/canvas";
import { renderSafeMarkdown } from "../lib/markdown";
import { useCanvasStore } from "../store/canvasStore";

interface NoteCardOverlayProps {
  element: NoteElement;
  isEditing: boolean;
  isSelected: boolean;
}

export const NoteCardOverlay = memo(function NoteCardOverlay({
  element,
  isEditing,
  isSelected,
}: NoteCardOverlayProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const applyOps = useCanvasStore((s) => s.applyOps);
  const setEditingId = useCanvasStore((s) => s.setEditingId);
  const select = useCanvasStore((s) => s.select);
  const theme = useCanvasStore((s) => s.theme);

  useEffect(() => {
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus();
      const len = textareaRef.current.value.length;
      textareaRef.current.setSelectionRange(len, len);
    }
  }, [isEditing]);

  useEffect(() => {
    if (!isEditing) return;
    const onOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (cardRef.current && cardRef.current.contains(target)) return;
      if (target.closest(".toolbar-wrap")) return;
      setEditingId(null);
    };
    const onWindowBlur = () => setEditingId(null);
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("pointerdown", onOutsidePointerDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [isEditing, setEditingId]);

  const renderedMarkdown = useMemo(
    () => (element.content.trim() ? renderSafeMarkdown(element.content) : null),
    [element.content]
  );

  const convertToText = () => {
    const now = new Date().toISOString();
    const textEl: TextElement = {
      id: element.id,
      type: "text",
      x: element.x,
      y: element.y,
      width: Math.max(180, element.width),
      height: Math.max(40, element.height),
      opacity: element.opacity,
      text: element.content,
      fontSize: 16,
      color: theme === "dark" ? "#e8eaed" : "#1f2328",
      align: "left",
      fontFamily: "sans",
      createdAt: element.createdAt,
      updatedAt: now,
    };
    applyOps({ type: "upsert", element: textEl });
    setEditingId(null);
  };

  return (
    <div
      ref={cardRef}
      className="note-card-overlay"
      style={{
        position: "absolute",
        left: element.x,
        top: element.y,
        width: element.width,
        height: element.height,
        background: element.backgroundColor,
        color: element.textColor,
        borderRadius: 12,
        borderTop: "3px solid rgba(245, 158, 11, 0.72)",
        boxShadow: isSelected
          ? "0 0 0 1.5px var(--accent), var(--shadow-md)"
          : "0 4px 14px rgba(0, 0, 0, 0.14), 0 0 0 1px rgba(128, 128, 128, 0.16)",
        opacity: element.opacity,
        padding: "11px 14px 13px",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        pointerEvents: isEditing ? "auto" : "none",
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        select([element.id]);
        setEditingId(element.id);
      }}
    >
      {isSelected && !isEditing && (
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            convertToText();
          }}
          title="Convert note to plain canvas text"
          style={{
            position: "absolute",
            top: 6,
            right: 6,
            height: 22,
            padding: "0 6px",
            borderRadius: 5,
            border: "none",
            background: "rgba(0,0,0,0.08)",
            color: "inherit",
            fontSize: 10.5,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            cursor: "pointer",
            pointerEvents: "auto",
          }}
        >
          <Type size={11} />
          Text
        </button>
      )}

      {isEditing ? (
        <textarea
          ref={textareaRef}
          value={element.content}
          onChange={(e) =>
            applyOps(
              { type: "patch", id: element.id, patch: { content: e.target.value } },
              { coalesceKey: `note-edit-${element.id}` }
            )
          }
          onBlur={() => setEditingId(null)}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") {
              e.preventDefault();
              setEditingId(null);
            }
          }}
          placeholder="Write Markdown note…"
          style={{
            flex: 1,
            width: "100%",
            height: "100%",
            border: "none",
            outline: "none",
            resize: "none",
            background: "transparent",
            color: "inherit",
            fontSize: 13.5,
            lineHeight: 1.5,
            fontFamily: "var(--font-sans)",
          }}
        />
      ) : (
        <div
          style={{
            fontSize: 13.5,
            lineHeight: 1.5,
            overflow: "hidden",
            wordBreak: "break-word",
            flex: 1,
          }}
        >
          {renderedMarkdown ?? (
            <span style={{ opacity: 0.45 }}>Double-click to write…</span>
          )}
        </div>
      )}
    </div>
  );
});
