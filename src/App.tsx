import { useEffect, useMemo, useState } from "react";
import { CanvasEngine } from "./canvas/CanvasEngine";
import { CanvasViewport } from "./canvas/CanvasViewport";
import { FileCardOverlay } from "./components/FileCardOverlay";
import { FolderDialog } from "./components/FolderDialog";
import { LinkCardOverlay } from "./components/LinkCardOverlay";
import { NoteCardOverlay } from "./components/NoteCardOverlay";
import { TextEditorOverlay } from "./components/TextEditorOverlay";
import { Toolbar } from "./components/Toolbar";
import { TopBar } from "./components/TopBar";
import { useCanvasStore } from "./store/canvasStore";

export function App() {
  const loadState = useCanvasStore((s) => s.loadState);
  const loadError = useCanvasStore((s) => s.loadError);
  const folderPath = useCanvasStore((s) => s.folderPath);
  const folderLabel = useCanvasStore((s) => s.folderLabel);
  const canvasDoc = useCanvasStore((s) => s.document);
  const selectedIds = useCanvasStore((s) => s.selectedIds);
  const editingId = useCanvasStore((s) => s.editingId);
  const theme = useCanvasStore((s) => s.theme);
  const saveStatus = useCanvasStore((s) => s.saveStatus);
  const saveError = useCanvasStore((s) => s.saveError);
  const load = useCanvasStore((s) => s.load);
  const switchFolder = useCanvasStore((s) => s.switchFolder);
  const toggleTheme = useCanvasStore((s) => s.toggleTheme);
  const flushSave = useCanvasStore((s) => s.flushSave);

  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const engine = useMemo(() => new CanvasEngine(), []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    const onBeforeUnload = () => void flushSave();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") void flushSave();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [flushSave]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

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
        {loadState === "loading" && <div className="empty-state">Loading canvas…</div>}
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
          <CanvasViewport
            engine={engine}
            renderOverlay={(visibleIds) => {
              if (!canvasDoc) return null;
              return visibleIds.map((id) => {
                const el = canvasDoc.elements[id];
                if (!el) return null;
                if (el.type === "note") {
                  return (
                    <NoteCardOverlay
                      key={el.id}
                      element={el}
                      isEditing={editingId === el.id}
                      isSelected={selectedSet.has(el.id)}
                    />
                  );
                }
                if (el.type === "text" && editingId === el.id) {
                  return <TextEditorOverlay key={el.id} element={el} />;
                }
                if (el.type === "file") {
                  return (
                    <FileCardOverlay
                      key={el.id}
                      element={el}
                      isSelected={selectedSet.has(el.id)}
                    />
                  );
                }
                if (el.type === "link") {
                  return (
                    <LinkCardOverlay
                      key={el.id}
                      element={el}
                      isSelected={selectedSet.has(el.id)}
                    />
                  );
                }
                return null;
              });
            }}
          >
            <Toolbar />
          </CanvasViewport>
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
