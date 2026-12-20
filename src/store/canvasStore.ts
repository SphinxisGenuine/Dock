import { create } from "zustand";
import {
  DEFAULT_PDF_READING_STATE,
  type AssetMeta,
  type CameraState,
  type CanvasDocument,
  type CanvasElement,
  type CanvasPreferences,
  type PdfReadingState,
} from "../../shared/canvas";
import { api } from "../lib/api";

export type ToolId =
  | "select"
  | "hand"
  | "rectangle"
  | "ellipse"
  | "diamond"
  | "arrow"
  | "line"
  | "pen"
  | "eraser"
  | "text"
  | "note";

export type ThemeMode = "light" | "dark";
export type SaveStatus = "idle" | "saving" | "saved" | "error";

export interface StyleState {
  strokeColor: string;
  fillColor: string;
  strokeWidth: number;
  opacity: number;
  sketchy: boolean;
  noteColor: string;
}

export type CanvasOp =
  | { type: "upsert"; element: CanvasElement; toFront?: boolean }
  | { type: "patch"; id: string; patch: Partial<CanvasElement> }
  | { type: "delete"; ids: string[] }
  | { type: "reorder"; zOrder: string[] }
  | { type: "addAsset"; asset: AssetMeta };

export interface ApplyOpsOptions {
  recordHistory?: boolean;
  coalesceKey?: string;
  save?: boolean;
}

interface HistorySnapshot {
  elements: Record<string, CanvasElement>;
  zOrder: string[];
  coalesceKey?: string;
}

const MAX_HISTORY = 100;
const SAVE_DEBOUNCE_MS = 400;
const THEME_STORAGE_KEY = "parking.theme";

function loadInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "dark" || saved === "light") return saved;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function defaultStrokeForTheme(theme: ThemeMode): string {
  return theme === "dark" ? "#e8eaed" : "#1f2328";
}

function defaultNoteColorForTheme(theme: ThemeMode): string {
  return theme === "dark" ? "#2d2a1e" : "#fff7cc";
}

function cloneElements(map: Record<string, CanvasElement>): Record<string, CanvasElement> {
  const copy: Record<string, CanvasElement> = {};
  for (const [k, v] of Object.entries(map)) {
    copy[k] = { ...v };
  }
  return copy;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveInFlight = false;
let saveQueued = false;

export interface CanvasStoreState {
  loadState: "idle" | "loading" | "ready" | "error";
  loadError: string | null;
  folderPath: string;
  folderLabel: string;
  document: CanvasDocument | null;

  theme: ThemeMode;
  saveStatus: SaveStatus;
  saveError: string | null;

  selectedIds: string[];
  activeTool: ToolId;
  editingId: string | null;
  style: StyleState;

  past: HistorySnapshot[];
  future: HistorySnapshot[];

  // Actions
  load: () => Promise<void>;
  switchFolder: (folderPath: string) => Promise<void>;
  toggleTheme: () => void;
  setTheme: (theme: ThemeMode) => void;
  setTool: (tool: ToolId) => void;
  setEditingId: (id: string | null) => void;
  setStyle: (patch: Partial<StyleState>) => void;
  select: (ids: string[]) => void;
  setCamera: (camera: CameraState) => void;
  updatePreferences: (patch: Partial<CanvasPreferences>) => void;
  updatePdfState: (assetId: string, patch: Partial<PdfReadingState>) => void;
  applyOps: (ops: CanvasOp | CanvasOp[], opts?: ApplyOpsOptions) => void;
  bringToFront: (ids: string[]) => void;
  sendToBack: (ids: string[]) => void;
  undo: () => void;
  redo: () => void;
  flushSave: () => Promise<void>;
}

function scheduleSave(get: () => CanvasStoreState): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void get().flushSave();
  }, SAVE_DEBOUNCE_MS);
}

const initialTheme = typeof window !== "undefined" ? loadInitialTheme() : "light";

export const useCanvasStore = create<CanvasStoreState>((set, get) => ({
  loadState: "idle",
  loadError: null,
  folderPath: "",
  folderLabel: "",
  document: null,

  theme: initialTheme,
  saveStatus: "idle",
  saveError: null,

  selectedIds: [],
  activeTool: "select",
  editingId: null,
  style: {
    strokeColor: defaultStrokeForTheme(initialTheme),
    fillColor: "transparent",
    strokeWidth: 2,
    opacity: 1,
    sketchy: false,
    noteColor: defaultNoteColorForTheme(initialTheme),
  },

  past: [],
  future: [],

  async load() {
    set({ loadState: "loading", loadError: null });
    try {
      const res = await api.getCanvas();
      set((state) => ({
        loadState: "ready",
        folderPath: res.folderPath,
        folderLabel: res.label,
        document: res.document,
        selectedIds: [],
        editingId: null,
        past: [],
        future: [],
        saveStatus: "saved",
        saveError: null,
        style: {
          ...state.style,
          sketchy: res.document.preferences.sketchyMode,
        },
      }));
    } catch (err) {
      set({
        loadState: "error",
        loadError: err instanceof Error ? err.message : "Failed to load canvas",
      });
    }
  },

  async switchFolder(folderPath: string) {
    await get().flushSave();
    const res = await api.openFolder(folderPath);
    set((state) => ({
      loadState: "ready",
      loadError: null,
      folderPath: res.folderPath,
      folderLabel: res.label,
      document: res.document,
      selectedIds: [],
      editingId: null,
      past: [],
      future: [],
      saveStatus: "saved",
      saveError: null,
      style: {
        ...state.style,
        sketchy: res.document.preferences.sketchyMode,
      },
    }));
  },

  setTheme(theme: ThemeMode) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage quota errors
    }
    set((state) => {
      const prevDefault = defaultStrokeForTheme(state.theme);
      const prevNote = defaultNoteColorForTheme(state.theme);
      return {
        theme,
        style: {
          ...state.style,
          strokeColor:
            state.style.strokeColor === prevDefault
              ? defaultStrokeForTheme(theme)
              : state.style.strokeColor,
          noteColor:
            state.style.noteColor === prevNote
              ? defaultNoteColorForTheme(theme)
              : state.style.noteColor,
        },
      };
    });
  },

  toggleTheme() {
    get().setTheme(get().theme === "dark" ? "light" : "dark");
  },

  setTool(activeTool: ToolId) {
    set({ activeTool, editingId: activeTool === "select" || activeTool === "text" || activeTool === "note" ? get().editingId : null });
  },

  setEditingId(editingId: string | null) {
    set({ editingId });
  },

  setStyle(patch: Partial<StyleState>) {
    set((state) => {
      const nextStyle = { ...state.style, ...patch };
      if (patch.sketchy !== undefined && state.document) {
        return {
          style: nextStyle,
          document: {
            ...state.document,
            preferences: {
              ...state.document.preferences,
              sketchyMode: patch.sketchy,
            },
          },
        };
      }
      return { style: nextStyle };
    });
    if (patch.sketchy !== undefined && get().document) {
      scheduleSave(get);
    }
  },

  select(ids: string[]) {
    set({ selectedIds: ids });
  },

  setCamera(camera: CameraState) {
    const doc = get().document;
    if (!doc) return;
    set({
      document: {
        ...doc,
        camera,
      },
    });
    scheduleSave(get);
  },

  updatePreferences(patch: Partial<CanvasPreferences>) {
    const doc = get().document;
    if (!doc) return;
    set({
      document: {
        ...doc,
        preferences: {
          ...doc.preferences,
          ...patch,
        },
      },
    });
    scheduleSave(get);
  },

  updatePdfState(assetId: string, patch: Partial<PdfReadingState>) {
    const doc = get().document;
    if (!doc) return;
    const current = doc.pdfReadingState[assetId] ?? DEFAULT_PDF_READING_STATE;
    set({
      document: {
        ...doc,
        pdfReadingState: {
          ...doc.pdfReadingState,
          [assetId]: { ...current, ...patch },
        },
      },
    });
    scheduleSave(get);
  },

  applyOps(inputOps: CanvasOp | CanvasOp[], opts: ApplyOpsOptions = {}) {
    const state = get();
    const doc = state.document;
    if (!doc) return;

    const ops = Array.isArray(inputOps) ? inputOps : [inputOps];
    if (ops.length === 0) return;

    const recordHistory = opts.recordHistory !== false;
    const shouldSave = opts.save !== false;

    let nextElements = doc.elements;
    let nextZOrder = doc.zOrder;
    let nextAssets = doc.assets;
    let nextSelected = state.selectedIds;
    let mutated = false;

    const ensureElementsCopy = () => {
      if (nextElements === doc.elements) nextElements = { ...doc.elements };
    };
    const ensureZCopy = () => {
      if (nextZOrder === doc.zOrder) nextZOrder = [...doc.zOrder];
    };
    const ensureAssetsCopy = () => {
      if (nextAssets === doc.assets) nextAssets = { ...doc.assets };
    };

    for (const op of ops) {
      if (op.type === "upsert") {
        ensureElementsCopy();
        const exists = nextElements[op.element.id] !== undefined;
        nextElements[op.element.id] = op.element;
        if (!exists) {
          ensureZCopy();
          nextZOrder.push(op.element.id);
        } else if (op.toFront) {
          ensureZCopy();
          nextZOrder = nextZOrder.filter((id) => id !== op.element.id);
          nextZOrder.push(op.element.id);
        }
        mutated = true;
      } else if (op.type === "patch") {
        const existing = nextElements[op.id];
        if (!existing) continue;
        ensureElementsCopy();
        nextElements[op.id] = {
          ...existing,
          ...op.patch,
          updatedAt: new Date().toISOString(),
        } as CanvasElement;
        mutated = true;
      } else if (op.type === "delete") {
        if (op.ids.length === 0) continue;
        const removeSet = new Set(op.ids);
        let removedAny = false;
        for (const id of removeSet) {
          if (nextElements[id]) {
            ensureElementsCopy();
            delete nextElements[id];
            removedAny = true;
          }
        }
        if (removedAny) {
          ensureZCopy();
          nextZOrder = nextZOrder.filter((id) => !removeSet.has(id));
          nextSelected = nextSelected.filter((id) => !removeSet.has(id));
          mutated = true;
        }
      } else if (op.type === "reorder") {
        nextZOrder = [...op.zOrder];
        mutated = true;
      } else if (op.type === "addAsset") {
        ensureAssetsCopy();
        nextAssets[op.asset.id] = op.asset;
        mutated = true;
      }
    }

    if (!mutated) return;

    let nextPast = state.past;
    let nextFuture = state.future;
    if (recordHistory) {
      const top = state.past[state.past.length - 1];
      const shouldCoalesce = Boolean(opts.coalesceKey && top?.coalesceKey === opts.coalesceKey);
      if (!shouldCoalesce) {
        const snapshot: HistorySnapshot = {
          elements: cloneElements(doc.elements),
          zOrder: [...doc.zOrder],
          coalesceKey: opts.coalesceKey,
        };
        nextPast = [...state.past.slice(-(MAX_HISTORY - 1)), snapshot];
      }
      nextFuture = [];
    }

    set({
      document: {
        ...doc,
        updatedAt: new Date().toISOString(),
        elements: nextElements,
        zOrder: nextZOrder,
        assets: nextAssets,
      },
      selectedIds: nextSelected,
      editingId: nextElements[state.editingId ?? ""] ? state.editingId : null,
      past: nextPast,
      future: nextFuture,
      saveStatus: shouldSave ? "saving" : state.saveStatus,
    });

    if (shouldSave) {
      scheduleSave(get);
    }
  },

  bringToFront(ids: string[]) {
    const doc = get().document;
    if (!doc || ids.length === 0) return;
    const target = new Set(ids);
    const rest = doc.zOrder.filter((id) => !target.has(id));
    const moved = doc.zOrder.filter((id) => target.has(id));
    get().applyOps({ type: "reorder", zOrder: [...rest, ...moved] });
  },

  sendToBack(ids: string[]) {
    const doc = get().document;
    if (!doc || ids.length === 0) return;
    const target = new Set(ids);
    const rest = doc.zOrder.filter((id) => !target.has(id));
    const moved = doc.zOrder.filter((id) => target.has(id));
    get().applyOps({ type: "reorder", zOrder: [...moved, ...rest] });
  },

  undo() {
    const state = get();
    const doc = state.document;
    if (!doc || state.past.length === 0) return;

    const prev = state.past[state.past.length - 1]!;
    const currentSnapshot: HistorySnapshot = {
      elements: cloneElements(doc.elements),
      zOrder: [...doc.zOrder],
    };

    set({
      document: {
        ...doc,
        updatedAt: new Date().toISOString(),
        elements: cloneElements(prev.elements),
        zOrder: [...prev.zOrder],
      },
      selectedIds: state.selectedIds.filter((id) => Boolean(prev.elements[id])),
      editingId: null,
      past: state.past.slice(0, -1),
      future: [currentSnapshot, ...state.future].slice(0, MAX_HISTORY),
      saveStatus: "saving",
    });
    scheduleSave(get);
  },

  redo() {
    const state = get();
    const doc = state.document;
    if (!doc || state.future.length === 0) return;

    const next = state.future[0]!;
    const currentSnapshot: HistorySnapshot = {
      elements: cloneElements(doc.elements),
      zOrder: [...doc.zOrder],
    };

    set({
      document: {
        ...doc,
        updatedAt: new Date().toISOString(),
        elements: cloneElements(next.elements),
        zOrder: [...next.zOrder],
      },
      selectedIds: state.selectedIds.filter((id) => Boolean(next.elements[id])),
      editingId: null,
      past: [...state.past, currentSnapshot].slice(-MAX_HISTORY),
      future: state.future.slice(1),
      saveStatus: "saving",
    });
    scheduleSave(get);
  },

  async flushSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const doc = get().document;
    if (!doc) return;

    if (saveInFlight) {
      saveQueued = true;
      return;
    }

    saveInFlight = true;
    set({ saveStatus: "saving", saveError: null });

    try {
      const res = await api.saveCanvas(doc);
      // Only update timestamp if document wasn't edited further during save
      if (get().document === doc) {
        set({ saveStatus: "saved", saveError: null, folderLabel: res.label });
      }
    } catch (err) {
      set({
        saveStatus: "error",
        saveError: err instanceof Error ? err.message : "Save failed",
      });
    } finally {
      saveInFlight = false;
      if (saveQueued) {
        saveQueued = false;
        void get().flushSave();
      }
    }
  },
}));
