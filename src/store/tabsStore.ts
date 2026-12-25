import { create } from "zustand";

export type ReaderKind = "pdf" | "markdown";

export interface PdfTabItem {
  assetId: string;
  title: string;
  kind: ReaderKind;
}

export type FloatingDock = "float" | "left" | "right";

export interface FloatingPdfState {
  assetId: string;
  title: string;
  kind: ReaderKind;
  dock: FloatingDock;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Ask an open (or opening) reader to jump to a page and pulse a highlight. */
export interface ReaderJumpRequest {
  assetId: string;
  page: number;
  highlightId?: string;
}

interface TabsStoreState {
  pendingJump: ReaderJumpRequest | null;
  requestJump: (jump: ReaderJumpRequest) => void;
  consumeJump: (assetId: string) => ReaderJumpRequest | null;
  pdfTabs: PdfTabItem[];
  activeTabId: string; // "canvas" or assetId
  floating: FloatingPdfState | null;

  openPdf: (assetId: string, title: string, kind?: ReaderKind) => void;
  closePdfTab: (assetId: string) => void;
  setActiveTab: (id: string) => void;
  popOutToFloating: (assetId: string, title: string, kind?: ReaderKind) => void;
  expandFloatingToTab: () => void;
  closeFloating: () => void;
  setFloatingDock: (dock: FloatingDock) => void;
  updateFloatingRect: (rect: Partial<Pick<FloatingPdfState, "x" | "y" | "width" | "height">>) => void;
  reset: () => void;
}

export const useTabsStore = create<TabsStoreState>((set, get) => ({
  pendingJump: null,
  requestJump(jump) {
    set({ pendingJump: jump });
  },
  consumeJump(assetId) {
    const jump = get().pendingJump;
    if (!jump || jump.assetId !== assetId) return null;
    set({ pendingJump: null });
    return jump;
  },
  pdfTabs: [],
  activeTabId: "canvas",
  floating: null,

  openPdf(assetId, title, kind = "pdf") {
    const state = get();
    // If already open in floating panel, keep it focused there
    if (state.floating?.assetId === assetId) {
      set({ activeTabId: "canvas" });
      return;
    }
    const exists = state.pdfTabs.some((t) => t.assetId === assetId);
    set({
      pdfTabs: exists ? state.pdfTabs : [...state.pdfTabs, { assetId, title, kind }],
      activeTabId: assetId,
    });
  },

  closePdfTab(assetId) {
    const state = get();
    const nextTabs = state.pdfTabs.filter((t) => t.assetId !== assetId);
    let nextActive = state.activeTabId;
    if (state.activeTabId === assetId) {
      nextActive = nextTabs[nextTabs.length - 1]?.assetId ?? "canvas";
    }
    set({ pdfTabs: nextTabs, activeTabId: nextActive });
  },

  setActiveTab(activeTabId) {
    set({ activeTabId });
  },

  popOutToFloating(assetId, title, kind = "pdf") {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const width = Math.min(680, Math.max(420, Math.round(vw * 0.46)));
    const height = Math.min(vh - 88, Math.max(460, Math.round(vh * 0.82)));
    set((state) => ({
      pdfTabs: state.pdfTabs.filter((t) => t.assetId !== assetId),
      activeTabId: "canvas",
      floating: {
        assetId,
        title,
        kind,
        dock: "float",
        x: Math.max(24, vw - width - 24),
        y: 60,
        width,
        height,
      },
    }));
  },

  expandFloatingToTab() {
    const f = get().floating;
    if (!f) return;
    const exists = get().pdfTabs.some((t) => t.assetId === f.assetId);
    set((state) => ({
      floating: null,
      pdfTabs: exists
        ? state.pdfTabs
        : [...state.pdfTabs, { assetId: f.assetId, title: f.title, kind: f.kind }],
      activeTabId: f.assetId,
    }));
  },

  closeFloating() {
    set({ floating: null });
  },

  setFloatingDock(dock) {
    const f = get().floating;
    if (!f) return;
    set({ floating: { ...f, dock } });
  },

  updateFloatingRect(rect) {
    const f = get().floating;
    if (!f) return;
    set({ floating: { ...f, ...rect } });
  },

  reset() {
    set({ pdfTabs: [], activeTabId: "canvas", floating: null, pendingJump: null });
  },
}));
