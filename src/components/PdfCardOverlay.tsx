import { memo, useState } from "react";
import { BookOpen } from "lucide-react";
import type { PdfElement, PdfReadingState } from "../../shared/canvas";
import { thumbUrl } from "../lib/api";

interface PdfCardOverlayProps {
  element: PdfElement;
  readingState?: PdfReadingState;
  isSelected: boolean;
  onOpen: (assetId: string, title: string) => void;
}

export const PdfCardOverlay = memo(function PdfCardOverlay({
  element,
  readingState,
  isSelected,
  onOpen,
}: PdfCardOverlayProps) {
  const [coverBroken, setCoverBroken] = useState(false);
  const label = element.title || element.fileName.replace(/\.pdf$/i, "");
  const pageCount = Math.max(1, element.pageCount || 1);
  const lastPage = Math.min(pageCount, Math.max(1, readingState?.lastPage ?? 1));
  const progressPct = pageCount > 1 ? Math.round((lastPage / pageCount) * 100) : 0;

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
        boxShadow: isSelected
          ? "0 0 0 1.5px var(--accent), var(--shadow-md)"
          : "var(--shadow-md)",
        display: "flex",
        flexDirection: "column",
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          flex: 1,
          minHeight: 0,
          background: "linear-gradient(180deg, #f3f1eb 0%, #e7e3d8 100%)",
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        {!coverBroken ? (
          <img
            decoding="async"
            src={thumbUrl(element.assetId, "cover")}
            alt=""
            draggable={false}
            onError={() => setCoverBroken(true)}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
        ) : (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 8,
              color: "#57534e",
              padding: 16,
              textAlign: "center",
            }}
          >
            <BookOpen size={30} strokeWidth={1.6} />
            <span style={{ fontSize: 12, fontWeight: 600 }}>PDF Book</span>
          </div>
        )}

        <span
          style={{
            position: "absolute",
            top: 8,
            left: 8,
            padding: "2px 7px",
            borderRadius: 999,
            background: "rgba(15, 23, 42, 0.72)",
            color: "#fff",
            fontSize: 10.5,
            fontWeight: 600,
          }}
        >
          PDF · {pageCount}p
        </span>

        <button
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onOpen(element.assetId, label);
          }}
          title="Read PDF like a book"
          style={{
            position: "absolute",
            bottom: 8,
            right: 8,
            height: 28,
            padding: "0 10px",
            borderRadius: 7,
            border: "none",
            background: "rgba(15, 23, 42, 0.84)",
            color: "#fff",
            fontSize: 11.5,
            fontWeight: 600,
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            cursor: "pointer",
            pointerEvents: "auto",
            boxShadow: "0 4px 12px rgba(0,0,0,0.28)",
          }}
        >
          <BookOpen size={12} />
          Read
        </button>
      </div>

      <div style={{ padding: "9px 11px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
        <div
          style={{
            fontSize: 12.5,
            fontWeight: 600,
            color: "var(--text-primary)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
          title={element.fileName}
        >
          {label}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div
            style={{
              flex: 1,
              height: 4,
              borderRadius: 999,
              background: "var(--bg-hover)",
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${progressPct}%`,
                height: "100%",
                background: "var(--accent)",
                borderRadius: 999,
              }}
            />
          </div>
          <span style={{ fontSize: 10.5, color: "var(--text-muted)", flexShrink: 0 }}>
            p.{lastPage}/{pageCount}
          </span>
        </div>
      </div>
    </div>
  );
});
