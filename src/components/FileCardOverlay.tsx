import { memo } from "react";
import { BookOpen, Download, File, FileCode2 } from "lucide-react";
import type { FileElement } from "../../shared/canvas";
import { formatBytes, isMarkdownFile } from "../canvas/ingestion";
import { assetUrl } from "../lib/api";

interface FileCardOverlayProps {
  element: FileElement;
  isSelected: boolean;
  onOpenMarkdown?: (assetId: string, title: string) => void;
}

export const FileCardOverlay = memo(function FileCardOverlay({
  element,
  isSelected,
  onOpenMarkdown,
}: FileCardOverlayProps) {
  const isMd = isMarkdownFile(element.fileName, element.mimeType);
  const isReadme = /^readme(\.|$)/i.test(element.fileName);

  if (isMd) {
    return (
      <div
        style={{
          position: "absolute",
          left: element.x,
          top: element.y,
          width: element.width,
          height: element.height,
          borderRadius: 11,
          background: "var(--bg-surface-solid)",
          border: "1px solid rgba(37, 99, 235, 0.25)",
          boxShadow: isSelected
            ? "0 0 0 1.5px var(--accent), var(--shadow-md)"
            : "var(--shadow-sm)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          pointerEvents: "none",
        }}
      >
        <div
          style={{
            height: 28,
            padding: "0 10px",
            background: "rgba(37, 99, 235, 0.09)",
            borderBottom: "1px solid rgba(37, 99, 235, 0.14)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: "0.03em",
              color: "var(--accent)",
            }}
          >
            <FileCode2 size={12} />
            {isReadme ? "README · MD" : "MARKDOWN"}
          </span>
          <span style={{ fontSize: 10.5, color: "var(--text-muted)" }}>
            {formatBytes(element.sizeBytes)}
          </span>
        </div>

        <div
          style={{
            flex: 1,
            padding: "8px 12px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            minHeight: 0,
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: "var(--text-primary)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {element.fileName}
            </div>
            <div style={{ fontSize: 11, color: "var(--text-muted)", marginTop: 2 }}>
              Click Read to view or edit
            </div>
          </div>

          {onOpenMarkdown && (
            <button
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onOpenMarkdown(element.assetId, element.fileName);
              }}
              style={{
                height: 28,
                padding: "0 10px",
                borderRadius: 7,
                border: "none",
                background: "var(--accent)",
                color: "var(--accent-contrast)",
                fontSize: 11.5,
                fontWeight: 600,
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                cursor: "pointer",
                pointerEvents: "auto",
                flexShrink: 0,
              }}
            >
              <BookOpen size={12} />
              Read
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        position: "absolute",
        left: element.x,
        top: element.y,
        width: element.width,
        height: element.height,
        borderRadius: 10,
        background: "var(--bg-surface-solid)",
        boxShadow: isSelected
          ? "0 0 0 1.5px var(--accent), var(--shadow-md)"
          : "var(--shadow-sm)",
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "0 14px",
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          width: 40,
          height: 40,
          borderRadius: 9,
          background: "var(--bg-hover)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          color: "var(--accent)",
        }}
      >
        <File size={19} />
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: "var(--text-primary)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {element.fileName}
        </div>
        <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
          {formatBytes(element.sizeBytes)}
        </div>
      </div>

      <a
        href={assetUrl(element.assetId)}
        download={element.fileName}
        target="_blank"
        rel="noopener noreferrer"
        onPointerDown={(e) => e.stopPropagation()}
        title="Open / download file"
        style={{
          width: 30,
          height: 30,
          borderRadius: 7,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--text-secondary)",
          background: "var(--bg-hover)",
          pointerEvents: "auto",
          flexShrink: 0,
        }}
      >
        <Download size={14} />
      </a>
    </div>
  );
});
