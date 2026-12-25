import {
  AlertCircle,
  Check,
  FolderOpen,
  Loader2,
  Map,
  Moon,
  Search,
  Sun,
  X,
  FileCode2,
  FileText,
} from "lucide-react";
import dockWordmarkUrl from "../assets/dock-wordmark.svg";
import type { SaveStatus, ThemeMode } from "../store/canvasStore";

export interface TopBarTab {
  id: string;
  label: string;
  kind?: "pdf" | "markdown";
}

interface TopBarProps {
  folderLabel: string;
  folderPath: string;
  saveStatus: SaveStatus;
  saveError: string | null;
  theme: ThemeMode;
  activeTabId: string;
  pdfTabs: TopBarTab[];
  showMinimap?: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onOpenFolderDialog: () => void;
  onOpenSearch?: () => void;
  onToggleMinimap?: () => void;
  onToggleTheme: () => void;
  onRetrySave: () => void;
}

export function TopBar({
  folderLabel,
  folderPath,
  saveStatus,
  saveError,
  theme,
  activeTabId,
  pdfTabs,
  showMinimap,
  onSelectTab,
  onCloseTab,
  onOpenFolderDialog,
  onOpenSearch,
  onToggleMinimap,
  onToggleTheme,
  onRetrySave,
}: TopBarProps) {
  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="topbar-left" data-tauri-drag-region>
        <span className="brand-mark" data-tauri-drag-region role="img" aria-label="Dock">
          <span
            className="brand-wordmark"
            data-tauri-drag-region
            style={{ WebkitMaskImage: `url(${dockWordmarkUrl})`, maskImage: `url(${dockWordmarkUrl})` }}
          />
        </span>

        <div className="topbar-tabs" role="tablist" data-tauri-drag-region>
          <button
            role="tab"
            aria-selected={activeTabId === "canvas"}
            className={`tab-btn ${activeTabId === "canvas" ? "active" : ""}`}
            onClick={() => onSelectTab("canvas")}
          >
            <span className="tab-label">Canvas</span>
          </button>

          {pdfTabs.map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={activeTabId === tab.id}
              className={`tab-btn ${activeTabId === tab.id ? "active" : ""}`}
              onClick={() => onSelectTab(tab.id)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              title={tab.label}
            >
              {tab.kind === "markdown" ? <FileCode2 size={13} /> : <FileText size={13} />}
              <span className="tab-label">{tab.label}</span>
              <span
                className="tab-close"
                role="button"
                aria-label={`Close ${tab.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
              >
                <X size={12} />
              </span>
            </button>
          ))}
        </div>
      </div>

      <div className="topbar-right" data-tauri-drag-region>
        <button
          className="pill-btn"
          onClick={onOpenFolderDialog}
          title={folderPath || "Switch folder"}
        >
          <FolderOpen size={14} />
          <span className="tab-label" style={{ maxWidth: 150 }}>
            {folderLabel || "Open folder"}
          </span>
        </button>

        {onOpenSearch && (
          <button
            className="pill-btn"
            onClick={onOpenSearch}
            title="Quick search (Ctrl+K)"
          >
            <Search size={14} />
            <span style={{ opacity: 0.7, fontSize: 11 }}>Ctrl+K</span>
          </button>
        )}

        {onToggleMinimap && (
          <button
            className={`icon-btn ${showMinimap ? "active" : ""}`}
            onClick={onToggleMinimap}
            title="Toggle minimap"
            aria-label="Toggle minimap"
          >
            <Map size={15} />
          </button>
        )}

        <button
          className={`save-pill ${saveStatus}`}
          onClick={saveStatus === "error" ? onRetrySave : undefined}
          title={saveStatus === "error" ? saveError ?? "Click to retry save" : undefined}
        >
          {saveStatus === "saving" && <Loader2 size={12} className="spin" />}
          {saveStatus === "saved" && <Check size={12} />}
          {saveStatus === "error" && <AlertCircle size={12} />}
          <span>
            {saveStatus === "saving"
              ? "Saving…"
              : saveStatus === "saved"
                ? "Saved"
                : saveStatus === "error"
                  ? "Save failed · Retry"
                  : "Ready"}
          </span>
        </button>

        <button
          className="icon-btn"
          onClick={onToggleTheme}
          title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          aria-label="Toggle theme"
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </header>
  );
}
