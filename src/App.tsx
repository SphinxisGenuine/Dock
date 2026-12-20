import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_PDF_READING_STATE } from "../shared/canvas";
import { CanvasEngine } from "./canvas/CanvasEngine";
import { CanvasViewport } from "./canvas/CanvasViewport";
import { Minimap } from "./canvas/Minimap";
import { FileCardOverlay } from "./components/FileCardOverlay";
import { FolderDialog } from "./components/FolderDialog";
import { LinkCardOverlay } from "./components/LinkCardOverlay";
import { NoteCardOverlay } from "./components/NoteCardOverlay";
import { PdfCardOverlay } from "./components/PdfCardOverlay";
import { SearchPalette } from "./components/SearchPalette";
import { TextEditorOverlay } from "./components/TextEditorOverlay";
import { Toolbar } from "./components/Toolbar";
import { TopBar } from "./components/TopBar";
import { FloatingPdfPanel } from "./pdf/FloatingPdfPanel";
import { PdfReader } from "./pdf/PdfReader";
import { isSafeExternalUrl } from "./lib/urlParser";
import { useCanvasStore } from "./store/canvasStore";
import { useTabsStore } from "./store/tabsStore";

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
  const updatePdfState = useCanvasStore((s) => s.updatePdfState);
  const updatePreferences = useCanvasStore((s) => s.updatePreferences);

  const pdfTabs = useTabsStore((s) => s.pdfTabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const floatingPdf = useTabsStore((s) => s.floating);
  const openPdf = useTabsStore((s) => s.openPdf);
  const closePdfTab = useTabsStore((s) => s.closePdfTab);
  const setActiveTab = useTabsStore((s) => s.setActiveTab);
  const popOutToFloating = useTabsStore((s) => s.popOutToFloating);
  const resetTabs = useTabsStore((s) => s.reset);

  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [hoveredLinkId, setHoveredLinkId] = useState<string | null>(null);
  const [vpSize, setVpSize] = useState({ width: 1280, height: 720 });
  const mainRef = useRef<HTMLElement | null>(null);
  const engine = useMemo(() => new CanvasEngine(), []);

  useEffect(() => {
    engine.setHoverListener(setHoveredLinkId);
    return () => engine.setHoverListener(null);
  }, [engine]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    const el = mainRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setVpSize({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    engine.onActivateElement = (el) => {
      if (el.type === "pdf") {
        openPdf(el.assetId, el.title || el.fileName.replace(/\.pdf$/i, ""));
      } else if (el.type === "link" && isSafeExternalUrl(el.url)) {
        window.open(el.url, "_blank", "noopener,noreferrer");
      }
    };
    return () => {
      engine.onActivateElement = null;
    };
  }, [engine, openPdf]);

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

  const handleSwitchFolder = async (nextPath: string) => {
    await switchFolder(nextPath);
    engine.clearCaches();
    resetTabs();
  };

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const activePdfTab = pdfTabs.find((t) => t.assetId === activeTabId) ?? null;
  const showMinimap = canvasDoc?.preferences.showMinimap ?? true;

  return (
    <div className="app-shell">
      <TopBar
        folderLabel={folderLabel}
        folderPath={folderPath}
        saveStatus={saveStatus}
        saveError={saveError}
        theme={theme}
        activeTabId={activeTabId}
        pdfTabs={pdfTabs.map((t) => ({ id: t.assetId, label: t.title }))}
        showMinimap={showMinimap}
        onSelectTab={setActiveTab}
        onCloseTab={closePdfTab}
        onOpenFolderDialog={() => setFolderDialogOpen(true)}
        onOpenSearch={() => setSearchOpen(true)}
        onToggleMinimap={() => updatePreferences({ showMinimap: !showMinimap })}
        onToggleTheme={toggleTheme}
        onRetrySave={() => void flushSave()}
      />

      <main ref={mainRef} className="app-main">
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
          <>
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: activeTabId === "canvas" ? "block" : "none",
              }}
            >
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
                          isHovered={hoveredLinkId === el.id}
                        />
                      );
                    }
                    if (el.type === "pdf") {
                      return (
                        <PdfCardOverlay
                          key={el.id}
                          element={el}
                          readingState={canvasDoc.pdfReadingState[el.assetId]}
                          isSelected={selectedSet.has(el.id)}
                          onOpen={openPdf}
                        />
                      );
                    }
                    return null;
                  });
                }}
              >
                <Toolbar />
                {showMinimap && canvasDoc && (
                  <Minimap
                    document={canvasDoc}
                    theme={theme}
                    viewportWidth={vpSize.width}
                    viewportHeight={vpSize.height}
                  />
                )}
              </CanvasViewport>
            </div>

            {activePdfTab && (
              <div style={{ position: "absolute", inset: 0, zIndex: 32 }}>
                <PdfReader
                  key={activePdfTab.assetId}
                  assetId={activePdfTab.assetId}
                  fileName={activePdfTab.title}
                  initialState={
                    canvasDoc?.pdfReadingState[activePdfTab.assetId] ?? DEFAULT_PDF_READING_STATE
                  }
                  mode="tab"
                  onStateChange={(patch) => updatePdfState(activePdfTab.assetId, patch)}
                  onToggleMode={() => popOutToFloating(activePdfTab.assetId, activePdfTab.title)}
                  onClose={() => setActiveTab("canvas")}
                />
              </div>
            )}

            {floatingPdf && activeTabId === "canvas" && (
              <FloatingPdfPanel
                floating={floatingPdf}
                initialState={
                  canvasDoc?.pdfReadingState[floatingPdf.assetId] ?? DEFAULT_PDF_READING_STATE
                }
                onStateChange={(patch) => updatePdfState(floatingPdf.assetId, patch)}
              />
            )}
          </>
        )}
      </main>

      <SearchPalette
        open={searchOpen}
        elements={canvasDoc?.elements ?? {}}
        onClose={() => setSearchOpen(false)}
        onSelect={(id) => {
          setActiveTab("canvas");
          engine.focusElement(id);
        }}
      />

      <FolderDialog
        open={folderDialogOpen}
        activeFolderPath={folderPath}
        onClose={() => setFolderDialogOpen(false)}
        onSwitchFolder={handleSwitchFolder}
      />
    </div>
  );
}
