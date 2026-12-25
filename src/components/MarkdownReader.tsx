import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Check,
  Edit3,
  Eye,
  ExternalLink,
  FileCode2,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Save,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api, assetUrl } from "../lib/api";
import { renderSafeMarkdown } from "../lib/markdown";

type ReaderTheme = "light" | "sepia" | "dark";

const THEME_STYLES: Record<
  ReaderTheme,
  { bg: string; surface: string; text: string; muted: string; border: string }
> = {
  light: {
    bg: "#f2efe9",
    surface: "#ffffff",
    text: "#1c1917",
    muted: "#78716c",
    border: "rgba(28, 25, 23, 0.1)",
  },
  sepia: {
    bg: "#e9dcc0",
    surface: "#f5ebd6",
    text: "#3b2f1e",
    muted: "#7a6648",
    border: "rgba(59, 47, 30, 0.14)",
  },
  dark: {
    bg: "#121316",
    surface: "#1c1e24",
    text: "#e7e9ee",
    muted: "#8f96a3",
    border: "rgba(255, 255, 255, 0.1)",
  },
};

interface MarkdownReaderProps {
  assetId: string;
  fileName: string;
  mode: "tab" | "floating";
  onToggleMode: () => void;
  onDock?: (dock: "left" | "right" | "float") => void;
  onClose?: () => void;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
}

/**
 * Rendered Markdown body. Memoized on the parsed node list so theme / font-size / edit-toggle changes
 * never re-diff the whole document tree.
 */
const MarkdownBody = memo(function MarkdownBody({ nodes }: { nodes: ReactNode[] }) {
  return <>{nodes}</>;
});

export function MarkdownReader({
  assetId,
  fileName,
  mode,
  onToggleMode,
  onDock,
  onClose,
  dragHandleProps,
}: MarkdownReaderProps) {
  const [content, setContent] = useState("");
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false); // Default: read-only!
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [theme, setTheme] = useState<ReaderTheme>("light");
  const [fontSize, setFontSize] = useState(15);

  const palette = THEME_STYLES[theme];

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setIsEditing(false);

    fetch(assetUrl(assetId), { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load file (${res.status})`);
        return res.text();
      })
      .then((text) => {
        if (!cancelled) {
          setContent(text);
          setDraft(text);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not read file");
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [assetId]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.updateTextAsset(assetId, draft);
      setContent(draft);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save file");
    } finally {
      setSaving(false);
    }
  };

  // Parse only for the read view; skipped entirely while a long file is loading
  const rendered = useMemo(() => (content.trim() ? renderSafeMarkdown(content) : []), [content]);
  const isDirty = draft !== content;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        background: palette.bg,
        color: palette.text,
        overflow: "hidden",
      }}
    >
      <div
        {...dragHandleProps}
        style={{
          height: 44,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          padding: "0 10px",
          background: palette.surface,
          borderBottom: `1px solid ${palette.border}`,
          flexShrink: 0,
          cursor: mode === "floating" ? "grab" : "default",
          userSelect: "none",
          ...dragHandleProps?.style,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
          <FileCode2 size={15} style={{ color: "var(--accent)", flexShrink: 0 }} />
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              maxWidth: mode === "floating" ? 160 : 280,
            }}
            title={fileName}
          >
            {fileName}
          </span>
          <span
            style={{
              fontSize: 10,
              fontWeight: 700,
              padding: "2px 6px",
              borderRadius: 999,
              background: isEditing ? "rgba(234, 88, 12, 0.14)" : "rgba(37, 99, 235, 0.12)",
              color: isEditing ? "#ea580c" : "var(--accent)",
            }}
          >
            {isEditing ? "EDITING" : "READ-ONLY"}
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {!isEditing ? (
            <button
              onClick={() => {
                setDraft(content);
                setIsEditing(true);
              }}
              style={pillStyle(palette, false)}
              title="Edit README"
            >
              <Edit3 size={13} />
              Edit
            </button>
          ) : (
            <>
              <button
                onClick={() => void handleSave()}
                disabled={saving || !isDirty}
                style={{
                  ...pillStyle(palette, true),
                  opacity: saving || !isDirty ? 0.55 : 1,
                }}
                title="Save changes (Ctrl+S)"
              >
                {savedFlash ? <Check size={13} /> : <Save size={13} />}
                {saving ? "Saving…" : savedFlash ? "Saved" : "Save"}
              </button>
              <button
                onClick={() => {
                  setDraft(content);
                  setIsEditing(false);
                }}
                style={pillStyle(palette, false)}
                title="Back to read-only view"
              >
                <Eye size={13} />
                Read
              </button>
            </>
          )}

          <span style={{ width: 1, height: 18, background: palette.border, margin: "0 4px" }} />

          <button
            onClick={() => setFontSize((s) => Math.max(12, s - 1))}
            style={btnStyle(palette)}
            title="Smaller text"
          >
            <ZoomOut size={14} />
          </button>
          <span style={{ fontSize: 11, color: palette.muted, minWidth: 28, textAlign: "center" }}>
            {fontSize}px
          </span>
          <button
            onClick={() => setFontSize((s) => Math.min(24, s + 1))}
            style={btnStyle(palette)}
            title="Larger text"
          >
            <ZoomIn size={14} />
          </button>

          <span style={{ width: 1, height: 18, background: palette.border, margin: "0 4px" }} />

          {(["light", "sepia", "dark"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTheme(t)}
              title={`${t} reading theme`}
              style={{
                width: 18,
                height: 18,
                borderRadius: "50%",
                border: theme === t ? "2px solid var(--accent)" : `1px solid ${palette.border}`,
                background: t === "light" ? "#ffffff" : t === "sepia" ? "#e9dcc0" : "#1c1e24",
                cursor: "pointer",
                padding: 0,
              }}
            />
          ))}

          <span style={{ width: 1, height: 18, background: palette.border, margin: "0 4px" }} />

          {mode === "floating" && onDock && (
            <>
              <button onClick={() => onDock("left")} style={btnStyle(palette)} title="Dock left">
                <PanelLeft size={14} />
              </button>
              <button onClick={() => onDock("right")} style={btnStyle(palette)} title="Dock right">
                <PanelRight size={14} />
              </button>
            </>
          )}

          <button
            onClick={onToggleMode}
            style={btnStyle(palette)}
            title={mode === "tab" ? "Pop out to floating panel" : "Expand to tab"}
          >
            {mode === "tab" ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>

          <a
            href={assetUrl(assetId)}
            target="_blank"
            rel="noopener noreferrer"
            title="Open raw file"
            style={{ ...btnStyle(palette), textDecoration: "none" }}
          >
            <ExternalLink size={13} />
          </a>

          {onClose && (
            <button onClick={onClose} style={btnStyle(palette)} title="Close">
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "auto",
          padding: isEditing ? 16 : 24,
        }}
      >
        {loading && (
          <div style={{ color: palette.muted, textAlign: "center", padding: 32 }}>
            Loading README…
          </div>
        )}
        {error && (
          <div style={{ color: "var(--danger)", textAlign: "center", padding: 16 }}>
            {error}
          </div>
        )}
        {!loading && !isEditing && (
          <article
            className="md-reader-article"
            style={{
              maxWidth: 820,
              margin: "0 auto",
              background: palette.surface,
              borderRadius: 10,
              padding: "32px 38px",
              boxShadow: "0 12px 34px rgba(0,0,0,0.12)",
              fontSize,
              lineHeight: 1.65,
              wordBreak: "break-word",
            }}
          >
            {rendered.length > 0 ? (
              <MarkdownBody nodes={rendered} />
            ) : (
              <span style={{ color: palette.muted }}>Empty Markdown file. Click Edit to write.</span>
            )}
          </article>
        )}
        {!loading && isEditing && (
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                void handleSave();
              }
            }}
            spellCheck={false}
            style={{
              display: "block",
              width: "min(900px, 100%)",
              height: "100%",
              minHeight: 360,
              margin: "0 auto",
              padding: "20px 24px",
              borderRadius: 10,
              border: `1px solid ${palette.border}`,
              background: palette.surface,
              color: palette.text,
              fontFamily: "var(--font-mono)",
              fontSize: Math.max(12.5, fontSize - 1),
              lineHeight: 1.6,
              resize: "none",
              outline: "none",
            }}
          />
        )}
      </div>
    </div>
  );
}

function btnStyle(palette: (typeof THEME_STYLES)["light"]): React.CSSProperties {
  return {
    width: 28,
    height: 28,
    borderRadius: 7,
    border: "none",
    background: "transparent",
    color: palette.text,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    padding: 0,
  };
}

function pillStyle(
  palette: (typeof THEME_STYLES)["light"],
  primary: boolean
): React.CSSProperties {
  return {
    height: 26,
    padding: "0 9px",
    borderRadius: 7,
    border: primary ? "none" : `1px solid ${palette.border}`,
    background: primary ? "var(--accent)" : "transparent",
    color: primary ? "#ffffff" : palette.text,
    fontSize: 11.5,
    fontWeight: 600,
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    cursor: "pointer",
  };
}
