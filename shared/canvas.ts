/**
 * Single source of truth for Dock's canvas schema and API DTOs.
 * Zero runtime dependencies — imported safely by server, frontend, and tests.
 */

export interface CanvasDocument {
  schemaVersion: 1;
  title: string;
  updatedAt: string; // ISO-8601
  camera: CameraState;
  preferences: CanvasPreferences;
  elements: Record<string, CanvasElement>;
  zOrder: string[]; // back-to-front element IDs
  assets: Record<string, AssetMeta>;
  pdfReadingState: Record<string, PdfReadingState>; // keyed by assetId
  /** Highlights made in the PDF reader, keyed by assetId. Optional for older canvases. */
  pdfHighlights?: Record<string, PdfHighlight[]>;
}

export interface CameraState {
  x: number;
  y: number;
  zoom: number; // clamped, e.g. 0.1 to 5.0
}

export interface CanvasPreferences {
  sketchyMode: boolean; // Excalidraw-style rough strokes vs clean geometry
  showGrid: boolean;
  showMinimap: boolean;
}

export type ElementType =
  | "shape"
  | "connector"
  | "stroke"
  | "text"
  | "note"
  | "link"
  | "image"
  | "pdf"
  | "file"
  | "frame"
  | "excerpt";

export interface BaseElement {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number; // reserved; default 0
  opacity: number; // 0..1
  /** Id of the frame this element belongs to (moves with it, hidden when it is collapsed). */
  frameId?: string;
  createdAt: string;
  updatedAt: string;
}

export type ShapeKind = "rectangle" | "ellipse" | "diamond";

export interface ShapeElement extends BaseElement {
  type: "shape";
  shapeKind: ShapeKind;
  strokeColor: string;
  fillColor: string; // "transparent" or hex
  strokeWidth: number;
  sketchy: boolean;
  seed: number; // deterministic roughjs seed
  label?: string;
}

export type ConnectorKind = "line" | "arrow";
export type AnchorSide = "top" | "right" | "bottom" | "left";

export interface ConnectorBinding {
  elementId: string;
  side: AnchorSide;
}

export interface ConnectorElement extends BaseElement {
  type: "connector";
  connectorKind: ConnectorKind;
  points: Array<[number, number]>; // [start, end] relative to (x, y)
  curveOffset?: number; // perpendicular bend offset in world px (0/undefined = straight)
  startBinding?: ConnectorBinding;
  endBinding?: ConnectorBinding;
  strokeColor: string;
  strokeWidth: number;
  sketchy: boolean;
  seed: number;
}

export interface StrokeElement extends BaseElement {
  type: "stroke";
  points: Array<[number, number, number?]>; // [dx, dy, pressure?] relative to (x, y)
  strokeColor: string;
  strokeWidth: number;
}

export interface TextElement extends BaseElement {
  type: "text";
  text: string;
  fontSize: number;
  color: string;
  align: "left" | "center" | "right";
  fontFamily: "sans" | "serif" | "hand" | "mono";
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Set when the user dragged a side handle: lines wrap at `width`. Otherwise the box fits the text. */
  fixedWidth?: boolean;
}

export interface NoteElement extends BaseElement {
  type: "note";
  content: string; // Markdown text
  backgroundColor: string;
  textColor: string;
}

export type LinkPlatform = "youtube" | "reddit" | "x" | "github" | "generic";

export interface LinkPlatformMeta {
  videoId?: string;
  subreddit?: string;
  handle?: string;
  postId?: string;
  owner?: string;
  repo?: string;
  kind?: "repo" | "issue" | "pr" | "profile" | "page";
  number?: string;
}

export interface LinkElement extends BaseElement {
  type: "link";
  url: string;
  platform: LinkPlatform;
  title?: string;
  subtitle?: string; // channel name, r/subreddit, @handle, or domain
  description?: string;
  thumbnailAssetId?: string; // cached image in assets/
  faviconAssetId?: string;
  metaStatus: "pending" | "ready" | "fallback";
  platformMeta?: LinkPlatformMeta;
}

export interface ImageElement extends BaseElement {
  type: "image";
  assetId: string;
  naturalWidth: number;
  naturalHeight: number;
  caption?: string;
}

export interface PdfElement extends BaseElement {
  type: "pdf";
  assetId: string;
  fileName: string;
  title?: string;
  pageCount: number;
}

export type FrameColor = "gray" | "blue" | "green" | "yellow" | "red" | "purple";

/** Titled section that groups part of the canvas. Members reference it via `frameId`. */
export interface FrameElement extends BaseElement {
  type: "frame";
  title: string;
  color: FrameColor;
  /** Collapsed frames render as a compact title bar and hide their members. */
  collapsed?: boolean;
}

/** Quote card created from a PDF highlight; links back to the passage in the reader. */
export interface ExcerptElement extends BaseElement {
  type: "excerpt";
  assetId: string;
  /** Source highlight (may no longer exist if it was deleted in the reader). */
  highlightId?: string;
  page: number;
  text: string;
  color: HighlightColor;
  sourceTitle: string;
  note?: string;
  /** Area snips show an image instead of text. */
  imageAssetId?: string;
}

export interface FileElement extends BaseElement {
  type: "file";
  assetId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export type CanvasElement =
  | ShapeElement
  | ConnectorElement
  | StrokeElement
  | TextElement
  | NoteElement
  | LinkElement
  | ImageElement
  | PdfElement
  | FileElement
  | FrameElement
  | ExcerptElement;

export interface AssetMeta {
  id: string;
  fileName: string; // stored filename under assets/
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  pageCount?: number;
  createdAt: string;
}

export interface PdfReadingState {
  lastPage: number;
  viewMode: "single" | "spread";
  coverPageOffset: boolean;
  theme: "light" | "sepia" | "dark";
  zoom: number | "fit-width" | "fit-page";
  sidebarOpen: boolean;
}

export type HighlightColor = "yellow" | "green" | "blue" | "pink" | "purple";

/** One highlighted box, as fractions (0..1) of the page size, top-left origin. Zoom/theme independent. */
export interface PdfHighlightRect {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfHighlight {
  id: string;
  assetId: string;
  /** First page the highlight appears on (used for sorting and jumping). */
  page: number;
  rects: PdfHighlightRect[];
  /** Cleaned excerpt text (empty for area snips). */
  text: string;
  color: HighlightColor;
  note?: string;
  /** "area" = rectangular snip of a figure/scanned page (stored as an image asset). */
  kind?: "text" | "area";
  imageAssetId?: string;
  createdAt: string;
  updatedAt: string;
}

/* ---------------- API DTOs ---------------- */

export interface HealthResponse {
  ok: true;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}

export interface CanvasResponse {
  folderPath: string;
  label: string;
  document: CanvasDocument;
}

export interface SaveCanvasResponse {
  ok: true;
  label: string;
  updatedAt: string;
}

export interface RecentFolderEntry {
  path: string;
  label: string;
  lastOpenedAt: string;
}

export interface RecentFoldersResponse {
  activeFolderPath: string;
  recentFolders: RecentFolderEntry[];
}

export interface OpenFolderRequest {
  path: string;
}

export interface LinkPreviewRequest {
  url: string;
}

export interface LinkPreviewResponse {
  url: string;
  platform: LinkPlatform;
  title?: string;
  subtitle?: string;
  description?: string;
  thumbnailAssetId?: string;
  faviconAssetId?: string;
  metaStatus: "ready" | "fallback";
  platformMeta?: LinkPlatformMeta;
}

export interface QuickNoteDraft {
  title: string;
  content: string;
  updatedAt: string;
}

export interface CommitQuickNoteResponse {
  ok: true;
  elementId: string;
  updatedAt: string;
}

/* ---------------- Defaults ---------------- */

export const DEFAULT_PDF_READING_STATE: PdfReadingState = {
  lastPage: 1,
  viewMode: "spread",
  coverPageOffset: true,
  theme: "light",
  zoom: "fit-page",
  sidebarOpen: false,
};

export function createEmptyCanvas(title = "Untitled Canvas"): CanvasDocument {
  return {
    schemaVersion: 1,
    title,
    updatedAt: new Date().toISOString(),
    camera: { x: 0, y: 0, zoom: 1 },
    preferences: {
      sketchyMode: false,
      showGrid: true,
      showMinimap: true,
    },
    elements: {},
    zOrder: [],
    assets: {},
    pdfReadingState: {},
    pdfHighlights: {},
  };
}
