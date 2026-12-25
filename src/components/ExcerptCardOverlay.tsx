import { memo, useState } from "react";
import { BookOpen, Quote } from "lucide-react";
import type { ExcerptElement } from "../../shared/canvas";
import { assetUrl } from "../lib/api";
import { HIGHLIGHT_COLORS } from "../pdf/highlights";

interface ExcerptCardOverlayProps {
  element: ExcerptElement;
  isSelected: boolean;
  onOpenSource: (el: ExcerptElement) => void;
}

/** Quote card created from a PDF highlight. "p. N" opens the reader at the passage. */
export const ExcerptCardOverlay = memo(function ExcerptCardOverlay({
  element,
  isSelected,
  onOpenSource,
}: ExcerptCardOverlayProps) {
  const [imgBroken, setImgBroken] = useState(false);
  const accent = (HIGHLIGHT_COLORS[element.color] ?? HIGHLIGHT_COLORS.yellow).solid;
  const hasImage = Boolean(element.imageAssetId) && !imgBroken;

  return (
    <div
      style={{
        position: "absolute",
        left: element.x,
        top: element.y,
        width: element.width,
        height: element.height,
        borderRadius: 10,
        overflow: "hidden",
        background: "var(--bg-surface-solid)",
        boxShadow: isSelected ? "0 0 0 1.5px var(--accent), var(--shadow-md)" : "var(--shadow-md)",
        borderLeft: `4px solid ${accent}`,
        display: "flex",
        flexDirection: "column",
        pointerEvents: "none",
        opacity: element.opacity,
      }}
    >
      <div style={{ flex: 1, minHeight: 0, padding: hasImage ? 0 : "12px 14px 6px", position: "relative" }}>
        {hasImage ? (
          <img
            src={assetUrl(element.imageAssetId!)}
            alt={`Figure from ${element.sourceTitle}, page ${element.page}`}
            decoding="async"
            draggable={false}
            onError={() => setImgBroken(true)}
            style={{ width: "100%", height: "100%", objectFit: "contain", display: "block", background: "#fff" }}
          />
        ) : (
          <>
            <Quote
              size={14}
              style={{ position: "absolute", top: 10, right: 10, color: accent, opacity: 0.55 }}
              aria-hidden
            />
            <div
              style={{
                fontFamily: "var(--font-serif, Georgia, 'Times New Roman', serif)",
                fontSize: 13.5,
                lineHeight: 1.48,
                color: "var(--text-primary)",
                paddingRight: 12,
                overflow: "hidden",
                display: "-webkit-box",
                WebkitBoxOrient: "vertical",
                WebkitLineClamp: Math.max(1, Math.floor((element.height - 64) / 20)),
                wordBreak: "break-word",
              }}
            >
              {element.text}
            </div>
          </>
        )}
      </div>

      {element.note && !hasImage && (
        <div
          style={{
            margin: "0 14px 6px",
            padding: "5px 8px",
            borderRadius: 6,
            background: "var(--bg-hover)",
            fontSize: 11.5,
            lineHeight: 1.4,
            color: "var(--text-secondary)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
          title={element.note}
        >
          {element.note}
        </div>
      )}

      <div
        style={{
          height: 34,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "0 8px 0 12px",
          borderTop: "1px solid var(--border-subtle)",
          fontSize: 11,
          color: "var(--text-muted)",
        }}
      >
        <BookOpen size={12} style={{ flexShrink: 0 }} />
        <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {element.sourceTitle}
        </span>
        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onOpenSource(element);
          }}
          title="Open the book at this passage (or double-click the card)"
          style={{
            height: 22,
            padding: "0 8px",
            borderRadius: 6,
            border: "none",
            background: "var(--bg-hover)",
            color: "var(--text-primary)",
            fontSize: 11,
            fontWeight: 600,
            cursor: "pointer",
            pointerEvents: "auto",
            flexShrink: 0,
          }}
        >
          p. {element.page}
        </button>
      </div>
    </div>
  );
});
