import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from "pdfjs-dist";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Columns2,
  ExternalLink,
  ListTree,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Square,
  X,
  ZoomIn,
  ZoomOut,
  Scissors,
} from "lucide-react";
import type { HighlightColor, PdfHighlight, PdfReadingState } from "../../shared/canvas";
import { api } from "../lib/api";
import { cropPageCanvas, resolveSnipRect } from "./snip";
import { useCanvasStore } from "../store/canvasStore";
import { useTabsStore } from "../store/tabsStore";
import { excerptCardCounts, setHighlightDragData } from "./excerpts";
import {
  HighlightLayer,
  HighlightPopover,
  HighlightsList,
  SelectionToolbar,
  SnipOverlay,
  type PageHighlightBox,
} from "./HighlightUI";
import {
  EMPTY_HIGHLIGHTS,
  cleanExcerptText,
  highlightsToMarkdown,
  hitTestHighlight,
  rangeToHighlightRects,
  sortHighlights,
} from "./highlights";
import { assetUrl } from "../lib/api";
import { getLoadedPdfJs, loadPdfJs } from "./pdfWorker";

interface OutlineItem {
  title: string;
  pageNumber: number | null;
  children: OutlineItem[];
}

interface PdfReaderProps {
  assetId: string;
  fileName: string;
  initialState: PdfReadingState;
  mode: "tab" | "floating";
  onStateChange: (patch: Partial<PdfReadingState>) => void;
  onToggleMode: () => void;
  onDock?: (dock: "left" | "right" | "float") => void;
  onClose?: () => void;
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>;
}

const THEME_STYLES: Record<
  PdfReadingState["theme"],
  { bg: string; surface: string; text: string; muted: string; border: string; pageFilter: string }
> = {
  light: {
    bg: "#f2efe9",
    surface: "#ffffff",
    text: "#1c1917",
    muted: "#78716c",
    border: "rgba(28, 25, 23, 0.1)",
    pageFilter: "none",
  },
  sepia: {
    bg: "#e9dcc0",
    surface: "#f5ebd6",
    text: "#3b2f1e",
    muted: "#7a6648",
    border: "rgba(59, 47, 30, 0.14)",
    pageFilter: "sepia(0.32) contrast(0.96) brightness(0.97)",
  },
  dark: {
    bg: "#121316",
    surface: "#1c1e24",
    text: "#e7e9ee",
    muted: "#8f96a3",
    border: "rgba(255, 255, 255, 0.1)",
    pageFilter: "invert(0.9) hue-rotate(180deg) brightness(0.94)",
  },
};

function computeSpread(
  page: number,
  pageCount: number,
  viewMode: "single" | "spread",
  coverPageOffset: boolean
): number[] {
  const clamped = Math.max(1, Math.min(pageCount, page));
  if (viewMode === "single" || pageCount === 1) return [clamped];
  if (coverPageOffset) {
    if (clamped === 1) return [1];
    const left = clamped % 2 === 0 ? clamped : clamped - 1;
    return left + 1 <= pageCount ? [left, left + 1] : [left];
  }
  const left = clamped % 2 === 1 ? clamped : clamped - 1;
  return left + 1 <= pageCount ? [left, left + 1] : [left];
}

export function PdfReader({
  assetId,
  fileName,
  initialState,
  mode,
  onStateChange,
  onToggleMode,
  onDock,
  onClose,
  dragHandleProps,
}: PdfReaderProps) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [outline, setOutline] = useState<OutlineItem[]>([]);

  const [currentPage, setCurrentPage] = useState(initialState.lastPage);
  const [pageInput, setPageInput] = useState(String(initialState.lastPage));
  const [viewMode, setViewMode] = useState(initialState.viewMode);
  const [coverOffset, setCoverOffset] = useState(initialState.coverPageOffset);
  const [theme, setTheme] = useState(initialState.theme);
  const [zoom, setZoom] = useState<number | "fit-width" | "fit-page">(initialState.zoom);
  const [sidebarOpen, setSidebarOpen] = useState(initialState.sidebarOpen);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const outlineLoadedRef = useRef(false);

  // ---- Highlights (pure overlay state; never touches page rendering) ----
  const storedHighlights = useCanvasStore((s) => s.document?.pdfHighlights?.[assetId]);
  const highlights = storedHighlights ?? EMPTY_HIGHLIGHTS;
  const addPdfHighlight = useCanvasStore((s) => s.addPdfHighlight);
  const updatePdfHighlight = useCanvasStore((s) => s.updatePdfHighlight);
  const removePdfHighlight = useCanvasStore((s) => s.removePdfHighlight);
  const addExcerptCard = useCanvasStore((s) => s.addExcerptCard);
  // Re-renders only when this book's card counts change (selector result is a stable string)
  const cardKey = useCanvasStore((s) => excerptCardCounts(s.document?.elements, assetId).key);
  const cardCounts = useMemo(
    () => excerptCardCounts(useCanvasStore.getState().document?.elements, assetId).counts,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cardKey, assetId]
  );
  const pendingJump = useTabsStore((s) => s.pendingJump);
  const [toast, setToast] = useState<string | null>(null);
  const [sidebarTab, setSidebarTab] = useState<"contents" | "highlights">("contents");
  const [pendingSel, setPendingSel] = useState<{
    text: string;
    rects: PdfHighlight["rects"];
    anchor: { x: number; y: number };
  } | null>(null);
  const [activeHl, setActiveHl] = useState<{ id: string; anchor: { x: number; y: number } } | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [lastColor, setLastColor] = useState<HighlightColor>(() => {
    try {
      const saved = window.localStorage.getItem("dock.highlightColor");
      if (saved === "yellow" || saved === "green" || saved === "blue" || saved === "pink" || saved === "purple") {
        return saved;
      }
    } catch {
      // ignore
    }
    return "yellow";
  });
  const pageElsRef = useRef(new Map<number, HTMLElement>());
  const registerPage = useCallback((page: number, el: HTMLElement | null) => {
    if (el) pageElsRef.current.set(page, el);
    else pageElsRef.current.delete(page);
  }, []);

  const sortedHighlights = useMemo(() => sortHighlights(highlights), [highlights]);
  // Per-page boxes, rebuilt only when highlights change (keeps HighlightLayer memo hits on zoom)
  const boxesByPage = useMemo(() => {
    const map = new Map<number, PageHighlightBox[]>();
    for (const h of highlights) {
      for (const r of h.rects) {
        let list = map.get(r.page);
        if (!list) {
          list = [];
          map.set(r.page, list);
        }
        list.push({ id: h.id, color: h.color, x: r.x, y: r.y, w: r.w, h: r.h, area: h.kind === "area" });
      }
    }
    return map;
  }, [highlights]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 800, height: 600 });

  const palette = THEME_STYLES[theme];

  // Observe stage size (debounced so dragging floating panel resize handle doesn't thrash renders)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const next = { width: Math.round(rect.width), height: Math.round(rect.height) };
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setStageSize(next), 120);
    });
    ro.observe(el);
    return () => {
      if (timer) clearTimeout(timer);
      ro.disconnect();
    };
  }, []);

  // Load PDF document via local HTTP Range requests. pdf.js is loaded on demand, and auto-fetch +
  // streaming are disabled so only the byte ranges for pages actually viewed are downloaded and kept
  // in worker memory (instead of silently pulling the whole book in the background).
  useEffect(() => {
    let cancelled = false;
    let loadingTask: ReturnType<Awaited<ReturnType<typeof loadPdfJs>>["getDocument"]> | null = null;
    setError(null);
    setPdf(null);
    setOutline([]);
    outlineLoadedRef.current = false;

    loadPdfJs()
      .then((pdfjs) => {
        if (cancelled) return null;
        loadingTask = pdfjs.getDocument({
          url: assetUrl(assetId),
          rangeChunkSize: 65536,
          disableAutoFetch: true,
          disableStream: true,
        });
        return loadingTask.promise;
      })
      .then(async (doc) => {
        if (!doc) return;
        if (cancelled) {
          await doc.destroy();
          return;
        }
        setPdf(doc);
        setPageCount(doc.numPages);
        const clamped = Math.max(1, Math.min(doc.numPages, initialState.lastPage));
        setCurrentPage(clamped);
        setPageInput(String(clamped));
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load PDF");
        }
      });

    return () => {
      cancelled = true;
      void loadingTask?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetId]);

  // Resolve the TOC only once the sidebar is actually opened: resolving every outline destination is
  // one worker round-trip per entry and would otherwise compete with the first page render.
  useEffect(() => {
    if (!pdf || !sidebarOpen || outlineLoadedRef.current) return;
    outlineLoadedRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const rawOutline = await pdf.getOutline();
        if (!rawOutline || cancelled) return;
        const resolveItems = async (items: typeof rawOutline): Promise<OutlineItem[]> =>
          Promise.all(
            items.map(async (item): Promise<OutlineItem> => {
              let pageNumber: number | null = null;
              try {
                let dest = item.dest;
                if (typeof dest === "string") {
                  dest = await pdf.getDestination(dest);
                }
                if (Array.isArray(dest) && dest[0]) {
                  const idx = await pdf.getPageIndex(
                    dest[0] as Parameters<PDFDocumentProxy["getPageIndex"]>[0]
                  );
                  pageNumber = idx + 1;
                }
              } catch {
                pageNumber = null;
              }
              const children =
                item.items && item.items.length > 0 ? await resolveItems(item.items) : [];
              return { title: item.title, pageNumber, children };
            })
          );
        const resolved = await resolveItems(rawOutline);
        if (!cancelled) setOutline(resolved);
      } catch {
        // Non-fatal
        outlineLoadedRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, sidebarOpen]);

  const spreadPages = useMemo(
    () => (pageCount > 0 ? computeSpread(currentPage, pageCount, viewMode, coverOffset) : []),
    [currentPage, pageCount, viewMode, coverOffset]
  );

  // Warm the next spread in the background (parse + fetch its byte ranges) so page turns are instant
  useEffect(() => {
    if (!pdf || spreadPages.length === 0) return;
    const last = spreadPages[spreadPages.length - 1]!;
    const timer = setTimeout(() => {
      for (let p = last + 1; p <= Math.min(pageCount, last + spreadPages.length); p += 1) {
        void pdf.getPage(p).catch(() => undefined);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [pdf, spreadPages, pageCount]);

  const goToPage = useCallback(
    (target: number) => {
      if (pageCount <= 0) return;
      const clamped = Math.max(1, Math.min(pageCount, target));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      onStateChange({ lastPage: clamped });
    },
    [pageCount, onStateChange]
  );

  const nextStep = useCallback(() => {
    if (spreadPages.length === 0) return;
    const lastVisible = spreadPages[spreadPages.length - 1]!;
    goToPage(Math.min(pageCount, lastVisible + 1));
  }, [spreadPages, pageCount, goToPage]);

  const prevStep = useCallback(() => {
    if (spreadPages.length === 0) return;
    const firstVisible = spreadPages[0]!;
    goToPage(Math.max(1, firstVisible - 1));
  }, [spreadPages, goToPage]);

  const adjustZoom = useCallback(
    (delta: number) => {
      const base = typeof zoom === "number" ? zoom : 1.0;
      const next = Math.round(Math.min(4, Math.max(0.4, base + delta)) * 100) / 100;
      setZoom(next);
      onStateChange({ zoom: next });
    },
    [zoom, onStateChange]
  );

  // Intercept Ctrl/Meta + wheel inside the PDF reader so zooming performs crisp vector re-render
  // instead of letting the browser stretch a low-resolution canvas bitmap!
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.15 : -0.15;
      adjustZoom(step);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [adjustZoom]);

  // Keyboard navigation (scoped to panel focus in floating mode so Canvas Space-pan/Esc don't clash)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return;

      if (mode === "floating") {
        const root = rootRef.current;
        const active = document.activeElement;
        if (!root || (!root.contains(active) && !root.matches(":hover"))) {
          return;
        }
      }

      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        nextStep();
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        prevStep();
      } else if (e.key === " ") {
        e.preventDefault();
        nextStep();
      } else if (e.key === "Home") {
        e.preventDefault();
        goToPage(1);
      } else if (e.key === "End") {
        e.preventDefault();
        goToPage(pageCount);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        adjustZoom(0.15);
      } else if (e.key === "-") {
        e.preventDefault();
        adjustZoom(-0.15);
      } else if (e.key === "0") {
        e.preventDefault();
        setZoom("fit-page");
        onStateChange({ zoom: "fit-page" });
      } else if (e.key === "Escape" && onClose) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, nextStep, prevStep, goToPage, pageCount, adjustZoom, onClose, onStateChange]);

  // ---- Highlight handlers ----
  useEffect(() => {
    if (!flashId) return;
    const t = setTimeout(() => setFlashId(null), 1700);
    return () => clearTimeout(t);
  }, [flashId]);

  const jumpToHighlight = useCallback(
    (h: PdfHighlight) => {
      goToPage(h.page);
      setFlashId(h.id);
    },
    [goToPage]
  );

  const rememberColor = (color: HighlightColor) => {
    setLastColor(color);
    try {
      window.localStorage.setItem("dock.highlightColor", color);
    } catch {
      // ignore
    }
  };

  const createHighlight = useCallback(
    (color: HighlightColor): PdfHighlight | null => {
      const sel = pendingSel;
      if (!sel || sel.rects.length === 0) return null;
      const now = new Date().toISOString();
      const h: PdfHighlight = {
        id: `hl-${crypto.randomUUID().slice(0, 8)}`,
        assetId,
        page: Math.min(...sel.rects.map((r) => r.page)),
        rects: sel.rects,
        text: sel.text,
        color,
        kind: "text",
        createdAt: now,
        updatedAt: now,
      };
      addPdfHighlight(h);
      rememberColor(color);
      window.getSelection()?.removeAllRanges();
      setPendingSel(null);
      return h;
    },
    [pendingSel, assetId, addPdfHighlight]
  );

  const readSelection = () => {
    const sel = window.getSelection();
    const stage = stageRef.current;
    if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !stage) return null;
    const range = sel.getRangeAt(0);
    if (!stage.contains(range.commonAncestorContainer)) return null;
    const text = cleanExcerptText(sel.toString());
    if (!text) return null;
    const rects = rangeToHighlightRects(range, pageElsRef.current);
    if (rects.length === 0) return null;
    const clientRects = range.getClientRects();
    const end = clientRects[clientRects.length - 1] ?? range.getBoundingClientRect();
    return { text, rects, anchor: { x: end.left + end.width / 2, y: end.bottom } };
  };

  const onStageMouseUp = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const cx = e.clientX;
    const cy = e.clientY;
    // Let the browser finalize the selection before reading it
    requestAnimationFrame(() => {
      const sel = readSelection();
      if (sel) {
        setActiveHl(null);
        setPendingSel(sel);
        return;
      }
      setPendingSel(null);
      // Plain click: open the highlight under the cursor, if any
      for (const [page, el] of pageElsRef.current) {
        const r = el.getBoundingClientRect();
        if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) continue;
        const hit = hitTestHighlight(highlights, page, (cx - r.left) / r.width, (cy - r.top) / r.height);
        setActiveHl(hit ? { id: hit.id, anchor: { x: cx, y: cy } } : null);
        return;
      }
      setActiveHl(null);
    });
  };

  // Hide the selection bar if the selection goes away (keyboard, click elsewhere); "H" highlights it
  useEffect(() => {
    if (!pendingSel) return;
    const onSelChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) setPendingSel(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "h" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        createHighlight(lastColor);
      }
    };
    document.addEventListener("selectionchange", onSelChange);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("selectionchange", onSelChange);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [pendingSel, createHighlight, lastColor]);

  // Jump requests (e.g. double-clicking an excerpt card) once the document is ready
  useEffect(() => {
    if (!pdf || pendingJump?.assetId !== assetId) return;
    const jump = useTabsStore.getState().consumeJump(assetId);
    if (!jump) return;
    goToPage(jump.page);
    if (jump.highlightId) setFlashId(jump.highlightId);
  }, [pdf, pendingJump, assetId, goToPage]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1600);
    return () => clearTimeout(t);
  }, [toast]);

  const excerptArrows = useCanvasStore((s) => s.excerptArrows);
  const setExcerptArrows = useCanvasStore((s) => s.setExcerptArrows);

  const startHighlightDrag = (h: PdfHighlight, e: React.DragEvent) => {
    setHighlightDragData(e.dataTransfer, { assetId, highlightId: h.id, sourceTitle: fileName }, h.text);
  };

  const sendToCanvas = (h: PdfHighlight) => {
    if (addExcerptCard(h, fileName)) setToast("Added to canvas");
  };

  // ---- Area snips: crop from the page bitmap already on screen (no re-render) ----
  const [snipMode, setSnipMode] = useState(false);
  const [snipBusy, setSnipBusy] = useState(false);
  const cancelSnip = useCallback(() => setSnipMode(false), []);

  const handleSnip = async (sel: { left: number; top: number; right: number; bottom: number }) => {
    const entries: Array<[number, DOMRect]> = [];
    for (const [page, el] of pageElsRef.current) entries.push([page, el.getBoundingClientRect()]);
    const rect = resolveSnipRect(sel, entries);
    const canvas = rect ? pageElsRef.current.get(rect.page)?.querySelector("canvas") : null;
    if (!rect || !canvas || canvas.width === 0) {
      setToast("Drag over a page to snip");
      return;
    }
    setSnipBusy(true);
    try {
      const blob = await cropPageCanvas(canvas, rect);
      if (!blob) throw new Error("crop failed");
      const meta = await api.uploadAsset(blob, `snip-p${rect.page}.png`);
      useCanvasStore.getState().applyOps({ type: "addAsset", asset: meta }, { recordHistory: false });
      const now = new Date().toISOString();
      const h: PdfHighlight = {
        id: `hl-${crypto.randomUUID().slice(0, 8)}`,
        assetId,
        page: rect.page,
        rects: [rect],
        text: "",
        color: lastColor,
        kind: "area",
        imageAssetId: meta.id,
        createdAt: now,
        updatedAt: now,
      };
      addPdfHighlight(h);
      sendToCanvas(h);
      setSnipMode(false);
    } catch {
      setToast("Couldn't save the snip");
    } finally {
      setSnipBusy(false);
    }
  };

  // ---- Markdown export ----
  const exportMarkdown = (target: "copy" | "note") => {
    if (highlights.length === 0) return;
    const md = highlightsToMarkdown(fileName, highlights);
    if (target === "copy") {
      copyText(md);
      setToast("Highlights copied as Markdown");
    } else if (useCanvasStore.getState().addHighlightsNote(assetId, fileName, md)) {
      setToast("Highlights note added to canvas");
    }
  };

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  };

  const activeHighlight = activeHl ? highlights.find((h) => h.id === activeHl.id) ?? null : null;

  const progressPct = pageCount > 1 ? Math.round((currentPage / pageCount) * 100) : 100;

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        background: palette.bg,
        color: palette.text,
        overflow: "hidden",
        outline: "none",
      }}
    >
      {/* Clean book header */}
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
        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <button
            onClick={() => {
              const next = !sidebarOpen;
              setSidebarOpen(next);
              onStateChange({ sidebarOpen: next });
            }}
            title="Table of contents"
            style={readerBtnStyle(palette, sidebarOpen)}
          >
            <ListTree size={15} />
          </button>

          <BookOpen size={14} style={{ opacity: 0.7, flexShrink: 0 }} />
          <span
            style={{
              fontSize: 12.5,
              fontWeight: 600,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              maxWidth: mode === "floating" ? 150 : 280,
            }}
            title={fileName}
          >
            {fileName}
          </span>
        </div>

        {/* Center paging & view controls */}
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <button onClick={prevStep} disabled={currentPage <= 1} style={readerBtnStyle(palette, false)} title="Previous page">
            <ChevronLeft size={15} />
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const num = Number.parseInt(pageInput, 10);
              if (Number.isFinite(num)) goToPage(num);
            }}
            style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12 }}
          >
            <input
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={() => {
                const num = Number.parseInt(pageInput, 10);
                if (Number.isFinite(num)) goToPage(num);
                else setPageInput(String(currentPage));
              }}
              style={{
                width: 40,
                height: 24,
                textAlign: "center",
                borderRadius: 6,
                border: `1px solid ${palette.border}`,
                background: "transparent",
                color: palette.text,
                fontSize: 12,
              }}
            />
            <span style={{ color: palette.muted }}>/ {pageCount || "—"}</span>
          </form>
          <button onClick={nextStep} disabled={currentPage >= pageCount} style={readerBtnStyle(palette, false)} title="Next page">
            <ChevronRight size={15} />
          </button>

          <span style={{ width: 1, height: 18, background: palette.border, margin: "0 4px" }} />

          <button
            onClick={() => {
              const next = viewMode === "spread" ? "single" : "spread";
              setViewMode(next);
              onStateChange({ viewMode: next });
            }}
            style={readerBtnStyle(palette, viewMode === "spread")}
            title={viewMode === "spread" ? "Switch to single page" : "Switch to two-page book spread"}
          >
            {viewMode === "spread" ? <Columns2 size={15} /> : <Square size={14} />}
          </button>

          {viewMode === "spread" && (
            <button
              onClick={() => {
                const next = !coverOffset;
                setCoverOffset(next);
                onStateChange({ coverPageOffset: next });
              }}
              style={{ ...readerBtnStyle(palette, coverOffset), width: "auto", padding: "0 7px", fontSize: 11 }}
              title="Display page 1 solo like a book cover"
            >
              Cover
            </button>
          )}

          <button
            onClick={() => {
              setPendingSel(null);
              setActiveHl(null);
              setSnipMode((v) => !v);
            }}
            style={readerBtnStyle(palette, snipMode)}
            title="Snip an area (figure, table, equation) onto the canvas"
            aria-pressed={snipMode}
          >
            <Scissors size={14} />
          </button>
          <button onClick={() => adjustZoom(-0.15)} style={readerBtnStyle(palette, false)} title="Zoom out (-)">
            <ZoomOut size={14} />
          </button>
          <button
            onClick={() => {
              setZoom("fit-page");
              onStateChange({ zoom: "fit-page" });
            }}
            style={{ ...readerBtnStyle(palette, zoom === "fit-page"), width: "auto", padding: "0 6px", fontSize: 11 }}
            title="Fit page (0)"
          >
            {typeof zoom === "number" ? `${Math.round(zoom * 100)}%` : "Fit"}
          </button>
          <button onClick={() => adjustZoom(0.15)} style={readerBtnStyle(palette, false)} title="Zoom in (+)">
            <ZoomIn size={14} />
          </button>
        </div>

        {/* Right: theme + popout/dock + close */}
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          {(["light", "sepia", "dark"] as const).map((t) => (
            <button
              key={t}
              onClick={() => {
                setTheme(t);
                onStateChange({ theme: t });
              }}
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
              <button onClick={() => onDock("left")} style={readerBtnStyle(palette, false)} title="Dock left">
                <PanelLeft size={14} />
              </button>
              <button onClick={() => onDock("right")} style={readerBtnStyle(palette, false)} title="Dock right">
                <PanelRight size={14} />
              </button>
            </>
          )}

          <button
            onClick={onToggleMode}
            style={readerBtnStyle(palette, false)}
            title={mode === "tab" ? "Pop out to floating panel over canvas" : "Expand to full tab"}
          >
            {mode === "tab" ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>

          <a
            href={assetUrl(assetId)}
            target="_blank"
            rel="noopener noreferrer"
            title="Open raw PDF"
            style={{ ...readerBtnStyle(palette, false), textDecoration: "none" }}
          >
            <ExternalLink size={13} />
          </a>

          {onClose && (
            <button onClick={onClose} style={readerBtnStyle(palette, false)} title="Close">
              <X size={15} />
            </button>
          )}
        </div>
      </div>

      {/* Subtle reading progress bar */}
      <div style={{ height: 2, width: "100%", background: "transparent", flexShrink: 0 }}>
        <div
          style={{
            height: "100%",
            width: `${progressPct}%`,
            background: "var(--accent)",
            transition: "width 160ms ease",
          }}
        />
      </div>

      {/* Body: optional TOC sidebar + book spread stage */}
      <div style={{ flex: 1, minHeight: 0, display: "flex", overflow: "hidden" }}>
        {sidebarOpen && (
          <aside
            style={{
              width: 240,
              flexShrink: 0,
              background: palette.surface,
              borderRight: `1px solid ${palette.border}`,
              overflowY: "auto",
              padding: 12,
              fontSize: 12.5,
            }}
          >
            <div style={{ display: "flex", gap: 4, marginBottom: 10 }}>
              {(["contents", "highlights"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setSidebarTab(tab)}
                  style={{
                    flex: 1,
                    height: 26,
                    borderRadius: 7,
                    border: "none",
                    cursor: "pointer",
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: "0.03em",
                    background: sidebarTab === tab ? "rgba(37,99,235,0.12)" : "transparent",
                    color: sidebarTab === tab ? "var(--accent)" : palette.muted,
                  }}
                >
                  {tab === "contents" ? "CONTENTS" : `HIGHLIGHTS${highlights.length ? ` ${highlights.length}` : ""}`}
                </button>
              ))}
            </div>
            {sidebarTab === "highlights" && (
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 11,
                  color: palette.muted,
                  marginBottom: 8,
                  cursor: "pointer",
                }}
                title="New excerpt cards get an arrow pointing to the book's card on the canvas"
              >
                <input
                  type="checkbox"
                  checked={excerptArrows}
                  onChange={(e) => setExcerptArrows(e.target.checked)}
                  style={{ margin: 0 }}
                />
                Link new cards to the book with an arrow
              </label>
            )}
            {sidebarTab === "highlights" && highlights.length > 0 && (
              <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
                <button
                  onClick={() => exportMarkdown("note")}
                  style={{ ...readerBtnStyle(palette, false), width: "auto", flex: 1, padding: "0 8px", fontSize: 11 }}
                  title="Add all highlights to the canvas as one Markdown note"
                >
                  Note on canvas
                </button>
                <button
                  onClick={() => exportMarkdown("copy")}
                  style={{ ...readerBtnStyle(palette, false), width: "auto", flex: 1, padding: "0 8px", fontSize: 11 }}
                  title="Copy all highlights as Markdown"
                >
                  Copy Markdown
                </button>
              </div>
            )}
            {sidebarTab === "highlights" ? (
              <HighlightsList
                highlights={sortedHighlights}
                palette={palette}
                currentPage={currentPage}
                cardCounts={cardCounts}
                onJump={jumpToHighlight}
                onDragStart={startHighlightDrag}
              />
            ) : outline.length === 0 ? (
              <div style={{ color: palette.muted, fontSize: 12 }}>No outline in this PDF.</div>
            ) : (
              <OutlineList items={outline} currentPage={currentPage} onJump={goToPage} palette={palette} />
            )}
          </aside>
        )}

        <div
          ref={stageRef}
          onMouseUp={onStageMouseUp}
          onScroll={() => {
            if (pendingSel) setPendingSel(null);
            if (activeHl) setActiveHl(null);
          }}
          style={{
            flex: 1,
            minWidth: 0,
            overflow: "auto",
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "flex-start",
            padding: 24,
          }}
        >
          {error && (
            <div style={{ color: "var(--danger)", padding: 24, fontSize: 13.5, margin: "0 auto" }}>
              {error}
            </div>
          )}
          {!error && !pdf && (
            <div style={{ color: palette.muted, padding: 24, fontSize: 13.5, margin: "0 auto" }}>
              Opening book…
            </div>
          )}
          {pdf && spreadPages.length > 0 && (
            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "center",
                flexShrink: 0,
                margin: "0 auto",
                gap: viewMode === "spread" && spreadPages.length === 2 ? 2 : 0,
                boxShadow: "0 14px 40px rgba(0, 0, 0, 0.22)",
                borderRadius: 6,
                background: palette.surface,
              }}
            >
              {spreadPages.map((pageNum) => (
                <PdfPageCanvas
                  key={`${assetId}-${pageNum}`}
                  pdf={pdf}
                  pageNumber={pageNum}
                  zoom={zoom}
                  stageWidth={stageSize.width - 48}
                  stageHeight={stageSize.height - 48}
                  pagesInSpread={spreadPages.length}
                  pageFilter={palette.pageFilter}
                  boxes={boxesByPage.get(pageNum) ?? NO_BOXES}
                  dark={theme === "dark"}
                  flashId={flashId}
                  onRegister={registerPage}
                />
              ))}
            </div>
          )}
        </div>
      </div>

      {snipMode && stageRef.current && (
        <SnipOverlay stage={stageRef.current} busy={snipBusy} onSnip={handleSnip} onCancel={cancelSnip} />
      )}
      {pendingSel && (
        <SelectionToolbar
          anchor={pendingSel.anchor}
          palette={palette}
          lastColor={lastColor}
          onHighlight={(c) => createHighlight(c)}
          onCopy={() => copyText(pendingSel.text)}
          onSendToCanvas={() => {
            const h = createHighlight(lastColor);
            if (h) sendToCanvas(h);
          }}
          onDragToCanvasStart={(e) => {
            // Dragging the button highlights the selection, then carries it to the canvas
            const h = createHighlight(lastColor);
            if (h) startHighlightDrag(h, e);
            else e.preventDefault();
          }}
        />
      )}
      {activeHighlight && activeHl && (
        <HighlightPopover
          key={activeHighlight.id}
          highlight={activeHighlight}
          anchor={activeHl.anchor}
          palette={palette}
          onClose={() => setActiveHl(null)}
          onRecolor={(c) => {
            updatePdfHighlight(assetId, activeHighlight.id, { color: c });
            rememberColor(c);
          }}
          onNote={(note) => updatePdfHighlight(assetId, activeHighlight.id, { note: note || undefined })}
          onCopy={() => copyText(activeHighlight.text)}
          onDelete={() => {
            removePdfHighlight(assetId, activeHighlight.id);
            setActiveHl(null);
          }}
          onSendToCanvas={() => {
            sendToCanvas(activeHighlight);
            setActiveHl(null);
          }}
          onCardCount={cardCounts.get(activeHighlight.id) ?? 0}
        />
      )}
      {toast && (
        <div
          role="status"
          style={{
            position: "absolute",
            left: "50%",
            bottom: 18,
            transform: "translateX(-50%)",
            padding: "7px 12px",
            borderRadius: 8,
            background: "rgba(15, 23, 42, 0.88)",
            color: "#fff",
            fontSize: 12,
            fontWeight: 600,
            pointerEvents: "none",
            zIndex: 5,
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}

const NO_BOXES: readonly PageHighlightBox[] = [];

function OutlineList({
  items,
  currentPage,
  onJump,
  palette,
  depth = 0,
}: {
  items: OutlineItem[];
  currentPage: number;
  onJump: (page: number) => void;
  palette: (typeof THEME_STYLES)["light"];
  depth?: number;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {items.map((item, idx) => (
        <div key={`${item.title}-${idx}`}>
          <button
            onClick={() => item.pageNumber && onJump(item.pageNumber)}
            disabled={!item.pageNumber}
            style={{
              width: "100%",
              textAlign: "left",
              padding: `5px 8px 5px ${8 + depth * 12}px`,
              borderRadius: 6,
              border: "none",
              background:
                item.pageNumber === currentPage ? "rgba(37,99,235,0.12)" : "transparent",
              color: item.pageNumber === currentPage ? "var(--accent)" : palette.text,
              fontSize: 12.5,
              cursor: item.pageNumber ? "pointer" : "default",
              display: "flex",
              justifyContent: "space-between",
              gap: 6,
            }}
          >
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {item.title}
            </span>
            {item.pageNumber && (
              <span style={{ color: palette.muted, fontSize: 11, flexShrink: 0 }}>
                {item.pageNumber}
              </span>
            )}
          </button>
          {item.children.length > 0 && (
            <OutlineList
              items={item.children}
              currentPage={currentPage}
              onJump={onJump}
              palette={palette}
              depth={depth + 1}
            />
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Memory budget per page. The whole page is drawn once into a base bitmap of at most
 * BASE_PAGE_PIXELS (~16 MB RGBA). When zoomed in so far that the base would be blurry, a second
 * "detail" bitmap is drawn at full device resolution for just the part of the page on screen
 * (plus a small margin), and redrawn as you scroll. Two zoomed pages stay well under ~60 MB.
 */
const BASE_PAGE_PIXELS = 4_000_000;
/** Screen pixels drawn beyond the visible edge of the detail tile, so small scrolls stay sharp. */
const DETAIL_MARGIN_PX = 160;
const DETAIL_DEBOUNCE_MS = 120;

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let cur = el?.parentElement ?? null; cur; cur = cur.parentElement) {
    const style = getComputedStyle(cur);
    if (/(auto|scroll)/.test(style.overflowY + style.overflowX)) return cur;
  }
  return null;
}

/** Draw a page (or the region of it at `offset`, sized `w`×`h` CSS px) into a fresh canvas. */
async function renderPageRegion(
  page: PDFPageProxy,
  viewport: ReturnType<PDFPageProxy["getViewport"]>,
  outputScale: number,
  region: { x: number; y: number; w: number; h: number },
  onTask: (task: RenderTask) => void
): Promise<HTMLCanvasElement | null> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(region.w * outputScale));
  canvas.height = Math.max(1, Math.floor(region.h * outputScale));
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const transform = [outputScale, 0, 0, outputScale, -region.x * outputScale, -region.y * outputScale];
  const task = page.render({ canvasContext: ctx, viewport, transform });
  onTask(task);
  try {
    await task.promise;
    return canvas;
  } catch (err) {
    canvas.width = 0;
    canvas.height = 0;
    throw err;
  }
}

/** Copy a finished bitmap into a visible canvas in one frame, then free the source. */
function swapInto(target: HTMLCanvasElement, source: HTMLCanvasElement): void {
  target.width = source.width;
  target.height = source.height;
  target.getContext("2d", { alpha: false })?.drawImage(source, 0, 0);
  source.width = 0;
  source.height = 0;
}

const PdfPageCanvas = memo(function PdfPageCanvas({
  pdf,
  pageNumber,
  zoom,
  stageWidth,
  stageHeight,
  pagesInSpread,
  pageFilter,
  boxes,
  dark,
  flashId,
  onRegister,
}: {
  pdf: PDFDocumentProxy;
  pageNumber: number;
  zoom: number | "fit-width" | "fit-page";
  stageWidth: number;
  stageHeight: number;
  pagesInSpread: number;
  pageFilter: string;
  boxes: readonly PageHighlightBox[];
  dark: boolean;
  flashId: string | null;
  onRegister: (page: number, el: HTMLElement | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const detailRef = useRef<HTMLCanvasElement | null>(null);
  const wrapperElRef = useRef<HTMLDivElement | null>(null);
  /** Page + CSS scale of the current base render, for drawing detail tiles on scroll. */
  const detailSourceRef = useRef<{ page: PDFPageProxy; scale: number; cssW: number; cssH: number } | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const baseSizeRef = useRef<{ width: number; height: number } | null>(null);
  const renderedOnceRef = useRef(false);
  // Page proxy + text content are fetched once per page and reused across zoom/resize re-renders
  const pagePromiseRef = useRef<Promise<PDFPageProxy> | null>(null);
  const textContentRef = useRef<Awaited<ReturnType<PDFPageProxy["getTextContent"]>> | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  // Release page resources (decoded fonts/images, operator lists) only when the page leaves the view
  useEffect(() => {
    pagePromiseRef.current = null;
    textContentRef.current = null;
    return () => {
      const pending = pagePromiseRef.current;
      pagePromiseRef.current = null;
      textContentRef.current = null;
      void pending?.then((page) => page.cleanup()).catch(() => undefined);
      // Free the backing stores immediately instead of waiting for GC
      for (const canvas of [canvasRef.current, detailRef.current]) {
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
      }
      detailSourceRef.current = null;
      renderedOnceRef.current = false;
    };
  }, [pdf, pageNumber]);

  useEffect(() => {
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const computeCssDimensions = (baseW: number, baseH: number) => {
      const availW = Math.max(120, stageWidth / pagesInSpread - 4);
      const availH = Math.max(120, stageHeight);
      let scale = 1;
      if (zoom === "fit-page") {
        scale = Math.min(availW / baseW, availH / baseH);
      } else if (zoom === "fit-width") {
        scale = availW / baseW;
      } else {
        scale = zoom;
      }
      scale = Math.max(0.3, Math.min(4, scale));
      return {
        scale,
        cssW: Math.floor(baseW * scale),
        cssH: Math.floor(baseH * scale),
      };
    };

    // The detail tile was drawn for the old zoom: hide it until the next one is ready
    detailSourceRef.current = null;
    if (detailRef.current) detailRef.current.style.display = "none";

    // Instant flicker-free CSS preview resize while crisp vector re-render prepares offscreen
    if (baseSizeRef.current && renderedOnceRef.current) {
      const { cssW, cssH } = computeCssDimensions(
        baseSizeRef.current.width,
        baseSizeRef.current.height
      );
      setSize({ width: cssW, height: cssH });
      if (canvasRef.current) {
        canvasRef.current.style.width = `${cssW}px`;
        canvasRef.current.style.height = `${cssH}px`;
      }
    }

    // Detail tile: the on-screen part of a zoomed-in page at full device resolution
    let detailTask: RenderTask | null = null;
    let detailTimer: ReturnType<typeof setTimeout> | null = null;
    let detailSeq = 0;
    const scroller = findScrollParent(wrapperElRef.current);

    const renderDetail = async () => {
      const src = detailSourceRef.current;
      const wrapper = wrapperElRef.current;
      const tile = detailRef.current;
      if (cancelled || !src || !wrapper || !tile) return;
      const pageRect = wrapper.getBoundingClientRect();
      const view = scroller
        ? scroller.getBoundingClientRect()
        : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      // Visible part of the page, in page CSS px, widened by a margin and clamped to the page
      const left = Math.max(0, Math.floor(view.left - pageRect.left - DETAIL_MARGIN_PX));
      const top = Math.max(0, Math.floor(view.top - pageRect.top - DETAIL_MARGIN_PX));
      const right = Math.min(src.cssW, Math.ceil(view.right - pageRect.left + DETAIL_MARGIN_PX));
      const bottom = Math.min(src.cssH, Math.ceil(view.bottom - pageRect.top + DETAIL_MARGIN_PX));
      if (right <= left || bottom <= top) {
        // Page scrolled out of view: free the tile
        tile.width = 0;
        tile.height = 0;
        tile.style.display = "none";
        return;
      }
      const seq = ++detailSeq;
      detailTask?.cancel();
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const region = { x: left, y: top, w: right - left, h: bottom - top };
      try {
        const viewport = src.page.getViewport({ scale: src.scale });
        const drawn = await renderPageRegion(src.page, viewport, dpr, region, (t) => {
          detailTask = t;
        });
        if (!drawn) return;
        if (cancelled || seq !== detailSeq || detailSourceRef.current !== src) {
          drawn.width = 0;
          drawn.height = 0;
          return;
        }
        swapInto(tile, drawn);
        tile.style.left = `${region.x}px`;
        tile.style.top = `${region.y}px`;
        tile.style.width = `${region.w}px`;
        tile.style.height = `${region.h}px`;
        tile.style.display = "block";
      } catch {
        // Superseded by a newer tile
      }
    };

    function requestDetail() {
      if (detailTimer) clearTimeout(detailTimer);
      detailTimer = setTimeout(() => {
        detailTimer = null;
        void renderDetail();
      }, DETAIL_DEBOUNCE_MS);
    }

    const onViewportChange = () => {
      if (detailSourceRef.current) requestDetail();
    };
    (scroller ?? window).addEventListener("scroll", onViewportChange, { passive: true });
    window.addEventListener("resize", onViewportChange);

    const performRender = async () => {
      try {
        if (!pagePromiseRef.current) pagePromiseRef.current = pdf.getPage(pageNumber);
        const page = await pagePromiseRef.current;
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        baseSizeRef.current = { width: base.width, height: base.height };

        const { scale, cssW, cssH } = computeCssDimensions(base.width, base.height);
        const viewport = page.getViewport({ scale });

        // Base bitmap: device-pixel crisp when it fits the budget, otherwise capped (detail tiles
        // then restore full sharpness for the visible part)
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const budgetScale = Math.sqrt(BASE_PAGE_PIXELS / Math.max(1, cssW * cssH));
        const outputScale = Math.max(0.5, Math.min(dpr, budgetScale));

        // Drawn offscreen and swapped in one frame, so the visible page never flashes white
        const drawn = await renderPageRegion(page, viewport, outputScale, { x: 0, y: 0, w: cssW, h: cssH }, (t) => {
          renderTask = t;
        });
        if (!drawn) return;
        if (cancelled) {
          drawn.width = 0;
          drawn.height = 0;
          return;
        }

        const canvas = canvasRef.current;
        if (canvas) {
          swapInto(canvas, drawn);
          canvas.style.width = `${cssW}px`;
          canvas.style.height = `${cssH}px`;
          renderedOnceRef.current = true;
          setSize({ width: cssW, height: cssH });
        }

        if (outputScale < dpr * 0.98) {
          detailSourceRef.current = { page, scale, cssW, cssH };
          requestDetail();
        } else if (detailRef.current) {
          // Whole page is already sharp: drop the detail tile's memory
          detailRef.current.width = 0;
          detailRef.current.height = 0;
          detailRef.current.style.display = "none";
        }

        // Build selectable text layer offscreen, then swap atomically
        if (!cancelled && textLayerRef.current) {
          const pdfjs = getLoadedPdfJs();
          if (!pdfjs) return;
          try {
            if (!textContentRef.current) textContentRef.current = await page.getTextContent();
            if (cancelled || !textLayerRef.current) return;
            const scratch = document.createElement("div");
            scratch.style.setProperty("--scale-factor", String(viewport.scale));
            textLayer = new pdfjs.TextLayer({
              textContentSource: textContentRef.current,
              container: scratch,
              viewport,
            });
            await textLayer.render();
            if (cancelled || !textLayerRef.current) return;
            const container = textLayerRef.current;
            container.style.width = `${cssW}px`;
            container.style.height = `${cssH}px`;
            container.style.setProperty("--scale-factor", String(viewport.scale));
            container.replaceChildren(...Array.from(scratch.childNodes));
          } catch {
            // Text layer optional if PDF has exotic font encoding
          }
        }
      } catch {
        // Cancelled render task or disposed page
      }
    };

    // Debounce crisp re-render slightly during rapid wheel zooms; first paint runs immediately
    if (renderedOnceRef.current) {
      debounceTimer = setTimeout(() => void performRender(), 90);
    } else {
      void performRender();
    }

    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (detailTimer) clearTimeout(detailTimer);
      (scroller ?? window).removeEventListener("scroll", onViewportChange);
      window.removeEventListener("resize", onViewportChange);
      renderTask?.cancel();
      detailTask?.cancel();
      textLayer?.cancel();
    };
  }, [pdf, pageNumber, zoom, stageWidth, stageHeight, pagesInSpread]);

  const wrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapperElRef.current = el;
      onRegister(pageNumber, el);
    },
    [onRegister, pageNumber]
  );

  return (
    <div
      ref={wrapperRef}
      data-page={pageNumber}
      style={{
        position: "relative",
        width: size.width || undefined,
        height: size.height || undefined,
        background: "#ffffff",
        flexShrink: 0,
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          display: "block",
          filter: pageFilter,
        }}
      />
      <canvas
        ref={detailRef}
        aria-hidden
        style={{
          position: "absolute",
          display: "none",
          pointerEvents: "none",
          filter: pageFilter,
        }}
      />
      <HighlightLayer boxes={boxes} dark={dark} flashId={flashId} />
      <div
        ref={textLayerRef}
        className="pdf-text-layer"
        style={{
          position: "absolute",
          inset: 0,
          overflow: "hidden",
          opacity: 0.22,
          lineHeight: 1,
          userSelect: "text",
        }}
      />
    </div>
  );
});

function readerBtnStyle(
  palette: (typeof THEME_STYLES)["light"],
  active: boolean
): React.CSSProperties {
  return {
    width: 28,
    height: 28,
    borderRadius: 7,
    border: "none",
    background: active ? "rgba(37, 99, 235, 0.14)" : "transparent",
    color: active ? "var(--accent)" : palette.text,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    padding: 0,
  };
}
