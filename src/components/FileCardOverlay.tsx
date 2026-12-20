import { memo } from "react";
import { Download, File } from "lucide-react";
import type { FileElement } from "../../shared/canvas";
import { formatBytes } from "../canvas/ingestion";
import { assetUrl } from "../lib/api";

interface FileCardOverlayProps {
  element: FileElement;
  isSelected: boolean;
}

export const FileCardOverlay = memo(function FileCardOverlay({ element, isSelected }: FileCardOverlayProps) {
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
