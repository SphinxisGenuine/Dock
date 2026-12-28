import { create } from "zustand";
import {
  DEFAULT_PDF_READING_STATE,
  type AssetMeta,
  type CameraState,
  type CanvasDocument,
  type CanvasElement,
  type CanvasPreferences,
  type FrameElement,
  type PdfHighlight,
  type ExcerptElement,
  type PdfReadingState,
} from "../../shared/canvas";
import { ApiError, api } from "../lib/api";
import { getElementBounds, unionBounds } from "../lib/geometry";
import { normalizeTextHeights } from "../canvas/textLayout";
import { FRAME_WRAP_PADDING, findContainingFrame, isFrame } from "../canvas/frames";
import {
  buildExcerptElement,
  buildSourceArrow,
  computeExcerptPlacement,
  estimateExcerptSize,
  findPdfCard,
} from "../pdf/excerpts";

const EXCERPT_ARROWS_KEY = "dock.excerptArrows";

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
  | "note"
  | "frame";

export type ThemeMode = "light" | "dark";
export type SaveStatus = "idle" | "saving" | "saved" | "error";

export interface StyleState {
  strokeColor: string;
  fillColor: string;
  strokeWidth: number;
  opacity: number;
  sketchy: boolean;
  noteColor: string;
  fontSize: number;
  fontFamily: "sans" | "serif" | "hand" | "mono";
  bold: boolean;
  italic: boolean;
  underline: boolean;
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

interface HistoryEntry {
  beforeElements: Record<string, CanvasElement | undefined>;
  afterElements: Record<string, CanvasElement | undefined>;
  beforeZOrder?: string[];
  afterZOrder?: string[];
  coalesceKey?: string;
}

const MAX_HISTORY = 100;
const SAVE_DEBOUNCE_MS = 400;
const CAMERA_SAVE_DEBOUNCE_MS = 1500;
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
  return theme === "dark" ? "#262318" : "#fef9e7";
}

function applyElementDiff(
  elements: Record<string, CanvasElement>,
  diff: Record<string, CanvasElement | undefined>
): Record<string, CanvasElement> {
  const next = { ...elements };
  for (const [id, value] of Object.entries(diff)) {
    if (value === undefined) delete next[id];
    else next[id] = value;
  }
  return next;
}

/*
 * Save pipeline. Every change bumps `localRev`; a save sends the whole document and, once the
 * server has written it atomically, marks that revision as saved. Saves never overlap, a failed
 * save is retried with backoff until it succeeds, and `flushSave()` resolves only once every change
 * made before the call is on disk (or reports that it could not be saved).
 */
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelayMs = 0;
let inFlight: Promise<boolean> | null = null;
let localRev = 0;
let savedRev = 0;
/** Folder the current document was loaded from; saves are refused by the server if another folder is open. */
let docFolder = "";
/** Every element id this session has seen, so remote additions (Quick Note) can be merged without resurrecting local deletes. */
const knownIds = new Set<string>();

export function hasUnsavedChanges(): boolean {
  return savedRev < localRev;
}

function resetSaveState(folderPath: string, doc: CanvasDocument): void {
  if (saveTimer) clearTimeout(saveTimer);
  if (retryTimer) clearTimeout(retryTimer);
  saveTimer = null;
  retryTimer = null;
  retryDelayMs = 0;
  localRev = 0;
  savedRev = 0;
  docFolder = folderPath;
  knownIds.clear();
  for (const id of Object.keys(doc.elements)) knownIds.add(id);
}

export interface CanvasStoreState {
  loadState: "idle" | "loading" | "ready" | "error";
  loadError: string | null;
  folderPath: string;
  folderLabel: string;
  document: CanvasDocument | null;
  camera: CameraState;

  theme: ThemeMode;
  saveStatus: SaveStatus;
  saveError: string | null;

  selectedIds: string[];
  activeTool: ToolId;
  editingId: string | null;
  style: StyleState;

  past: HistoryEntry[];
  future: HistoryEntry[];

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
  addPdfHighlight: (highlight: PdfHighlight) => void;
  updatePdfHighlight: (assetId: string, id: string, patch: Partial<Omit<PdfHighlight, "id" | "assetId">>) => void;
  removePdfHighlight: (assetId: string, id: string) => void;
  /** Create an excerpt card for a highlight (next to its PDF card, or at `at`). Returns the card id. */
  addExcerptCard: (highlight: PdfHighlight, sourceTitle: string, opts?: { at?: { x: number; y: number } }) => string | null;
  /** When on, new excerpt cards get an arrow to their book's card. */
  excerptArrows: boolean;
  /** Put a book's highlights on the canvas as one Markdown note (left of the book card). */
  addHighlightsNote: (assetId: string, title: string, markdown: string) => string | null;
  setExcerptArrows: (on: boolean) => void;
  applyOps: (ops: CanvasOp | CanvasOp[], opts?: ApplyOpsOptions) => void;
  /** Wrap the current selection in a new frame; returns the frame id. */
  wrapSelectionInFrame: (title?: string) => string | null;
  bringToFront: (ids: string[]) => void;
  sendToBack: (ids: string[]) => void;
  bringForward: (ids: string[]) => void;
  sendBackward: (ids: string[]) => void;
  undo: () => void;
  redo: () => void;
  /** Write every pending change to disk. Resolves false if it could not be saved (it keeps retrying). */
  flushSave: () => Promise<boolean>;
  /** Pull in elements another window added on disk (Quick Note), keeping local edits and history. */
  mergeRemoteChanges: () => Promise<void>;
}

function scheduleSave(get: () => CanvasStoreState, delayMs = SAVE_DEBOUNCE_MS): void {
  localRev += 1;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void get().flushSave();
  }, delayMs);
}

async function runSave(
  get: () => CanvasStoreState,
  set: (partial: Partial<CanvasStoreState>) => void
): Promise<boolean> {
  const { document: doc, camera } = get();
  if (!doc) return true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const rev = localRev;
  const payload: CanvasDocument = doc.camera === camera ? doc : { ...doc, camera };
  set({ saveStatus: "saving" });
  try {
    const res = await api.saveCanvas(payload, docFolder);
    savedRev = Math.max(savedRev, rev);
    retryDelayMs = 0;
    if (savedRev >= localRev) set({ saveStatus: "saved", saveError: null, folderLabel: res.label });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Save failed";
    set({ saveStatus: "error", saveError: message });
    const permanent = err instanceof ApiError && (err.code === "FOLDER_MISMATCH" || err.status === 413);
    if (!permanent) {
      // Keep trying in the background: the change stays in memory until it reaches disk
      retryDelayMs = Math.min(30_000, retryDelayMs ? retryDelayMs * 2 : 1_000);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void get().flushSave();
      }, retryDelayMs);
    }
    return false;
  }
}

const initialTheme = typeof window !== "undefined" ? loadInitialTheme() : "light";

export const useCanvasStore = create<CanvasStoreState>((set, get) => ({
  loadState: "idle",
  loadError: null,
  folderPath: "",
  folderLabel: "",
  document: null,
  camera: { x: 0, y: 0, zoom: 1 },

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
    fontSize: 18,
    fontFamily: "sans",
    bold: false,
    italic: false,
    underline: false,
  },

  past: [],
  future: [],

  async load() {
    set({ loadState: "loading", loadError: null });
    try {
      if (hasUnsavedChanges() || inFlight) {
        // Never replace a board that still has changes on their way to disk
        const saved = await get().flushSave();
        if (!saved) throw new Error(get().saveError ?? "Unsaved changes could not be written");
      }
      const res = await api.getCanvas();
      res.document = normalizeTextHeights(res.document);
      resetSaveState(res.folderPath, res.document);
      set((state) => ({
        loadState: "ready",
        folderPath: res.folderPath,
        folderLabel: res.label,
        document: res.document,
        camera: res.document.camera,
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
    // Refuse to leave a board whose changes are not on disk yet
    const saved = await get().flushSave();
    if (!saved) throw new Error(get().saveError ?? "Unsaved changes could not be written");
    const res = await api.openFolder(folderPath);
    res.document = normalizeTextHeights(res.document);
    resetSaveState(res.folderPath, res.document);
    set((state) => ({
      loadState: "ready",
      loadError: null,
      folderPath: res.folderPath,
      folderLabel: res.label,
      document: res.document,
      camera: res.document.camera,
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
    if (!get().document) return;
    // Update camera separately so pan/zoom never clones document or re-renders overlays
    set({ camera });
    scheduleSave(get, CAMERA_SAVE_DEBOUNCE_MS);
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

  addPdfHighlight(highlight: PdfHighlight) {
    const doc = get().document;
    if (!doc) return;
    const all = doc.pdfHighlights ?? {};
    set({
      document: {
        ...doc,
        pdfHighlights: { ...all, [highlight.assetId]: [...(all[highlight.assetId] ?? []), highlight] },
      },
    });
    scheduleSave(get);
  },

  updatePdfHighlight(assetId, id, patch) {
    const doc = get().document;
    const list = doc?.pdfHighlights?.[assetId];
    if (!doc || !list) return;
    let changed = false;
    const next = list.map((h) => {
      if (h.id !== id) return h;
      changed = true;
      return { ...h, ...patch, updatedAt: new Date().toISOString() };
    });
    if (!changed) return;
    set({ document: { ...doc, pdfHighlights: { ...doc.pdfHighlights, [assetId]: next } } });
    scheduleSave(get);
    // Keep excerpt cards made from this highlight in step (colour + note)
    if ("color" in patch || "note" in patch) {
      const cardPatch: Partial<ExcerptElement> = {};
      if (patch.color) cardPatch.color = patch.color;
      if ("note" in patch) cardPatch.note = patch.note;
      const ops: CanvasOp[] = [];
      for (const el of Object.values(doc.elements)) {
        if (el.type === "excerpt" && el.assetId === assetId && el.highlightId === id) {
          ops.push({ type: "patch", id: el.id, patch: cardPatch });
        }
      }
      if (ops.length > 0) get().applyOps(ops, { recordHistory: false });
    }
  },

  excerptArrows: (() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(EXCERPT_ARROWS_KEY) === "1";
    } catch {
      return false;
    }
  })(),

  setExcerptArrows(on) {
    set({ excerptArrows: on });
    try {
      window.localStorage.setItem(EXCERPT_ARROWS_KEY, on ? "1" : "0");
    } catch {
      // ignore
    }
  },

  addHighlightsNote(assetId, _title, markdown) {
    const state = get();
    const doc = state.document;
    if (!doc) return null;
    const width = 380;
    const height = Math.min(720, Math.max(200, 48 + markdown.split("\n").length * 21));
    const book = findPdfCard(doc.elements, doc.zOrder, assetId);
    let x: number;
    let y: number;
    if (book) {
      x = book.x - width - 48;
      y = book.y;
    } else {
      const cam = state.camera;
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
      const vh = typeof window !== "undefined" ? window.innerHeight : 800;
      x = cam.x + vw / (2 * cam.zoom) - width / 2;
      y = cam.y + vh / (2 * cam.zoom) - height / 2;
    }
    const now = new Date().toISOString();
    const note: CanvasElement = {
      id: `note-${crypto.randomUUID().slice(0, 8)}`,
      type: "note",
      x,
      y,
      width,
      height,
      opacity: 1,
      content: markdown,
      backgroundColor: state.style.noteColor,
      textColor: state.theme === "dark" ? "#f5f2e8" : "#292524",
      createdAt: now,
      updatedAt: now,
    };
    state.applyOps({ type: "upsert", element: note });
    set({ selectedIds: [note.id] });
    return note.id;
  },

  addExcerptCard(highlight, sourceTitle, opts = {}) {
    const state = get();
    const doc = state.document;
    if (!doc) return null;
    const size = estimateExcerptSize(highlight.text, Boolean(highlight.imageAssetId));
    let position: { x: number; y: number };
    if (opts.at) {
      position = { x: opts.at.x - size.width / 2, y: opts.at.y - 24 };
    } else {
      const cam = state.camera;
      const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
      const vh = typeof window !== "undefined" ? window.innerHeight : 800;
      const center = { x: cam.x + vw / (2 * cam.zoom), y: cam.y + vh / (2 * cam.zoom) };
      position = computeExcerptPlacement(doc.elements, doc.zOrder, highlight.assetId, size, center);
    }
    const card = buildExcerptElement(highlight, sourceTitle, position, size);
    const ops: CanvasOp[] = [{ type: "upsert", element: card }];
    const book = state.excerptArrows ? findPdfCard(doc.elements, doc.zOrder, highlight.assetId) : undefined;
    if (book) ops.push({ type: "upsert", element: buildSourceArrow(card, book) });
    // Goes through applyOps: one undo step, saved, and auto-joins a frame it lands in
    state.applyOps(ops);
    set({ selectedIds: [card.id] });
    return card.id;
  },

  removePdfHighlight(assetId, id) {
    const doc = get().document;
    const list = doc?.pdfHighlights?.[assetId];
    if (!doc || !list) return;
    const next = list.filter((h) => h.id !== id);
    if (next.length === list.length) return;
    set({ document: { ...doc, pdfHighlights: { ...doc.pdfHighlights, [assetId]: next } } });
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
    let zChanged = false;
    const touchedIds = new Set<string>();

    const ensureElementsCopy = () => {
      if (nextElements === doc.elements) nextElements = { ...doc.elements };
    };
    const ensureZCopy = () => {
      if (nextZOrder === doc.zOrder) nextZOrder = [...doc.zOrder];
      zChanged = true;
    };
    const ensureAssetsCopy = () => {
      if (nextAssets === doc.assets) nextAssets = { ...doc.assets };
    };

    let framesCache: FrameElement[] | null = null;
    for (const op of ops) {
      if (op.type === "upsert") {
        ensureElementsCopy();
        const prevEl = nextElements[op.element.id];
        const exists = prevEl !== undefined;
        let element = op.element;
        // Frame membership: new items created inside a frame join it; re-upserts (e.g. while drawing)
        // keep their existing membership unless the caller sets one (removal always goes through "patch").
        if (element.type !== "frame" && element.frameId === undefined) {
          if (exists) {
            if (prevEl.frameId) element = { ...element, frameId: prevEl.frameId };
          } else {
            framesCache ??= Object.values(nextElements).filter(isFrame);
            if (framesCache.length > 0) {
              const target = findContainingFrame(element, getElementBounds(element), framesCache);
              if (target) element = { ...element, frameId: target };
            }
          }
        } else if (element.type === "frame") {
          framesCache = null;
        }
        nextElements[op.element.id] = element;
        knownIds.add(op.element.id);
        touchedIds.add(op.element.id);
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
        touchedIds.add(op.id);
        mutated = true;
      } else if (op.type === "delete") {
        if (op.ids.length === 0) continue;
        const removeSet = new Set(op.ids);
        let removedAny = false;
        for (const id of removeSet) {
          if (nextElements[id]) {
            ensureElementsCopy();
            delete nextElements[id];
            touchedIds.add(id);
            removedAny = true;
          }
        }
        if (removedAny) {
          ensureZCopy();
          nextZOrder = nextZOrder.filter((id) => !removeSet.has(id));
          nextSelected = nextSelected.filter((id) => !removeSet.has(id));
          mutated = true;
          // Deleting a frame keeps its contents: release members so they don't point at a missing frame
          for (const el of Object.values(nextElements)) {
            if (el.frameId && removeSet.has(el.frameId)) {
              nextElements[el.id] = { ...el, frameId: undefined };
              touchedIds.add(el.id);
            }
          }
        }
      } else if (op.type === "reorder") {
        nextZOrder = [...op.zOrder];
        zChanged = true;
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
    if (recordHistory && (touchedIds.size > 0 || zChanged)) {
      const top = state.past[state.past.length - 1];
      const shouldCoalesce = Boolean(opts.coalesceKey && top?.coalesceKey === opts.coalesceKey);
      if (shouldCoalesce && top) {
        const mergedBefore = { ...top.beforeElements };
        const mergedAfter = { ...top.afterElements };
        for (const id of touchedIds) {
          if (!(id in mergedBefore)) mergedBefore[id] = doc.elements[id];
          mergedAfter[id] = nextElements[id];
        }
        const updatedEntry: HistoryEntry = {
          beforeElements: mergedBefore,
          afterElements: mergedAfter,
          beforeZOrder: top.beforeZOrder ?? (zChanged ? [...doc.zOrder] : undefined),
          afterZOrder: zChanged ? [...nextZOrder] : top.afterZOrder,
          coalesceKey: opts.coalesceKey,
        };
        nextPast = [...state.past.slice(0, -1), updatedEntry];
      } else {
        const beforeElements: Record<string, CanvasElement | undefined> = {};
        const afterElements: Record<string, CanvasElement | undefined> = {};
        for (const id of touchedIds) {
          beforeElements[id] = doc.elements[id];
          afterElements[id] = nextElements[id];
        }
        const entry: HistoryEntry = {
          beforeElements,
          afterElements,
          beforeZOrder: zChanged ? [...doc.zOrder] : undefined,
          afterZOrder: zChanged ? [...nextZOrder] : undefined,
          coalesceKey: opts.coalesceKey,
        };
        nextPast = [...state.past.slice(-(MAX_HISTORY - 1)), entry];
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

  wrapSelectionInFrame(title = "") {
    const state = get();
    const doc = state.document;
    if (!doc) return null;
    // Frames don't nest: wrap the members of any selected frame instead of the frame itself
    const memberIds = new Set<string>();
    for (const id of state.selectedIds) {
      const el = doc.elements[id];
      if (!el) continue;
      if (isFrame(el)) {
        for (const other of Object.values(doc.elements)) {
          if (other.frameId === el.id) memberIds.add(other.id);
        }
      } else {
        memberIds.add(id);
      }
    }
    const members = [...memberIds].map((id) => doc.elements[id]!).filter(Boolean);
    const union = unionBounds(members.map(getElementBounds));
    if (!union) return null;
    const now = new Date().toISOString();
    const pad = FRAME_WRAP_PADDING;
    const frame = {
      id: `frame-${crypto.randomUUID().slice(0, 8)}`,
      type: "frame" as const,
      x: union.x - pad,
      y: union.y - pad,
      width: union.width + pad * 2,
      height: union.height + pad * 2,
      opacity: 1,
      title,
      color: "gray" as const,
      createdAt: now,
      updatedAt: now,
    };
    // Members join the new frame unless they already sit in a smaller frame
    const frames = [...Object.values(doc.elements).filter(isFrame), frame];
    const ops: CanvasOp[] = [{ type: "upsert", element: frame }];
    for (const el of members) {
      const target = findContainingFrame(el, getElementBounds(el), frames);
      if (target !== el.frameId) ops.push({ type: "patch", id: el.id, patch: { frameId: target } });
    }
    state.applyOps(ops);
    set({ selectedIds: [frame.id] });
    return frame.id;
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

  bringForward(ids: string[]) {
    const doc = get().document;
    if (!doc || ids.length === 0) return;
    const target = new Set(ids);
    const next = [...doc.zOrder];
    for (let i = next.length - 2; i >= 0; i -= 1) {
      if (target.has(next[i]!) && !target.has(next[i + 1]!)) {
        const tmp = next[i]!;
        next[i] = next[i + 1]!;
        next[i + 1] = tmp;
      }
    }
    get().applyOps({ type: "reorder", zOrder: next });
  },

  sendBackward(ids: string[]) {
    const doc = get().document;
    if (!doc || ids.length === 0) return;
    const target = new Set(ids);
    const next = [...doc.zOrder];
    for (let i = 1; i < next.length; i += 1) {
      if (target.has(next[i]!) && !target.has(next[i - 1]!)) {
        const tmp = next[i]!;
        next[i] = next[i - 1]!;
        next[i - 1] = tmp;
      }
    }
    get().applyOps({ type: "reorder", zOrder: next });
  },

  undo() {
    const state = get();
    const doc = state.document;
    if (!doc || state.past.length === 0) return;

    const entry = state.past[state.past.length - 1]!;
    const nextElements = applyElementDiff(doc.elements, entry.beforeElements);
    const nextZOrder = entry.beforeZOrder ? [...entry.beforeZOrder] : doc.zOrder;

    set({
      document: {
        ...doc,
        updatedAt: new Date().toISOString(),
        elements: nextElements,
        zOrder: nextZOrder,
      },
      selectedIds: state.selectedIds.filter((id) => Boolean(nextElements[id])),
      editingId: null,
      past: state.past.slice(0, -1),
      future: [entry, ...state.future].slice(0, MAX_HISTORY),
      saveStatus: "saving",
    });
    scheduleSave(get);
  },

  redo() {
    const state = get();
    const doc = state.document;
    if (!doc || state.future.length === 0) return;

    const entry = state.future[0]!;
    const nextElements = applyElementDiff(doc.elements, entry.afterElements);
    const nextZOrder = entry.afterZOrder ? [...entry.afterZOrder] : doc.zOrder;

    set({
      document: {
        ...doc,
        updatedAt: new Date().toISOString(),
        elements: nextElements,
        zOrder: nextZOrder,
      },
      selectedIds: state.selectedIds.filter((id) => Boolean(nextElements[id])),
      editingId: null,
      past: [...state.past, entry].slice(-MAX_HISTORY),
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
    const target = localRev;
    while (savedRev < target) {
      if (!get().document) return true;
      // Cleared asynchronously (after assignment), so a stale promise can never be awaited twice
      inFlight ??= runSave(get, set).finally(() => {
        inFlight = null;
      });
      const ok = await inFlight;
      if (!ok) return false;
    }
    return true;
  },

  async mergeRemoteChanges() {
    const local = get().document;
    if (!local) return;
    let res: Awaited<ReturnType<typeof api.getCanvas>>;
    try {
      res = await api.getCanvas();
    } catch {
      return;
    }
    const doc = get().document;
    if (!doc || res.folderPath.toLowerCase() !== docFolder.toLowerCase()) return;
    const ops: CanvasOp[] = [];
    for (const id of res.document.zOrder) {
      const el = res.document.elements[id];
      if (el && !doc.elements[id] && !knownIds.has(id)) ops.push({ type: "upsert", element: el });
    }
    if (ops.length > 0) get().applyOps(ops, { recordHistory: false });
  },
}));
