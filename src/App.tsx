import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import "./styles/theme.css";
import { DEFAULT_PDF_READING_STATE } from "../shared/canvas";
import { CanvasEngine } from "./canvas/CanvasEngine";
import { CanvasViewport } from "./canvas/CanvasViewport";
import { isMarkdownFile } from "./canvas/ingestion";
import { Minimap } from "./canvas/Minimap";
import { FileCardOverlay } from "./components/FileCardOverlay";
import { FolderDialog } from "./components/FolderDialog";
import { LinkCardOverlay } from "./components/LinkCardOverlay";
import { NoteCardOverlay } from "./components/NoteCardOverlay";
import { PdfCardOverlay } from "./components/PdfCardOverlay";
import { SearchPalette } from "./components/SearchPalette";
import { TextEditorOverlay } from "./components/TextEditorOverlay";
import { FrameTitleEditor } from "./components/FrameTitleEditor";
import { FramesPanel } from "./components/FramesPanel";
import { ExcerptCardOverlay } from "./components/ExcerptCardOverlay";
import type { ExcerptElement } from "../shared/canvas";
import { Toolbar } from "./components/Toolbar";
import { TopBar } from "./components/TopBar";
import { getConnectorGeometry } from "./lib/geometry";
import { isSafeExternalUrl } from "./lib/urlParser";
import { hasUnsavedChanges, useCanvasStore } from "./store/canvasStore";
import { useTabsStore } from "./store/tabsStore";

// Readers (and pdf.js behind them) load only when a PDF/Markdown file is actually opened
const PdfReader = lazy(() => import("./pdf/PdfReader").then((m) => ({ default: m.PdfReader })));
const MarkdownReader = lazy(() =>
  import("./components/MarkdownReader").then((m) => ({ default: m.MarkdownReader }))
);
const FloatingPdfPanel = lazy(() =>
  import("./pdf/FloatingPdfPanel").then((m) => ({ default: m.FloatingPdfPanel }))
);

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
  const requestJump = useTabsStore((s) => s.requestJump);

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
        return;
      }
      if (window.__TAURI_INTERNALS__ && (e.ctrlKey || e.metaKey)) {
        const k = e.key.toLowerCase();
        if (k === "w" && !e.shiftKey) {
          e.preventDefault();
          void (async () => {
            await flushSave();
            const { invoke } = await import("@tauri-apps/api/core");
            await invoke("hide_main_window");
          })();
          return;
        }
        if (k === "q" && e.shiftKey) {
          e.preventDefault();
          void (async () => {
            const saved = await flushSave();
            if (!saved && !window.confirm("Some changes could not be saved to disk yet. Quit anyway and lose them?")) {
              return;
            }
            const { invoke } = await import("@tauri-apps/api/core");
            await invoke("quit_app");
          })();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [flushSave]);

  useEffect(() => {
    if (!window.__TAURI_INTERNALS__) return;
    let unlistenCanvas: (() => void) | null = null;
    let unlistenHide: (() => void) | null = null;
    let disposed = false;

    void (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (disposed) return;
      // Quick Note wrote a new card straight to disk: merge it in, never reload over local edits
      unlistenCanvas = await listen("parking://canvas-updated", () => {
        void useCanvasStore.getState().mergeRemoteChanges();
      });
      unlistenHide = await listen("parking://flush-save", () => {
        void flushSave();
      });
    })();

    return () => {
      disposed = true;
      unlistenCanvas?.();
      unlistenHide?.();
    };
  }, [load, flushSave]);

  useEffect(() => {
    engine.onActivateElement = (el) => {
      if (el.type === "excerpt") {
        openExcerptSource(el);
      } else if (el.type === "pdf") {
        openPdf(el.assetId, el.title || el.fileName.replace(/\.pdf$/i, ""), "pdf");
      } else if (el.type === "file" && isMarkdownFile(el.fileName, el.mimeType)) {
        openPdf(el.assetId, el.fileName, "markdown");
      } else if (el.type === "link" && isSafeExternalUrl(el.url)) {
        window.open(el.url, "_blank", "noopener,noreferrer");
      }
    };
    return () => {
      engine.onActivateElement = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, openPdf]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      void flushSave();
      if (hasUnsavedChanges()) e.preventDefault();
    };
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
    setSearchOpen(false);
    engine.clearCaches();
    resetTabs();
  };

  /** Open the book an excerpt came from, at its page, pulsing the source highlight. */
  function openExcerptSource(el: ExcerptElement) {
    requestJump({ assetId: el.assetId, page: el.page, highlightId: el.highlightId });
    openPdf(el.assetId, el.sourceTitle, "pdf");
  }

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const editingEl = editingId && canvasDoc ? canvasDoc.elements[editingId] : undefined;
  const editingFrame = editingEl?.type === "frame" ? editingEl : null;

  const exportFrame = async (frameId: string) => {
    const blob = await engine.exportFrameAsPng(frameId);
    if (!blob) return;
    const frame = canvasDoc?.elements[frameId];
    const base = (frame?.type === "frame" && frame.title.trim()) || "frame";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${base.replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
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
        pdfTabs={pdfTabs.map((t) => ({ id: t.assetId, label: t.title, kind: t.kind }))}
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
              Could not reach local Dock server: {loadError}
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
                  const overlayCards = visibleIds.map((id, orderIdx) => {
                    const el = canvasDoc.elements[id];
                    if (!el) return null;
                    let node = null;
                    if (el.type === "note") {
                      node = (
                        <NoteCardOverlay
                          element={el}
                          isEditing={editingId === el.id}
                          isSelected={selectedSet.has(el.id)}
                        />
                      );
                    } else if (el.type === "text" && editingId === el.id) {
                      node = <TextEditorOverlay element={el} />;
                    } else if (el.type === "file") {
                      node = (
                        <FileCardOverlay
                          element={el}
                          isSelected={selectedSet.has(el.id)}
                          onOpenMarkdown={(assetId, title) => openPdf(assetId, title, "markdown")}
                        />
                      );
                    } else if (el.type === "link") {
                      node = (
                        <LinkCardOverlay
                          element={el}
                          isSelected={selectedSet.has(el.id)}
                          isHovered={hoveredLinkId === el.id}
                        />
                      );
                    } else if (el.type === "excerpt") {
                      node = (
                        <ExcerptCardOverlay
                          element={el}
                          isSelected={selectedSet.has(el.id)}
                          onOpenSource={openExcerptSource}
                        />
                      );
                    } else if (el.type === "pdf") {
                      node = (
                        <PdfCardOverlay
                          element={el}
                          readingState={canvasDoc.pdfReadingState[el.assetId]}
                          isSelected={selectedSet.has(el.id)}
                          onOpen={openPdf}
                        />
                      );
                    }
                    if (!node) return null;
                    return (
                      <div
                        key={el.id}
                        style={{
                          position: "absolute",
                          left: 0,
                          top: 0,
                          // Selected cards render above unselected ones so the selection box never wraps a half-covered card
                          zIndex: selectedSet.has(el.id) ? visibleIds.length + orderIdx + 1 : orderIdx + 1,
                          pointerEvents: "none",
                        }}
                      >
                        {node}
                      </div>
                    );
                  });

                  // Render connectors attached to DOM cards above card overlays so links between notes/cards are never hidden
                  const isDomCard = (elId?: string) => {
                    if (!elId) return false;
                    const t = canvasDoc.elements[elId]?.type;
                    return t === "note" || t === "link" || t === "pdf" || t === "file" || t === "excerpt";
                  };
                  const topArrows = visibleIds
                    .map((id) => canvasDoc.elements[id])
                    .filter(
                      (el): el is Extract<typeof el, { type: "connector" }> =>
                        Boolean(
                          el &&
                            el.type === "connector" &&
                            (isDomCard(el.startBinding?.elementId) || isDomCard(el.endBinding?.elementId))
                        )
                    );

                  return (
                    <>
                      {overlayCards}
                      {topArrows.length > 0 && (
                        <svg
                          width="1"
                          height="1"
                          style={{
                            position: "absolute",
                            left: 0,
                            top: 0,
                            overflow: "visible",
                            zIndex: visibleIds.length * 2 + 5,
                            pointerEvents: "none",
                          }}
                        >
                          {topArrows.map((conn) => {
                            const { start, cp, end, isCurved } = getConnectorGeometry(conn);
                            const from = isCurved ? cp : start;
                            const angle = Math.atan2(end.y - from.y, end.x - from.x);
                            const headLen = Math.max(10, conn.strokeWidth * 4.5);
                            const x1 = end.x - headLen * Math.cos(angle - Math.PI / 6);
                            const y1 = end.y - headLen * Math.sin(angle - Math.PI / 6);
                            const x2 = end.x - headLen * Math.cos(angle + Math.PI / 6);
                            const y2 = end.y - headLen * Math.sin(angle + Math.PI / 6);
                            const d = isCurved
                              ? `M ${start.x} ${start.y} Q ${cp.x} ${cp.y} ${end.x} ${end.y}`
                              : `M ${start.x} ${start.y} L ${end.x} ${end.y}`;
                            return (
                              <g key={conn.id} opacity={conn.opacity}>
                                <path
                                  d={d}
                                  fill="none"
                                  stroke={conn.strokeColor}
                                  strokeWidth={conn.strokeWidth}
                                  strokeLinecap="round"
                                />
                                {conn.connectorKind === "arrow" && (
                                  <path
                                    d={`M ${x1} ${y1} L ${end.x} ${end.y} L ${x2} ${y2}`}
                                    fill="none"
                                    stroke={conn.strokeColor}
                                    strokeWidth={conn.strokeWidth}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                  />
                                )}
                              </g>
                            );
                          })}
                        </svg>
                      )}
                    </>
                  );
                }}
              >
                <Toolbar onZoomToFrame={(id) => engine.zoomToFrame(id)} onExportFrame={exportFrame} />
                {canvasDoc && <FramesPanel elements={canvasDoc.elements} onJump={(id) => engine.zoomToFrame(id)} />}
                {editingFrame && <FrameTitleEditor key={editingFrame.id} frame={editingFrame} />}
                {showMinimap && canvasDoc && (
                  <Minimap
                    onFocusFrame={(id) => engine.zoomToFrame(id)}
                    onFitAll={() => engine.fitToContent()}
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
                <Suspense fallback={<div className="empty-state">Opening reader…</div>}>
                {activePdfTab.kind === "markdown" ? (
                  <MarkdownReader
                    key={activePdfTab.assetId}
                    assetId={activePdfTab.assetId}
                    fileName={activePdfTab.title}
                    mode="tab"
                    onToggleMode={() =>
                      popOutToFloating(activePdfTab.assetId, activePdfTab.title, "markdown")
                    }
                    onClose={() => setActiveTab("canvas")}
                  />
                ) : (
                  <PdfReader
                    key={activePdfTab.assetId}
                    assetId={activePdfTab.assetId}
                    fileName={activePdfTab.title}
                    initialState={
                      canvasDoc?.pdfReadingState[activePdfTab.assetId] ?? DEFAULT_PDF_READING_STATE
                    }
                    mode="tab"
                    onStateChange={(patch) => updatePdfState(activePdfTab.assetId, patch)}
                    onToggleMode={() =>
                      popOutToFloating(activePdfTab.assetId, activePdfTab.title, "pdf")
                    }
                    onClose={() => setActiveTab("canvas")}
                  />
                )}
                </Suspense>
              </div>
            )}

            {floatingPdf && activeTabId === "canvas" && (
              <Suspense fallback={null}>
              <FloatingPdfPanel
                floating={floatingPdf}
                initialState={
                  canvasDoc?.pdfReadingState[floatingPdf.assetId] ?? DEFAULT_PDF_READING_STATE
                }
                onStateChange={(patch) => updatePdfState(floatingPdf.assetId, patch)}
              />
              </Suspense>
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
