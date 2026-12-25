import { useEffect, useState, type FormEvent } from "react";
import { FolderOpen, FolderSearch, X } from "lucide-react";
import type { RecentFolderEntry } from "../../shared/canvas";
import { api } from "../lib/api";

function isTauriDesktop(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

interface FolderDialogProps {
  open: boolean;
  activeFolderPath: string;
  onClose: () => void;
  onSwitchFolder: (path: string) => Promise<void>;
}

export function FolderDialog({
  open,
  activeFolderPath,
  onClose,
  onSwitchFolder,
}: FolderDialogProps) {
  const [pathInput, setPathInput] = useState(activeFolderPath);
  const [recent, setRecent] = useState<RecentFolderEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPathInput(activeFolderPath);
    setError(null);
    let cancelled = false;
    api
      .getRecentFolders()
      .then((res) => {
        if (!cancelled) setRecent(res.recentFolders);
      })
      .catch(() => {
        // Non-fatal if recent list cannot load
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeFolderPath]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const openPath = async (target: string) => {
    const trimmed = target.trim();
    if (!trimmed) {
      setError("Enter a folder path on your PC.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSwitchFolder(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open folder");
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void openPath(pathInput);
  };

  const handleNativeBrowse = async () => {
    if (!isTauriDesktop() || busy) return;
    try {
      const { open: openDialog } = await import("@tauri-apps/plugin-dialog");
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: "Select PARKING Canvas Folder",
        defaultPath: pathInput.trim() || activeFolderPath || undefined,
      });
      if (typeof selected === "string" && selected.trim()) {
        setPathInput(selected);
        await openPath(selected);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open folder picker");
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Open or switch canvas folder"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <FolderOpen size={17} />
            Open / Switch Folder
          </h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <p style={{ margin: 0, fontSize: 12.5, color: "var(--text-secondary)" }}>
          Each folder holds one infinite canvas (<code>canvas.json</code> + <code>assets/</code>).
          A new folder is initialized automatically if it doesn&apos;t exist yet.
        </p>

        <form className="input-row" onSubmit={handleSubmit}>
          <input
            className="text-input"
            type="text"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            placeholder="C:\Users\You\Parking"
            disabled={busy}
            autoFocus
          />
          {isTauriDesktop() && (
            <button
              className="pill-btn"
              type="button"
              onClick={() => void handleNativeBrowse()}
              disabled={busy}
              title="Browse folder on PC"
            >
              <FolderSearch size={15} />
              Browse
            </button>
          )}
          <button className="primary-btn" type="submit" disabled={busy}>
            {busy ? "Opening…" : "Open"}
          </button>
        </form>

        {error && <p className="error-text">{error}</p>}

        {recent.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text-muted)" }}>
              RECENT FOLDERS
            </span>
            <div className="recent-list">
              {recent.map((item) => (
                <button
                  key={item.path}
                  className={`recent-item ${item.path === activeFolderPath ? "active" : ""}`}
                  onClick={() => void openPath(item.path)}
                  disabled={busy}
                >
                  <span className="recent-item-title">{item.label}</span>
                  <span className="recent-item-path">{item.path}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
