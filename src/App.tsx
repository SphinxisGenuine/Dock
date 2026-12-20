import { useEffect, useState } from "react";
import { FolderDialog } from "./components/FolderDialog";
import { TopBar } from "./components/TopBar";
import { useCanvasStore } from "./store/canvasStore";

export function App() {
  const loadState = useCanvasStore((s) => s.loadState);
  const loadError = useCanvasStore((s) => s.loadError);
  const folderPath = useCanvasStore((s) => s.folderPath);
  const folderLabel = useCanvasStore((s) => s.folderLabel);
  const theme = useCanvasStore((s) => s.theme);
  const saveStatus = useCanvasStore((s) => s.saveStatus);
  const saveError = useCanvasStore((s) => s.saveError);
  const load = useCanvasStore((s) => s.load);
  const switchFolder = useCanvasStore((s) => s.switchFolder);
  const toggleTheme = useCanvasStore((s) => s.toggleTheme);
  const flushSave = useCanvasStore((s) => s.flushSave);

  const [folderDialogOpen, setFolderDialogOpen] = useState(false);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    const onBeforeUnload = () => {
      void flushSave();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        void flushSave();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [flushSave]);

  return (
    <div className="app-shell">
      <TopBar
        folderLabel={folderLabel}
        folderPath={folderPath}
        saveStatus={saveStatus}
        saveError={saveError}
        theme={theme}
        activeTabId="canvas"
        pdfTabs={[]}
        onSelectTab={() => undefined}
        onCloseTab={() => undefined}
        onOpenFolderDialog={() => setFolderDialogOpen(true)}
        onToggleTheme={toggleTheme}
        onRetrySave={() => void flushSave()}
      />

      <main className="app-main">
        {loadState === "loading" && (
          <div className="empty-state">Loading canvas…</div>
        )}
        {loadState === "error" && (
          <div className="empty-state">
            <p className="error-text" style={{ fontSize: 14 }}>
              Could not reach local PARKING server: {loadError}
            </p>
            <button className="primary-btn" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}
        {loadState === "ready" && (
          <div className="empty-state">
            <h2 style={{ margin: 0, color: "var(--text-primary)" }}>{folderLabel}</h2>
            <p style={{ margin: 0 }}>Canvas workspace connected. Engine mounts in T-05.</p>
          </div>
        )}
      </main>

      <FolderDialog
        open={folderDialogOpen}
        activeFolderPath={folderPath}
        onClose={() => setFolderDialogOpen(false)}
        onSwitchFolder={switchFolder}
      />
    </div>
  );
}
