import { getStroke } from "perfect-freehand";
import rough from "roughjs";
import type { RoughCanvas } from "roughjs/bin/canvas";
import type {
  AnchorSide,
  CameraState,
  CanvasDocument,
  CanvasElement,
  ConnectorBinding,
  ConnectorElement,
  FrameElement,
  NoteElement,
  ShapeElement,
  StrokeElement,
  TextElement,
} from "../../shared/canvas";
import {
  computeCurveOffsetFromPoint,
  findNearestAnchor,
  getAnchorPoints,
  ANCHOR_OFFSET_PX,
  getConnectorGeometry,
  getElementBounds,
  getResizeHandles,
  handleCursor,
  hitTestAnchorPoint,
  hitTestConnectorHandle,
  hitTestElement,
  hitTestHandle,
  isConnectableElement,
  normalizeRect,
  rectsIntersect,
  resizeRect,
  screenToWorld,
  syncBoundConnectors,
  unionBounds,
  worldToScreen,
  zoomAroundPoint,
  type ConnectorHandleId,
  type HandleId,
  type Point,
  type Rect,
} from "../lib/geometry";
import { useCanvasStore, type ThemeMode, type ToolId } from "../store/canvasStore";
import {
  FRAME_COLLAPSED_HEIGHT,
  FRAME_COLORS,
  FRAME_DEFAULT_HEIGHT,
  FRAME_DEFAULT_WIDTH,
  FRAME_TITLE_FONT_PX,
  computeHiddenIds,
  computeMembershipPatches,
  frameTitleText,
  getFrameTitleRect,
  isFrame,
} from "./frames";
import { ImageCache } from "./imageCache";
import { RoughDrawableCache } from "./roughCache";
import { SpatialIndex } from "./spatialIndex";
import { cloneElements } from "./clipboard";
import { TEXT_PAD, clampFontSize, fitTextBox, layoutForRender, textFont } from "./textLayout";

/** Text height always follows its content, so text boxes have no top/bottom handles. */
const TEXT_EXCLUDED_HANDLES: readonly HandleId[] = ["n", "s"];
/**
 * Resize a text box the way the user expects:
 * - a corner scales the text (font size follows the drag) and keeps the opposite corner pinned;
 * - a side handle sets the wrap width, and the height follows the wrapped content.
 */
function resizeTextElement(start: TextElement, startRect: Rect, handle: HandleId, next: Rect): Partial<TextElement> {
  const right = startRect.x + startRect.width;
  const bottom = startRect.y + startRect.height;
  if (handle === "e" || handle === "w") {
    const minWidth = Math.ceil(start.fontSize * 1.2 + TEXT_PAD * 2);
    const width = Math.max(minWidth, Math.round(next.width));
    const box = fitTextBox({ ...start, width, fixedWidth: true });
    return {
      x: handle === "w" ? right - box.width : startRect.x,
      y: startRect.y,
      width: box.width,
      height: box.height,
      fixedWidth: true,
    };
  }
  const ratio = startRect.width > 0 ? next.width / startRect.width : 1;
  const fontSize = clampFontSize(start.fontSize * ratio);
  const applied = fontSize / start.fontSize;
  const scaled = { ...start, fontSize, width: Math.round(start.width * applied) };
  const box = fitTextBox(scaled);
  return {
    x: handle.includes("w") ? right - box.width : startRect.x,
    y: handle.includes("n") ? bottom - box.height : startRect.y,
    width: box.width,
    height: box.height,
    fontSize,
  };
}

function excludedHandles(el: CanvasElement | undefined): readonly HandleId[] | undefined {
  return el?.type === "text" ? TEXT_EXCLUDED_HANDLES : undefined;
}

export interface CanvasSnapshot {
  document: CanvasDocument;
  camera: CameraState;
  selectedIds: string[];
  theme: ThemeMode;
  activeTool: ToolId;
  editingId: string | null;
}

type InteractionState =
  | { mode: "idle" }
  | { mode: "pan"; startScreen: Point; startCamera: CameraState }
  | { mode: "marquee"; startWorld: Point; currentWorld: Point; additive: boolean; baseSelection: string[] }
  | {
      mode: "move";
      startWorld: Point;
      initialRects: Map<string, { x: number; y: number }>;
      coalesceKey: string;
      moved?: boolean;
    }
  | { mode: "draw-frame"; id: string; startWorld: Point; created: boolean }
  | {
      mode: "resize";
      id: string;
      handle: HandleId;
      startWorld: Point;
      startRect: Rect;
      lockAspect: boolean;
      /** Text being resized, as it was when the drag started. */
      startText?: TextElement;
      coalesceKey: string;
    }
  | {
      mode: "draw-shape";
      id: string;
      kind: "rectangle" | "ellipse" | "diamond";
      startWorld: Point;
      created: boolean;
    }
  | {
      mode: "draw-connector";
      id: string;
      kind: "line" | "arrow";
      startWorld: Point;
      startBinding?: ConnectorBinding;
      snapTarget: { elementId: string; side: AnchorSide; x: number; y: number } | null;
      created: boolean;
    }
  | {
      mode: "drag-connector-handle";
      id: string;
      handle: ConnectorHandleId;
      snapTarget: { elementId: string; side: AnchorSide; x: number; y: number } | null;
      coalesceKey: string;
    }
  | {
      mode: "draw-stroke";
      id: string;
      origin: Point;
      points: Array<[number, number, number?]>;
    }
  | {
      mode: "erase";
      pendingIds: Set<string>;
      trail: Point[];
    };

const OVERSCAN_PX = 240;
const FRAME_TITLE_FONT = `600 ${FRAME_TITLE_FONT_PX}px Inter, "Segoe UI", system-ui, sans-serif`;

function randomSeed(): number {
  return Math.floor(Math.random() * 2147483647) + 1;
}

function buildFreehandPath2D(el: StrokeElement): Path2D {
  const path = new Path2D();
  if (el.points.length === 0) return path;
  const pts: Array<[number, number, number]> = el.points.map(([x, y, p]) => [x, y, p ?? 0.5]);
  const outline = getStroke(pts, {
    size: Math.max(2, el.strokeWidth * 2.2),
    thinning: 0.45,
    smoothing: 0.5,
    streamline: 0.5,
  });
  if (outline.length === 0) return path;
  const first = outline[0]!;
  path.moveTo(first[0]!, first[1]!);
  for (let i = 1; i < outline.length; i += 1) {
    const curr = outline[i]!;
    const next = outline[(i + 1) % outline.length]!;
    path.quadraticCurveTo(curr[0]!, curr[1]!, (curr[0]! + next[0]!) / 2, (curr[1]! + next[1]!) / 2);
  }
  path.closePath();
  return path;
}

function drawArrowhead(
  ctx: CanvasRenderingContext2D,
  from: Point,
  to: Point,
  strokeWidth: number
): void {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const headLen = Math.max(10, strokeWidth * 4.5);
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - headLen * Math.cos(angle - Math.PI / 6), to.y - headLen * Math.sin(angle - Math.PI / 6));
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - headLen * Math.cos(angle + Math.PI / 6), to.y - headLen * Math.sin(angle + Math.PI / 6));
  ctx.stroke();
}

function isDomCardElement(el: CanvasElement): boolean {
  return (
    el.type === "note" || el.type === "file" || el.type === "link" || el.type === "pdf" || el.type === "excerpt"
  );
}

export class CanvasEngine {
  private canvas: HTMLCanvasElement | null = null;
  private hudCanvas: HTMLCanvasElement | null = null;
  private wheelTarget: HTMLElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private hudCtx: CanvasRenderingContext2D | null = null;
  private roughCanvas: RoughCanvas | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private rafId: number | null = null;
  private readonly activePointers = new Map<number, Point>();
  private pinchPrevDist: number | null = null;

  private readonly spatialIndex = new SpatialIndex();
  private readonly roughCache = new RoughDrawableCache();
  private readonly strokePathCache = new Map<string, { key: string; path: Path2D }>();
  private zOrderRef: string[] | null = null;
  private readonly zIndexMap = new Map<string, number>();
  private gridPatternCache: { key: string; pattern: CanvasPattern | null } | null = null;
  readonly imageCache = new ImageCache();
  private hoveredId: string | null = null;
  private onHoverChange: ((id: string | null) => void) | null = null;
  private snapshot: CanvasSnapshot | null = null;
  private visibleIds: string[] = [];
  private interaction: InteractionState = { mode: "idle" };
  private spaceHeld = false;
  private highlightId: string | null = null;
  private highlightUntil = 0;
  /** Frame ids in z-order (back to front). */
  private frameIds: string[] = [];
  /** Members of collapsed frames (and connectors attached to them): not drawn, not hit-testable. */
  private hiddenIds = new Set<string>();
  private readonly frameMemberCounts = new Map<string, number>();
  private readonly titleWidthCache = new Map<string, number>();

  private onVisibleChange: ((ids: string[]) => void) | null = null;

  // Extension hooks populated by later slices (T-08, T-09)
  renderElementHook:
    | ((ctx: CanvasRenderingContext2D, el: CanvasElement, theme: ThemeMode, zoom: number) => boolean)
    | null = null;
  onActivateElement: ((el: CanvasElement) => void) | null = null;

  mount(
    canvasEl: HTMLCanvasElement,
    onVisibleChange?: (ids: string[]) => void,
    hudCanvasEl?: HTMLCanvasElement
  ): void {
    this.canvas = canvasEl;
    this.hudCanvas = hudCanvasEl ?? null;
    this.ctx = canvasEl.getContext("2d");
    this.hudCtx = hudCanvasEl ? hudCanvasEl.getContext("2d") : null;
    this.roughCanvas = rough.canvas(canvasEl);
    this.onVisibleChange = onVisibleChange ?? null;
    this.imageCache.setOnLoad(() => this.scheduleRender());

    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    if (canvasEl.parentElement) {
      this.resizeObserver.observe(canvasEl.parentElement);
    }

    this.wheelTarget = canvasEl.parentElement ?? canvasEl;
    canvasEl.addEventListener("pointerdown", this.handlePointerDown);
    canvasEl.addEventListener("dblclick", this.handleDoubleClick);
    window.addEventListener("pointermove", this.handlePointerMove);
    window.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("pointercancel", this.handlePointerCancel);
    window.addEventListener("wheel", this.handleWindowWheelCapture, {
      passive: false,
      capture: true,
    });
    this.wheelTarget.addEventListener("wheel", this.handleWheel, { passive: false });
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("keyup", this.handleKeyUp);

    this.scheduleRender();
  }

  destroy(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    if (this.wheelTarget) {
      this.wheelTarget.removeEventListener("wheel", this.handleWheel);
      this.wheelTarget = null;
    }
    window.removeEventListener("wheel", this.handleWindowWheelCapture, true);
    if (this.canvas) {
      this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
      this.canvas.removeEventListener("dblclick", this.handleDoubleClick);
    }
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("pointercancel", this.handlePointerCancel);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    this.activePointers.clear();
    this.pinchPrevDist = null;
    this.canvas = null;
    this.hudCanvas = null;
    this.ctx = null;
    this.hudCtx = null;
    this.roughCanvas = null;
  }

  setHoverListener(cb: ((id: string | null) => void) | null): void {
    this.onHoverChange = cb;
  }

  clearCaches(): void {
    this.roughCache.clear();
    this.strokePathCache.clear();
    this.imageCache.clear();
    this.gridPatternCache = null;
    this.zOrderRef = null;
    this.zIndexMap.clear();
    this.hoveredId = null;
    this.onHoverChange?.(null);
  }

  sync(snapshot: CanvasSnapshot): void {
    const prevElements = this.snapshot?.document.elements;
    const prevZ = this.snapshot?.document.zOrder;
    this.snapshot = snapshot;
    const elementsChanged = prevElements !== snapshot.document.elements;
    if (elementsChanged) {
      this.spatialIndex.sync(snapshot.document.elements);
    }
    const zChanged = prevZ !== snapshot.document.zOrder || this.zOrderRef !== snapshot.document.zOrder;
    if (zChanged) {
      this.zOrderRef = snapshot.document.zOrder;
      this.zIndexMap.clear();
      for (let i = 0; i < snapshot.document.zOrder.length; i += 1) {
        this.zIndexMap.set(snapshot.document.zOrder[i]!, i);
      }
    }
    if (elementsChanged || zChanged) this.syncFrames(snapshot.document);
    this.updateVisibleIds();
    this.scheduleRender();
  }

  getVisibleIds(): string[] {
    return this.visibleIds;
  }

  private syncFrames(doc: CanvasDocument): void {
    this.frameIds = doc.zOrder.filter((id) => doc.elements[id]?.type === "frame");
    this.hiddenIds = this.frameIds.length > 0 ? computeHiddenIds(doc.elements) : new Set();
    // Items hidden by collapsing a frame shouldn't stay selected (they could be deleted unseen)
    const selectedIds = this.snapshot?.selectedIds ?? [];
    if (this.hiddenIds.size > 0 && selectedIds.some((id) => this.hiddenIds.has(id))) {
      const visible = selectedIds.filter((id) => !this.hiddenIds.has(id));
      queueMicrotask(() => useCanvasStore.getState().select(visible));
    }
    this.frameMemberCounts.clear();
    if (this.frameIds.length > 0) {
      for (const el of Object.values(doc.elements)) {
        if (el.frameId) this.frameMemberCounts.set(el.frameId, (this.frameMemberCounts.get(el.frameId) ?? 0) + 1);
      }
    }
  }

  /** Number of elements that belong to a frame. */
  getFrameMemberCount(frameId: string): number {
    return this.frameMemberCounts.get(frameId) ?? 0;
  }

  /** Zoom the camera to fit a frame (and briefly highlight it). */
  zoomToFrame(id: string): void {
    this.focusElement(id);
  }

  /** Zoom the camera to fit the current selection. */
  zoomToSelection(): void {
    const snap = this.snapshot;
    if (!snap || snap.selectedIds.length === 0) return;
    if (snap.selectedIds.length === 1) {
      this.focusElement(snap.selectedIds[0]!);
      return;
    }
    const rects: Rect[] = [];
    for (const id of snap.selectedIds) {
      const el = snap.document.elements[id];
      if (el) rects.push(getElementBounds(el));
    }
    const union = unionBounds(rects);
    if (!union) return;
    const pad = 80;
    const zoom = Math.min(
      1.5,
      Math.max(
        0.1,
        Math.min(this.width / Math.max(1, union.width + pad * 2), this.height / Math.max(1, union.height + pad * 2))
      )
    );
    useCanvasStore.getState().setCamera({
      x: union.x + union.width / 2 - this.width / (2 * zoom),
      y: union.y + union.height / 2 - this.height / (2 * zoom),
      zoom,
    });
  }

  private measureFrameTitle(text: string): number {
    const cached = this.titleWidthCache.get(text);
    if (cached !== undefined) return cached;
    const ctx = this.hudCtx ?? this.ctx;
    let width = text.length * 7;
    if (ctx) {
      ctx.save();
      ctx.font = FRAME_TITLE_FONT;
      width = ctx.measureText(text).width;
      ctx.restore();
    }
    if (this.titleWidthCache.size > 500) this.titleWidthCache.clear();
    this.titleWidthCache.set(text, width);
    return width;
  }

  private frameTitleRect(frame: FrameElement, zoom: number): Rect {
    // +12px leaves room for the colour dot in front of the title
    return getFrameTitleRect(frame, zoom, this.measureFrameTitle(frameTitleText(frame)) + 12);
  }

  worldToScreen(pt: Point): Point {
    const cam = this.snapshot?.camera ?? { x: 0, y: 0, zoom: 1 };
    return worldToScreen(pt, cam);
  }

  screenToWorld(pt: Point): Point {
    const cam = this.snapshot?.camera ?? { x: 0, y: 0, zoom: 1 };
    return screenToWorld(pt, cam);
  }

  getViewportCenterWorld(): Point {
    return this.screenToWorld({ x: this.width / 2, y: this.height / 2 });
  }

  focusElement(id: string): void {
    const doc = this.snapshot?.document;
    const el = doc?.elements[id];
    if (!el || !doc) return;
    const b = getElementBounds(el);
    const pad = 120;
    const zoomX = this.width / Math.max(1, b.width + pad * 2);
    const zoomY = this.height / Math.max(1, b.height + pad * 2);
    const zoom = Math.min(1.25, Math.max(0.2, Math.min(zoomX, zoomY)));
    const cam: CameraState = {
      x: b.x + b.width / 2 - this.width / (2 * zoom),
      y: b.y + b.height / 2 - this.height / (2 * zoom),
      zoom,
    };
    useCanvasStore.getState().setCamera(cam);
    useCanvasStore.getState().select([id]);
    this.setHighlight(id);
  }

  setHighlight(id: string, durationMs = 1300): void {
    this.highlightId = id;
    this.highlightUntil = performance.now() + durationMs;
    this.scheduleRender();
  }

  fitToContent(): void {
    const doc = this.snapshot?.document;
    if (!doc) return;
    const els = Object.values(doc.elements);
    if (els.length === 0) {
      this.resetZoom();
      return;
    }
    const union = unionBounds(els.map(getElementBounds));
    if (!union) return;
    const pad = 80;
    const zx = this.width / Math.max(1, union.width + pad * 2);
    const zy = this.height / Math.max(1, union.height + pad * 2);
    const zoom = Math.min(1.5, Math.max(0.1, Math.min(zx, zy)));
    useCanvasStore.getState().setCamera({
      x: union.x + union.width / 2 - this.width / (2 * zoom),
      y: union.y + union.height / 2 - this.height / (2 * zoom),
      zoom,
    });
  }

  resetZoom(): void {
    const doc = this.snapshot?.document;
    if (!doc) return;
    const center = this.getViewportCenterWorld();
    useCanvasStore.getState().setCamera({
      x: center.x - this.width / 2,
      y: center.y - this.height / 2,
      zoom: 1,
    });
  }

  zoomBy(factor: number): void {
    const snap = this.snapshot;
    if (!snap) return;
    const screenCenter = { x: this.width / 2, y: this.height / 2 };
    useCanvasStore
      .getState()
      .setCamera(zoomAroundPoint(snap.camera, screenCenter, snap.camera.zoom * factor));
  }

  requestRender(): void {
    this.scheduleRender();
  }

  private resize(): void {
    if (!this.canvas || !this.canvas.parentElement) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = Math.floor(this.width * this.dpr);
    const ph = Math.floor(this.height * this.dpr);
    this.canvas.width = pw;
    this.canvas.height = ph;
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    if (this.hudCanvas) {
      this.hudCanvas.width = pw;
      this.hudCanvas.height = ph;
      this.hudCanvas.style.width = `${this.width}px`;
      this.hudCanvas.style.height = `${this.height}px`;
    }
    this.updateVisibleIds();
    this.scheduleRender();
  }

  /** The part of the board on screen in world coordinates, widened by `overscanPx` screen pixels. */
  getViewportWorldRect(overscanPx = OVERSCAN_PX): Rect {
    const cam = this.snapshot?.camera ?? { x: 0, y: 0, zoom: 1 };
    const pad = overscanPx / cam.zoom;
    return {
      x: cam.x - pad,
      y: cam.y - pad,
      width: this.width / cam.zoom + pad * 2,
      height: this.height / cam.zoom + pad * 2,
    };
  }

  private updateVisibleIds(): void {
    if (!this.snapshot) return;
    const vp = this.getViewportWorldRect();
    // O(log n + k) query + O(k log k) sort over visible hits only (never scans full zOrder)
    let hits = this.spatialIndex.queryRect(vp);
    if (this.hiddenIds.size > 0) hits = hits.filter((id) => !this.hiddenIds.has(id));
    hits.sort((a, b) => (this.zIndexMap.get(a) ?? 0) - (this.zIndexMap.get(b) ?? 0));
    if (
      hits.length !== this.visibleIds.length ||
      hits.some((id, idx) => id !== this.visibleIds[idx])
    ) {
      this.visibleIds = hits;
      this.onVisibleChange?.(hits);
    }
  }

  private scheduleRender(): void {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.render();
    });
  }

  private render(): void {
    const ctx = this.ctx;
    const snap = this.snapshot;
    if (!ctx || !snap) return;

    const { document: doc, camera: cam, theme, selectedIds, editingId } = snap;
    const erasingSet = this.interaction.mode === "erase" ? this.interaction.pendingIds : null;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    ctx.fillStyle = theme === "dark" ? "#141518" : "#f7f8fa";
    ctx.fillRect(0, 0, this.width, this.height);

    if (doc.preferences.showGrid) {
      this.drawDotGrid(ctx, cam, theme);
    }

    ctx.save();
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    // Frames always sit behind every other element, whatever their z-order
    if (this.frameIds.length > 0) {
      for (const id of this.visibleIds) {
        const el = doc.elements[id];
        if (el?.type === "frame") this.drawFrameBody(ctx, el, theme, cam.zoom);
      }
    }

    for (const id of this.visibleIds) {
      const el = doc.elements[id];
      if (!el || el.type === "frame") continue;

      const isErasing = erasingSet?.has(id) ?? false;
      ctx.save();
      if (isErasing) ctx.globalAlpha = el.opacity * 0.25;
      else ctx.globalAlpha = el.opacity;

      if (this.renderElementHook && this.renderElementHook(ctx, el, theme, cam.zoom)) {
        ctx.restore();
        continue;
      }

      if (el.type === "shape") {
        this.drawShape(ctx, el);
      } else if (el.type === "connector") {
        this.drawConnector(ctx, el);
      } else if (el.type === "stroke") {
        this.drawStroke(ctx, el);
      } else if (el.type === "text") {
        if (el.id !== editingId) this.drawText(ctx, el);
      } else if (el.type === "image") {
        this.drawImage(ctx, el, theme, cam.zoom);
      } else if (isDomCardElement(el)) {
        // Rendered cleanly by virtualized DOM overlays
      } else {
        this.drawFallbackElement(ctx, el, theme);
      }
      ctx.restore();
    }

    // Active live freehand stroke preview
    if (this.interaction.mode === "draw-stroke") {
      const style = useCanvasStore.getState().style;
      const previewStroke: StrokeElement = {
        id: this.interaction.id,
        type: "stroke",
        x: this.interaction.origin.x,
        y: this.interaction.origin.y,
        width: 1,
        height: 1,
        opacity: style.opacity,
        points: this.interaction.points,
        strokeColor: style.strokeColor,
        strokeWidth: style.strokeWidth,
        createdAt: "",
        updatedAt: "",
      };
      ctx.save();
      ctx.globalAlpha = style.opacity;
      this.drawStroke(ctx, previewStroke, false);
      ctx.restore();
    }

    ctx.restore();

    // Render HUD (selection boxes, handles, anchors, eraser trail, marquee) on top HUD canvas
    const hud = this.hudCtx ?? ctx;
    if (this.hudCtx && this.hudCanvas) {
      this.hudCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.hudCtx.clearRect(0, 0, this.hudCanvas.width, this.hudCanvas.height);
    }
    hud.save();
    hud.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    hud.scale(cam.zoom, cam.zoom);
    hud.translate(-cam.x, -cam.y);

    // Eraser trail
    if (this.interaction.mode === "erase" && this.interaction.trail.length > 1) {
      hud.save();
      hud.strokeStyle = theme === "dark" ? "rgba(255,255,255,0.45)" : "rgba(15,23,42,0.3)";
      hud.lineWidth = 6 / cam.zoom;
      hud.lineCap = "round";
      hud.lineJoin = "round";
      hud.beginPath();
      const first = this.interaction.trail[0]!;
      hud.moveTo(first.x, first.y);
      for (let i = 1; i < this.interaction.trail.length; i += 1) {
        const p = this.interaction.trail[i]!;
        hud.lineTo(p.x, p.y);
      }
      hud.stroke();
      hud.restore();
    }

    // Selection outlines & resize handles
    const selectedBounds: Rect[] = [];
    for (const id of selectedIds) {
      const el = doc.elements[id];
      if (!el || id === editingId) continue;
      selectedBounds.push(getElementBounds(el));
    }

    if (selectedBounds.length === 1) {
      const onlyEl = doc.elements[selectedIds[0]!];
      if (onlyEl?.type === "connector") {
        this.drawConnectorHandles(hud, onlyEl, cam.zoom);
      } else {
        this.drawSelectionBox(
          hud,
          selectedBounds[0]!,
          cam.zoom,
          onlyEl?.type !== "stroke" && !(onlyEl?.type === "frame" && onlyEl.collapsed),
          excludedHandles(onlyEl)
        );
        if (onlyEl && isConnectableElement(onlyEl)) {
          this.drawConnectionAnchors(hud, onlyEl, cam.zoom, null);
        }
      }
    } else if (selectedBounds.length > 1) {
      for (const r of selectedBounds) {
        hud.save();
        hud.strokeStyle = theme === "dark" ? "rgba(96,165,250,0.65)" : "rgba(37,99,235,0.55)";
        hud.lineWidth = 1.2 / cam.zoom;
        hud.strokeRect(r.x, r.y, r.width, r.height);
        hud.restore();
      }
      const union = unionBounds(selectedBounds);
      if (union) this.drawSelectionBox(hud, union, cam.zoom, false);
    }

    // Brief focus highlight pulse (Ctrl+K)
    if (this.highlightId) {
      const remaining = this.highlightUntil - performance.now();
      const target = doc.elements[this.highlightId];
      if (remaining > 0 && target) {
        const b = getElementBounds(target);
        const alpha = Math.min(1, remaining / 400);
        const pad = 10 / cam.zoom;
        hud.save();
        hud.strokeStyle = `rgba(37, 99, 235, ${alpha * 0.9})`;
        hud.lineWidth = 3 / cam.zoom;
        hud.beginPath();
        hud.roundRect(b.x - pad, b.y - pad, b.width + pad * 2, b.height + pad * 2, 12 / cam.zoom);
        hud.stroke();
        hud.restore();
        this.scheduleRender();
      } else {
        this.highlightId = null;
      }
    }

    // Highlight snap anchor targets while drawing/reconnecting a connector
    if (
      (this.interaction.mode === "draw-connector" || this.interaction.mode === "drag-connector-handle") &&
      this.interaction.snapTarget
    ) {
      const targetEl = doc.elements[this.interaction.snapTarget.elementId];
      if (targetEl) {
        this.drawConnectionAnchors(hud, targetEl, cam.zoom, this.interaction.snapTarget.side);
      }
    }

    if (this.interaction.mode === "marquee") {
      const mr = normalizeRect(this.interaction.startWorld, this.interaction.currentWorld);
      hud.save();
      hud.fillStyle = "rgba(37, 99, 235, 0.1)";
      hud.strokeStyle = "#2563eb";
      hud.lineWidth = 1.2 / cam.zoom;
      hud.fillRect(mr.x, mr.y, mr.width, mr.height);
      hud.strokeRect(mr.x, mr.y, mr.width, mr.height);
      hud.restore();
    }

    hud.restore();

    if (this.frameIds.length > 0) this.drawFrameTitles(hud, doc, cam, theme, selectedIds, editingId);
  }

  private drawFrameBody(
    ctx: CanvasRenderingContext2D,
    el: FrameElement,
    theme: ThemeMode,
    zoom: number
  ): void {
    const swatch = FRAME_COLORS[el.color] ?? FRAME_COLORS.gray;
    const h = el.collapsed ? FRAME_COLLAPSED_HEIGHT : el.height;
    const radius = Math.max(0, Math.min(12, el.width / 8, h / 4));
    ctx.save();
    ctx.globalAlpha = el.opacity;
    ctx.beginPath();
    ctx.roundRect(el.x, el.y, el.width, h, radius);
    ctx.fillStyle = theme === "dark" ? swatch.fillDark : swatch.fillLight;
    ctx.fill();
    ctx.strokeStyle = swatch.accent;
    ctx.globalAlpha = el.opacity * (el.collapsed ? 0.75 : 0.45);
    ctx.lineWidth = Math.max(1 / zoom, 1.25 / zoom);
    if (el.collapsed) ctx.setLineDash([6 / zoom, 4 / zoom]);
    ctx.stroke();
    ctx.restore();
  }

  /** Title chips at a constant on-screen size (readable at any zoom), drawn above cards. */
  private drawFrameTitles(
    hud: CanvasRenderingContext2D,
    doc: CanvasDocument,
    cam: CameraState,
    theme: ThemeMode,
    selectedIds: string[],
    editingId: string | null
  ): void {
    const selected = new Set(selectedIds);
    hud.save();
    hud.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    hud.font = FRAME_TITLE_FONT;
    hud.textBaseline = "middle";
    for (const id of this.frameIds) {
      const el = doc.elements[id];
      if (!el || el.type !== "frame") continue;
      // Skip titles for frames too small on screen to read
      if (el.width * cam.zoom < 36) continue;
      const swatch = FRAME_COLORS[el.color] ?? FRAME_COLORS.gray;

      // Collapsed: summarize hidden content inside the bar
      if (el.collapsed) {
        const barH = FRAME_COLLAPSED_HEIGHT * cam.zoom;
        const bx = (el.x - cam.x) * cam.zoom;
        const by = (el.y - cam.y) * cam.zoom;
        if (barH >= 18 && bx < this.width && by < this.height && bx + el.width * cam.zoom > 0 && by + barH > 0) {
          const count = this.frameMemberCounts.get(id) ?? 0;
          hud.save();
          hud.beginPath();
          hud.rect(bx, by, el.width * cam.zoom, barH);
          hud.clip();
          hud.fillStyle = theme === "dark" ? "rgba(231,233,238,0.7)" : "rgba(31,35,40,0.62)";
          hud.fillText(`\u25B8 ${count} item${count === 1 ? "" : "s"} \u00B7 collapsed`, bx + 12, by + barH / 2);
          hud.restore();
        }
      }

      if (id === editingId) continue;
      const tr = this.frameTitleRect(el, cam.zoom);
      const sx = (tr.x - cam.x) * cam.zoom;
      const sy = (tr.y - cam.y) * cam.zoom;
      const sw = tr.width * cam.zoom;
      const sh = tr.height * cam.zoom;
      if (sx > this.width || sy > this.height || sx + sw < 0 || sy + sh < 0) continue;
      const isSel = selected.has(id);
      hud.beginPath();
      hud.roundRect(sx, sy, sw, sh, 6);
      hud.fillStyle = isSel ? swatch.accent : theme === "dark" ? "rgba(28,30,36,0.92)" : "rgba(255,255,255,0.94)";
      hud.fill();
      hud.lineWidth = 1;
      hud.strokeStyle = isSel ? swatch.accent : theme === "dark" ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.12)";
      hud.stroke();

      hud.save();
      hud.beginPath();
      hud.rect(sx, sy, sw, sh);
      hud.clip();
      hud.fillStyle = isSel ? "rgba(255,255,255,0.92)" : swatch.accent;
      hud.beginPath();
      hud.arc(sx + 11, sy + sh / 2, 3.5, 0, Math.PI * 2);
      hud.fill();
      hud.fillStyle = isSel ? "#ffffff" : theme === "dark" ? "#e7e9ee" : "#1f2328";
      hud.fillText(frameTitleText(el), sx + 20, sy + sh / 2 + 0.5);
      hud.restore();
    }
    hud.restore();
  }

  private drawShape(ctx: CanvasRenderingContext2D, el: ShapeElement): void {
    const w = Math.max(1, el.width);
    const h = Math.max(1, el.height);
    if (el.sketchy && this.roughCanvas) {
      ctx.save();
      ctx.translate(el.x, el.y);
      const { drawable } = this.roughCache.getShape(el);
      this.roughCanvas.draw(drawable);
      ctx.restore();
      return;
    }

    ctx.save();
    ctx.strokeStyle = el.strokeColor;
    ctx.lineWidth = el.strokeWidth;
    ctx.lineJoin = "round";
    ctx.beginPath();
    if (el.shapeKind === "ellipse") {
      ctx.ellipse(el.x + w / 2, el.y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    } else if (el.shapeKind === "diamond") {
      ctx.moveTo(el.x + w / 2, el.y);
      ctx.lineTo(el.x + w, el.y + h / 2);
      ctx.lineTo(el.x + w / 2, el.y + h);
      ctx.lineTo(el.x, el.y + h / 2);
      ctx.closePath();
    } else {
      ctx.roundRect(el.x, el.y, w, h, Math.min(8, Math.min(w, h) * 0.1));
    }
    if (el.fillColor !== "transparent" && el.fillColor) {
      ctx.fillStyle = el.fillColor;
      ctx.fill();
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawConnector(ctx: CanvasRenderingContext2D, el: ConnectorElement): void {
    const { start, cp, end, isCurved } = getConnectorGeometry(el);

    ctx.save();
    ctx.strokeStyle = el.strokeColor;
    ctx.lineWidth = el.strokeWidth;
    ctx.lineCap = "round";

    if (el.sketchy && this.roughCanvas) {
      ctx.save();
      ctx.translate(el.x, el.y);
      const { drawable } = this.roughCache.getConnector(el);
      this.roughCanvas.draw(drawable);
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      if (isCurved) {
        ctx.quadraticCurveTo(cp.x, cp.y, end.x, end.y);
      } else {
        ctx.lineTo(end.x, end.y);
      }
      ctx.stroke();
    }

    if (el.connectorKind === "arrow") {
      // Arrowhead points along true tangent at t = 1
      const tangentFrom = isCurved ? cp : start;
      drawArrowhead(ctx, tangentFrom, end, el.strokeWidth);
    }
    ctx.restore();
  }

  private drawConnectorHandles(
    ctx: CanvasRenderingContext2D,
    el: ConnectorElement,
    zoom: number
  ): void {
    const { start, mid, end } = getConnectorGeometry(el);
    const r = 5.5 / zoom;
    const lw = 1.6 / zoom;

    const drawDot = (pt: Point, fill: string, stroke: string, radius = r) => {
      ctx.save();
      ctx.fillStyle = fill;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };

    drawDot(start, el.startBinding ? "#22c55e" : "#ffffff", el.startBinding ? "#15803d" : "#2563eb");
    drawDot(end, el.endBinding ? "#22c55e" : "#ffffff", el.endBinding ? "#15803d" : "#2563eb");
    drawDot(mid, "#2563eb", "#ffffff", 4.8 / zoom);
  }

  private drawConnectionAnchors(
    ctx: CanvasRenderingContext2D,
    el: CanvasElement,
    zoom: number,
    highlightSide: AnchorSide | null
  ): void {
    const offsetOut = ANCHOR_OFFSET_PX / Math.max(0.25, zoom);
    const baseR = 4.6 / Math.max(0.25, zoom);
    const lw = 1.4 / Math.max(0.25, zoom);

    for (const a of getAnchorPoints(el)) {
      const px = a.side === "left" ? a.x - offsetOut : a.side === "right" ? a.x + offsetOut : a.x;
      const py = a.side === "top" ? a.y - offsetOut : a.side === "bottom" ? a.y + offsetOut : a.y;
      const active = highlightSide === a.side;
      ctx.save();
      if (active) {
        ctx.fillStyle = "rgba(37, 99, 235, 0.22)";
        ctx.beginPath();
        ctx.arc(a.x, a.y, 10 / Math.max(0.25, zoom), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = active ? "#2563eb" : "#dbeafe";
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(active ? a.x : px, active ? a.y : py, active ? baseR * 1.25 : baseR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawStroke(ctx: CanvasRenderingContext2D, el: StrokeElement, useCache = true): void {
    if (el.points.length === 0) return;
    let path: Path2D;
    if (useCache) {
      const key = `${el.points.length}|${el.strokeWidth}`;
      const cached = this.strokePathCache.get(el.id);
      if (cached && cached.key === key) {
        path = cached.path;
      } else {
        path = buildFreehandPath2D(el);
        if (this.strokePathCache.size >= 1500 && !this.strokePathCache.has(el.id)) {
          const oldest = this.strokePathCache.keys().next().value;
          if (oldest !== undefined) this.strokePathCache.delete(oldest);
        }
        this.strokePathCache.set(el.id, { key, path });
      }
    } else {
      path = buildFreehandPath2D(el);
    }
    ctx.save();
    ctx.translate(el.x, el.y);
    ctx.fillStyle = el.strokeColor;
    ctx.fill(path);
    ctx.restore();
  }

  private drawImage(
    ctx: CanvasRenderingContext2D,
    el: Extract<CanvasElement, { type: "image" }>,
    theme: ThemeMode,
    zoom: number
  ): void {
    const renderedWidth = Math.abs(el.width) * zoom;
    const tier = this.imageCache.pickTier(renderedWidth);
    const img = this.imageCache.getBestImage(el.assetId, tier);

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(el.x, el.y, el.width, el.height, 8);
    ctx.clip();

    if (img) {
      ctx.drawImage(img, el.x, el.y, el.width, el.height);
    } else {
      ctx.fillStyle = theme === "dark" ? "#22262e" : "#e9edf2";
      ctx.fillRect(el.x, el.y, el.width, el.height);
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = theme === "dark" ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.08)";
    ctx.lineWidth = 1 / zoom;
    ctx.beginPath();
    ctx.roundRect(el.x, el.y, el.width, el.height, 8);
    ctx.stroke();
    ctx.restore();
  }

  private drawText(ctx: CanvasRenderingContext2D, el: TextElement): void {
    const layout = layoutForRender(el);
    ctx.save();
    ctx.fillStyle = el.color;
    ctx.font = textFont(el);
    ctx.textBaseline = "top";
    ctx.textAlign = el.align;
    const anchorX =
      el.align === "center"
        ? el.x + el.width / 2
        : el.align === "right"
          ? el.x + el.width - TEXT_PAD
          : el.x + TEXT_PAD;
    // Same half-leading as the editor's CSS line-height, so text doesn't shift when editing starts
    const halfLeading = (layout.lineHeight - el.fontSize) / 2;
    for (let i = 0; i < layout.lines.length; i += 1) {
      const line = layout.lines[i] ?? "";
      const y = el.y + TEXT_PAD + i * layout.lineHeight + halfLeading;
      ctx.fillText(line, anchorX, y);
      if (el.underline && line.length > 0) {
        const lineW = ctx.measureText(line).width;
        const startX =
          el.align === "center" ? anchorX - lineW / 2 : el.align === "right" ? anchorX - lineW : anchorX;
        const thickness = Math.max(1, Math.round(el.fontSize / 16));
        ctx.fillRect(startX, y + el.fontSize * 1.02, lineW, thickness);
      }
    }
    ctx.restore();
  }

  private drawDotGrid(ctx: CanvasRenderingContext2D, cam: CameraState, theme: ThemeMode): void {
    const baseSpacing = 28;
    const screenSpacing = baseSpacing * cam.zoom;
    if (screenSpacing < 8) return;

    const fade = Math.min(1, Math.max(0, (screenSpacing - 8) / 14));
    const alpha = Math.round(((theme === "dark" ? 0.16 : 0.18) * fade) * 100) / 100;
    const radius = Math.min(1.8, Math.max(0.9, 1.2 * cam.zoom));
    const tileSize = Math.max(8, Math.round(screenSpacing));
    const key = `${theme}|${tileSize}|${alpha.toFixed(2)}|${radius.toFixed(1)}`;

    if (!this.gridPatternCache || this.gridPatternCache.key !== key) {
      const tile = document.createElement("canvas");
      tile.width = tileSize;
      tile.height = tileSize;
      const tctx = tile.getContext("2d");
      if (tctx) {
        tctx.fillStyle =
          theme === "dark" ? `rgba(255,255,255,${alpha})` : `rgba(15,23,42,${alpha})`;
        tctx.fillRect(0, 0, radius, radius);
      }
      this.gridPatternCache = { key, pattern: ctx.createPattern(tile, "repeat") };
    }

    const pattern = this.gridPatternCache.pattern;
    if (!pattern) return;

    // Align tiled pattern precisely to world origin using exact screenSpacing phase
    const offsetX = ((-cam.x * cam.zoom) % tileSize + tileSize) % tileSize;
    const offsetY = ((-cam.y * cam.zoom) % tileSize + tileSize) % tileSize;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.fillStyle = pattern;
    ctx.fillRect(-offsetX, -offsetY, this.width + tileSize, this.height + tileSize);
    ctx.restore();
  }

  private drawSelectionBox(
    ctx: CanvasRenderingContext2D,
    r: Rect,
    zoom: number,
    showHandles: boolean,
    exclude?: readonly HandleId[]
  ): void {
    const pad = 4 / zoom;
    const box = { x: r.x - pad, y: r.y - pad, width: r.width + pad * 2, height: r.height + pad * 2 };
    ctx.save();
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 1.5 / zoom;
    ctx.strokeRect(box.x, box.y, box.width, box.height);

    if (showHandles) {
      const size = 7 / zoom;
      for (const h of getResizeHandles(box)) {
        if (exclude?.includes(h.id)) continue;
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 1.5 / zoom;
        ctx.fillRect(h.x - size / 2, h.y - size / 2, size, size);
        ctx.strokeRect(h.x - size / 2, h.y - size / 2, size, size);
      }
    }
    ctx.restore();
  }

  private drawFallbackElement(
    ctx: CanvasRenderingContext2D,
    el: CanvasElement,
    theme: ThemeMode
  ): void {
    const b = getElementBounds(el);
    ctx.save();
    ctx.fillStyle = theme === "dark" ? "#22252e" : "#ffffff";
    ctx.strokeStyle = theme === "dark" ? "rgba(255,255,255,0.18)" : "rgba(15,23,42,0.18)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.width, b.height, 8);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  private localPoint(e: PointerEvent | WheelEvent | MouseEvent): Point {
    if (!this.canvas) return { x: 0, y: 0 };
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private topHitElement(worldPt: Point): CanvasElement | null {
    const snap = this.snapshot;
    if (!snap) return null;
    const candidates = new Set(this.spatialIndex.queryPoint(worldPt, 10 / snap.camera.zoom));
    const { zOrder, elements } = snap.document;
    const zoom = snap.camera.zoom;
    // Frame title chips are drawn on the top HUD layer, so they win over everything
    for (let i = this.frameIds.length - 1; i >= 0; i -= 1) {
      const frame = elements[this.frameIds[i]!];
      if (frame?.type !== "frame" || frame.width * zoom < 36) continue;
      const tr = this.frameTitleRect(frame, zoom);
      if (worldPt.x >= tr.x && worldPt.x <= tr.x + tr.width && worldPt.y >= tr.y && worldPt.y <= tr.y + tr.height) {
        return frame;
      }
    }
    // Selected DOM cards are drawn above other cards (see App overlay z-index), so hit-test them first
    // to keep clicks consistent with what is visible on screen.
    const selected = new Set(snap.selectedIds);
    for (const preferSelected of [true, false]) {
      for (let i = zOrder.length - 1; i >= 0; i -= 1) {
        const id = zOrder[i]!;
        if (!candidates.has(id) || this.hiddenIds.has(id)) continue;
        const el = elements[id];
        if (!el || el.type === "frame") continue;
        if (preferSelected && !(selected.has(id) && isDomCardElement(el))) continue;
        if (hitTestElement(worldPt, el, zoom)) {
          return el;
        }
      }
    }
    // Frames are behind everything: their border / collapsed bar is checked last
    for (let i = this.frameIds.length - 1; i >= 0; i -= 1) {
      const id = this.frameIds[i]!;
      const el = elements[id];
      if (el && candidates.has(id) && hitTestElement(worldPt, el, zoom)) return el;
    }
    return null;
  }

  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
  }

  private handleDoubleClick = (e: MouseEvent): void => {
    const snap = this.snapshot;
    if (!snap) return;
    const worldPt = screenToWorld(this.localPoint(e), snap.camera);
    const hit = this.topHitElement(worldPt);
    if (!hit) return;
    if (hit.type === "text" || hit.type === "note" || hit.type === "frame") {
      const store = useCanvasStore.getState();
      store.select([hit.id]);
      store.setEditingId(hit.id);
    } else {
      this.onActivateElement?.(hit);
    }
  };

  private handlePointerDown = (e: PointerEvent): void => {
    const snap = this.snapshot;
    if (!snap || !this.canvas) return;
    const screenPt = this.localPoint(e);
    if (e.pointerType === "touch") {
      this.activePointers.set(e.pointerId, screenPt);
      if (this.activePointers.size === 2) {
        const pts = Array.from(this.activePointers.values());
        this.pinchPrevDist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
        this.interaction = { mode: "idle" };
        return;
      }
    }
    const worldPt = screenToWorld(screenPt, snap.camera);
    const store = useCanvasStore.getState();
    const style = store.style;

    if (e.button === 1 || this.spaceHeld || snap.activeTool === "hand") {
      e.preventDefault();
      this.interaction = {
        mode: "pan",
        startScreen: screenPt,
        startCamera: { ...snap.camera },
      };
      this.canvas.style.cursor = "grabbing";
      return;
    }

    if (e.button !== 0) return;
    const tool = snap.activeTool;

    // Shape creation
    if (tool === "rectangle" || tool === "ellipse" || tool === "diamond") {
      this.interaction = {
        mode: "draw-shape",
        id: `shape-${crypto.randomUUID().slice(0, 8)}`,
        kind: tool,
        startWorld: worldPt,
        created: false,
      };
      return;
    }

    // Frame creation (drag a rectangle, or click for a default-sized frame)
    if (tool === "frame") {
      this.interaction = {
        mode: "draw-frame",
        id: `frame-${crypto.randomUUID().slice(0, 8)}`,
        startWorld: worldPt,
        created: false,
      };
      return;
    }

    // Connector creation (snap start point to nearby connectable box anchor)
    if (tool === "line" || tool === "arrow") {
      const candidates = this.spatialIndex.queryPoint(worldPt, 30 / snap.camera.zoom);
      const snapStart = findNearestAnchor(
        worldPt,
        snap.document.elements,
        candidates,
        new Set(),
        26 / snap.camera.zoom
      );
      this.interaction = {
        mode: "draw-connector",
        id: `conn-${crypto.randomUUID().slice(0, 8)}`,
        kind: tool,
        startWorld: snapStart ? { x: snapStart.x, y: snapStart.y } : worldPt,
        startBinding: snapStart ? { elementId: snapStart.elementId, side: snapStart.side } : undefined,
        snapTarget: null,
        created: false,
      };
      return;
    }

    // Freehand pen
    if (tool === "pen") {
      this.interaction = {
        mode: "draw-stroke",
        id: `stroke-${crypto.randomUUID().slice(0, 8)}`,
        origin: worldPt,
        points: [[0, 0, e.pressure || 0.5]],
      };
      this.scheduleRender();
      return;
    }

    // Eraser
    if (tool === "eraser") {
      const pendingIds = new Set<string>();
      const hit = this.topHitElement(worldPt);
      if (hit) pendingIds.add(hit.id);
      this.interaction = { mode: "erase", pendingIds, trail: [worldPt] };
      this.scheduleRender();
      return;
    }

    // Standalone text click-to-place
    if (tool === "text") {
      const now = new Date().toISOString();
      const textEl: TextElement = {
        id: `text-${crypto.randomUUID().slice(0, 8)}`,
        type: "text",
        x: worldPt.x,
        // Click point marks the middle of the first line, so the caret appears where you clicked
        y: worldPt.y - (style.fontSize * 1.38) / 2 - TEXT_PAD,
        ...fitTextBox({ text: "", fontSize: style.fontSize, fontFamily: style.fontFamily, bold: style.bold, italic: style.italic, width: 0 }),
        opacity: style.opacity,
        text: "",
        fontSize: style.fontSize,
        color: style.strokeColor,
        align: "left",
        fontFamily: style.fontFamily,
        bold: style.bold,
        italic: style.italic,
        underline: style.underline,
        createdAt: now,
        updatedAt: now,
      };
      store.applyOps({ type: "upsert", element: textEl });
      store.select([textEl.id]);
      store.setEditingId(textEl.id);
      store.setTool("select");
      return;
    }

    // Sticky note click-to-place
    if (tool === "note") {
      const now = new Date().toISOString();
      const noteEl: NoteElement = {
        id: `note-${crypto.randomUUID().slice(0, 8)}`,
        type: "note",
        x: worldPt.x - 110,
        y: worldPt.y - 70,
        width: 240,
        height: 180,
        opacity: 1,
        content: "",
        backgroundColor: style.noteColor,
        textColor: snap.theme === "dark" ? "#f1f3f5" : "#1f2328",
        createdAt: now,
        updatedAt: now,
      };
      store.applyOps({ type: "upsert", element: noteEl });
      store.select([noteEl.id]);
      store.setEditingId(noteEl.id);
      store.setTool("select");
      return;
    }

    // Select mode: check connector handles, connection anchors, and resize handles first
    if (snap.selectedIds.length === 1) {
      const selEl = snap.document.elements[snap.selectedIds[0]!];
      if (selEl?.type === "connector") {
        const ch = hitTestConnectorHandle(worldPt, selEl, snap.camera.zoom);
        if (ch) {
          this.interaction = {
            mode: "drag-connector-handle",
            id: selEl.id,
            handle: ch,
            snapTarget: null,
            coalesceKey: `conn-h-${selEl.id}-${ch}-${Date.now()}`,
          };
          return;
        }
      } else if (selEl && isConnectableElement(selEl)) {
        // Dragging from one of the 4 circular side anchor dots creates a bound arrow!
        const anchor = hitTestAnchorPoint(worldPt, selEl, snap.camera.zoom);
        if (anchor) {
          this.interaction = {
            mode: "draw-connector",
            id: `conn-${crypto.randomUUID().slice(0, 8)}`,
            kind: "arrow",
            startWorld: { x: anchor.x, y: anchor.y },
            startBinding: { elementId: selEl.id, side: anchor.side },
            snapTarget: null,
            created: false,
          };
          return;
        }
      }

      if (
        selEl &&
        selEl.type !== "stroke" &&
        selEl.type !== "connector" &&
        !(selEl.type === "frame" && selEl.collapsed)
      ) {
        const b = getElementBounds(selEl);
        const pad = 4 / snap.camera.zoom;
        const handle = hitTestHandle(
          worldPt,
          { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 },
          snap.camera.zoom,
          excludedHandles(selEl)
        );
        if (handle) {
          this.interaction = {
            mode: "resize",
            id: selEl.id,
            handle,
            startWorld: worldPt,
            startRect: b,
            lockAspect: selEl.type === "image" || selEl.type === "text" || e.shiftKey,
            startText: selEl.type === "text" ? selEl : undefined,
            coalesceKey: `resize-${selEl.id}-${Date.now()}`,
          };
          return;
        }
      }
    }

    const hit = this.topHitElement(worldPt);
    if (hit) {
      const nextSelected = e.shiftKey
        ? snap.selectedIds.includes(hit.id)
          ? snap.selectedIds.filter((id) => id !== hit.id)
          : [...snap.selectedIds, hit.id]
        : snap.selectedIds.includes(hit.id)
          ? snap.selectedIds
          : [hit.id];
      store.select(nextSelected);

      const initialRects = new Map<string, { x: number; y: number }>();
      for (const id of nextSelected) {
        const el = snap.document.elements[id];
        if (el) initialRects.set(id, { x: el.x, y: el.y });
      }
      // Dragging a frame carries everything inside it
      const draggedFrames = new Set(nextSelected.filter((id) => snap.document.elements[id]?.type === "frame"));
      if (draggedFrames.size > 0) {
        for (const el of Object.values(snap.document.elements)) {
          if (el.frameId && draggedFrames.has(el.frameId) && !initialRects.has(el.id)) {
            initialRects.set(el.id, { x: el.x, y: el.y });
          }
        }
      }
      this.interaction = {
        mode: "move",
        startWorld: worldPt,
        initialRects,
        coalesceKey: `move-${Date.now()}`,
      };
    } else {
      const baseSelection = e.shiftKey ? [...snap.selectedIds] : [];
      if (!e.shiftKey) store.select([]);
      store.setEditingId(null);
      this.interaction = {
        mode: "marquee",
        startWorld: worldPt,
        currentWorld: worldPt,
        additive: e.shiftKey,
        baseSelection,
      };
    }
  };

  private handlePointerMove = (e: PointerEvent): void => {
    const snap = this.snapshot;
    if (!snap || !this.canvas) return;
    const screenPt = this.localPoint(e);
    if (this.activePointers.has(e.pointerId)) {
      this.activePointers.set(e.pointerId, screenPt);
      if (this.activePointers.size === 2 && this.pinchPrevDist !== null) {
        const pts = Array.from(this.activePointers.values());
        const dist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
        if (dist > 4 && this.pinchPrevDist > 4) {
          const mid = { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 };
          const ratio = dist / this.pinchPrevDist;
          useCanvasStore.getState().setCamera(zoomAroundPoint(snap.camera, mid, snap.camera.zoom * ratio));
        }
        this.pinchPrevDist = dist;
        return;
      }
    }
    const worldPt = screenToWorld(screenPt, snap.camera);
    const store = useCanvasStore.getState();

    if (this.interaction.mode === "pan") {
      const dx = (screenPt.x - this.interaction.startScreen.x) / this.interaction.startCamera.zoom;
      const dy = (screenPt.y - this.interaction.startScreen.y) / this.interaction.startCamera.zoom;
      store.setCamera({
        x: this.interaction.startCamera.x - dx,
        y: this.interaction.startCamera.y - dy,
        zoom: this.interaction.startCamera.zoom,
      });
      return;
    }

    if (this.interaction.mode === "draw-shape") {
      const rect = normalizeRect(this.interaction.startWorld, worldPt);
      if (e.shiftKey) {
        const size = Math.max(rect.width, rect.height);
        rect.width = size;
        rect.height = size;
      }
      if (!this.interaction.created && Math.max(rect.width, rect.height) < 4) return;
      const now = new Date().toISOString();
      const style = store.style;
      const shape: ShapeElement = {
        id: this.interaction.id,
        type: "shape",
        shapeKind: this.interaction.kind,
        x: rect.x,
        y: rect.y,
        width: Math.max(4, rect.width),
        height: Math.max(4, rect.height),
        opacity: style.opacity,
        strokeColor: style.strokeColor,
        fillColor: style.fillColor,
        strokeWidth: style.strokeWidth,
        sketchy: style.sketchy,
        seed: this.interaction.created
          ? (snap.document.elements[this.interaction.id] as ShapeElement | undefined)?.seed ?? randomSeed()
          : randomSeed(),
        createdAt: now,
        updatedAt: now,
      };
      this.interaction.created = true;
      store.applyOps({ type: "upsert", element: shape }, { coalesceKey: `draw-${shape.id}` });
      store.select([shape.id]);
      return;
    }

    if (this.interaction.mode === "draw-frame") {
      const rect = normalizeRect(this.interaction.startWorld, worldPt);
      if (!this.interaction.created && Math.max(rect.width, rect.height) * snap.camera.zoom < 8) return;
      const existing = snap.document.elements[this.interaction.id] as FrameElement | undefined;
      const now = new Date().toISOString();
      const frame: FrameElement = {
        id: this.interaction.id,
        type: "frame",
        x: rect.x,
        y: rect.y,
        width: Math.max(40, rect.width),
        height: Math.max(40, rect.height),
        opacity: 1,
        title: existing?.title ?? "",
        color: existing?.color ?? "gray",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      this.interaction.created = true;
      store.applyOps({ type: "upsert", element: frame }, { coalesceKey: `draw-${frame.id}` });
      store.select([frame.id]);
      return;
    }

    if (this.interaction.mode === "draw-connector") {
      const snapRadius = 26 / snap.camera.zoom;
      const exclude = new Set<string>([this.interaction.id]);
      if (this.interaction.startBinding) exclude.add(this.interaction.startBinding.elementId);
      const candidates = this.spatialIndex.queryPoint(worldPt, snapRadius * 1.4);
      const snapEnd = findNearestAnchor(worldPt, snap.document.elements, candidates, exclude, snapRadius);
      this.interaction.snapTarget = snapEnd;

      const endPt = snapEnd ? { x: snapEnd.x, y: snapEnd.y } : worldPt;
      const dx = endPt.x - this.interaction.startWorld.x;
      const dy = endPt.y - this.interaction.startWorld.y;
      if (!this.interaction.created && Math.hypot(dx, dy) < 6) return;
      const now = new Date().toISOString();
      const style = store.style;
      const existing = snap.document.elements[this.interaction.id] as ConnectorElement | undefined;
      const conn: ConnectorElement = {
        id: this.interaction.id,
        type: "connector",
        connectorKind: this.interaction.kind,
        x: this.interaction.startWorld.x,
        y: this.interaction.startWorld.y,
        width: dx,
        height: dy,
        points: [
          [0, 0],
          [dx, dy],
        ],
        startBinding: this.interaction.startBinding,
        endBinding: snapEnd ? { elementId: snapEnd.elementId, side: snapEnd.side } : undefined,
        opacity: style.opacity,
        strokeColor: style.strokeColor,
        strokeWidth: style.strokeWidth,
        sketchy: style.sketchy,
        seed: this.interaction.created ? existing?.seed ?? randomSeed() : randomSeed(),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      this.interaction.created = true;
      store.applyOps({ type: "upsert", element: conn }, { coalesceKey: `draw-${conn.id}` });
      store.select([conn.id]);
      return;
    }

    if (this.interaction.mode === "drag-connector-handle") {
      const el = snap.document.elements[this.interaction.id];
      if (!el || el.type !== "connector") return;
      const geom = getConnectorGeometry(el);
      if (this.interaction.handle === "curve") {
        const nextCurve = computeCurveOffsetFromPoint(geom.start, geom.end, worldPt);
        store.applyOps(
          { type: "patch", id: el.id, patch: { curveOffset: nextCurve } },
          { coalesceKey: this.interaction.coalesceKey }
        );
        return;
      }

      const snapRadius = 26 / snap.camera.zoom;
      const exclude = new Set<string>([el.id]);
      if (this.interaction.handle === "start" && el.endBinding) {
        exclude.add(el.endBinding.elementId);
      } else if (this.interaction.handle === "end" && el.startBinding) {
        exclude.add(el.startBinding.elementId);
      }
      const candidates = this.spatialIndex.queryPoint(worldPt, snapRadius * 1.4);
      const snapped = findNearestAnchor(worldPt, snap.document.elements, candidates, exclude, snapRadius);
      this.interaction.snapTarget = snapped;

      const targetPt = snapped ? { x: snapped.x, y: snapped.y } : worldPt;
      const nextStart = this.interaction.handle === "start" ? targetPt : geom.start;
      const nextEnd = this.interaction.handle === "end" ? targetPt : geom.end;
      const dx = nextEnd.x - nextStart.x;
      const dy = nextEnd.y - nextStart.y;
      const bindingPatch: Partial<ConnectorElement> =
        this.interaction.handle === "start"
          ? {
              startBinding: snapped
                ? { elementId: snapped.elementId, side: snapped.side }
                : undefined,
            }
          : {
              endBinding: snapped
                ? { elementId: snapped.elementId, side: snapped.side }
                : undefined,
            };

      store.applyOps(
        {
          type: "patch",
          id: el.id,
          patch: {
            x: nextStart.x,
            y: nextStart.y,
            width: dx,
            height: dy,
            points: [
              [0, 0],
              [dx, dy],
            ],
            ...bindingPatch,
          },
        },
        { coalesceKey: this.interaction.coalesceKey }
      );
      return;
    }

    if (this.interaction.mode === "draw-stroke") {
      const dx = worldPt.x - this.interaction.origin.x;
      const dy = worldPt.y - this.interaction.origin.y;
      const last = this.interaction.points[this.interaction.points.length - 1];
      if (!last || Math.hypot(dx - last[0], dy - last[1]) >= 2 / snap.camera.zoom) {
        this.interaction.points.push([dx, dy, e.pressure || 0.5]);
        this.scheduleRender();
      }
      return;
    }

    if (this.interaction.mode === "erase") {
      this.interaction.trail.push(worldPt);
      if (this.interaction.trail.length > 24) this.interaction.trail.shift();
      const hit = this.topHitElement(worldPt);
      if (hit) this.interaction.pendingIds.add(hit.id);
      this.scheduleRender();
      return;
    }

    if (this.interaction.mode === "move") {
      const dx = worldPt.x - this.interaction.startWorld.x;
      const dy = worldPt.y - this.interaction.startWorld.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      const movedIds = new Set(this.interaction.initialRects.keys());
      const simulatedElements: Record<string, CanvasElement> = { ...snap.document.elements };
      const ops: Array<{ type: "patch"; id: string; patch: Partial<CanvasElement> }> = [];

      for (const [id, origin] of this.interaction.initialRects.entries()) {
        const currentEl = snap.document.elements[id];
        if (!currentEl) continue;
        const patch: Partial<CanvasElement> =
          currentEl.type === "connector"
            ? {
                x: origin.x + dx,
                y: origin.y + dy,
                // Detach bindings if user drags connector body alone without its attached boxes
                ...(currentEl.startBinding && !movedIds.has(currentEl.startBinding.elementId)
                  ? { startBinding: undefined }
                  : {}),
                ...(currentEl.endBinding && !movedIds.has(currentEl.endBinding.elementId)
                  ? { endBinding: undefined }
                  : {}),
              }
            : { x: origin.x + dx, y: origin.y + dy };
        simulatedElements[id] = { ...currentEl, ...patch } as CanvasElement;
        ops.push({ type: "patch", id, patch });
      }

      // Keep any bound connectors glued to moved boxes/cards
      for (const connPatch of syncBoundConnectors(simulatedElements, movedIds)) {
        if (!movedIds.has(connPatch.id)) {
          ops.push({ type: "patch", id: connPatch.id, patch: connPatch.patch });
        }
      }

      store.applyOps(ops, { coalesceKey: this.interaction.coalesceKey });
      this.interaction.moved = true;
      return;
    }

    if (this.interaction.mode === "resize") {
      const dx = worldPt.x - this.interaction.startWorld.x;
      const dy = worldPt.y - this.interaction.startWorld.y;
      const next = resizeRect(
        this.interaction.startRect,
        this.interaction.handle,
        dx,
        dy,
        this.interaction.lockAspect || e.shiftKey
      );
      const targetEl = snap.document.elements[this.interaction.id];
      let patch: Partial<CanvasElement> = { x: next.x, y: next.y, width: next.width, height: next.height };
      if (this.interaction.startText) {
        patch = resizeTextElement(this.interaction.startText, this.interaction.startRect, this.interaction.handle, next);
      }
      const ops: Array<{ type: "patch"; id: string; patch: Partial<CanvasElement> }> = [
        { type: "patch", id: this.interaction.id, patch },
      ];
      if (targetEl) {
        const simulated: Record<string, CanvasElement> = {
          ...snap.document.elements,
          [this.interaction.id]: { ...targetEl, ...patch } as CanvasElement,
        };
        for (const connPatch of syncBoundConnectors(simulated, new Set([this.interaction.id]))) {
          ops.push({ type: "patch", id: connPatch.id, patch: connPatch.patch });
        }
      }
      store.applyOps(ops, { coalesceKey: this.interaction.coalesceKey });
      return;
    }

    if (this.interaction.mode === "marquee") {
      this.interaction.currentWorld = worldPt;
      const mr = normalizeRect(this.interaction.startWorld, worldPt);
      const hits = this.spatialIndex.queryRect(mr).filter((id) => {
        const el = snap.document.elements[id];
        if (!el || this.hiddenIds.has(id)) return false;
        const b = getElementBounds(el);
        // A frame is only box-selected when fully enclosed, so dragging inside one selects its contents
        if (el.type === "frame") {
          return b.x >= mr.x && b.y >= mr.y && b.x + b.width <= mr.x + mr.width && b.y + b.height <= mr.y + mr.height;
        }
        return rectsIntersect(mr, b);
      });
      const combined = this.interaction.additive
        ? Array.from(new Set([...this.interaction.baseSelection, ...hits]))
        : hits;
      store.select(combined);
      this.scheduleRender();
      return;
    }

    // Hover cursor feedback
    if (this.spaceHeld || snap.activeTool === "hand") {
      this.canvas.style.cursor = "grab";
    } else if (snap.activeTool === "select") {
      if (snap.selectedIds.length === 1) {
        const selEl = snap.document.elements[snap.selectedIds[0]!];
        if (selEl?.type === "connector") {
          const ch = hitTestConnectorHandle(worldPt, selEl, snap.camera.zoom);
          if (ch) {
            this.canvas.style.cursor = ch === "curve" ? "grab" : "crosshair";
            return;
          }
        } else if (selEl && isConnectableElement(selEl)) {
          if (hitTestAnchorPoint(worldPt, selEl, snap.camera.zoom)) {
            this.canvas.style.cursor = "crosshair";
            return;
          }
        }
        if (
          selEl &&
          selEl.type !== "stroke" &&
          selEl.type !== "connector" &&
          !(selEl.type === "frame" && selEl.collapsed)
        ) {
          const b = getElementBounds(selEl);
          const pad = 4 / snap.camera.zoom;
          const handle = hitTestHandle(
            worldPt,
            { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 },
            snap.camera.zoom,
            excludedHandles(selEl)
          );
          if (handle) {
            this.canvas.style.cursor = handleCursor(handle);
            return;
          }
        }
      }
      const hovered = this.topHitElement(worldPt);
      const nextHoveredId = hovered?.type === "link" ? hovered.id : null;
      if (nextHoveredId !== this.hoveredId) {
        this.hoveredId = nextHoveredId;
        this.onHoverChange?.(nextHoveredId);
      }
      this.canvas.style.cursor = hovered ? "move" : "default";
    } else if (snap.activeTool === "text") {
      this.canvas.style.cursor = "text";
    } else {
      this.canvas.style.cursor = "crosshair";
    }
  };

  private handlePointerCancel = (e: PointerEvent): void => {
    this.activePointers.delete(e.pointerId);
    if (this.activePointers.size < 2) {
      this.pinchPrevDist = null;
    }
  };

  private handlePointerUp = (e: PointerEvent): void => {
    this.activePointers.delete(e.pointerId);
    if (this.activePointers.size < 2) {
      this.pinchPrevDist = null;
    }
    const mode = this.interaction;
    if (mode.mode === "idle") return;
    const store = useCanvasStore.getState();

    if (mode.mode === "draw-stroke" && mode.points.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of mode.points) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      const now = new Date().toISOString();
      const style = store.style;
      const stroke: StrokeElement = {
        id: mode.id,
        type: "stroke",
        x: mode.origin.x,
        y: mode.origin.y,
        width: Math.max(4, maxX - minX),
        height: Math.max(4, maxY - minY),
        opacity: style.opacity,
        points: mode.points,
        strokeColor: style.strokeColor,
        strokeWidth: style.strokeWidth,
        createdAt: now,
        updatedAt: now,
      };
      store.applyOps({ type: "upsert", element: stroke });
    } else if (mode.mode === "erase" && mode.pendingIds.size > 0) {
      const ids = Array.from(mode.pendingIds);
      for (const id of ids) {
        this.roughCache.delete(id);
        this.strokePathCache.delete(id);
      }
      store.applyOps({ type: "delete", ids });
    } else if (mode.mode === "draw-shape" || mode.mode === "draw-connector") {
      if (mode.created) {
        // The finished shape may now sit inside (or outside) a frame
        this.updateMembership([mode.id], `draw-${mode.id}`);
        store.setTool("select");
      }
    } else if (mode.mode === "draw-frame") {
      this.finishFrameDraw(mode.id, mode.startWorld, mode.created);
    } else if (mode.mode === "move" && mode.moved) {
      this.updateMembership(mode.initialRects.keys(), mode.coalesceKey);
    } else if (mode.mode === "resize") {
      const doc = store.document;
      const resized = doc?.elements[mode.id];
      if (doc && resized) {
        // A resized frame may gain or lose members; a resized element may now sit in a different frame
        const ids = resized.type === "frame" ? Object.keys(doc.elements) : [mode.id];
        this.updateMembership(ids, mode.coalesceKey);
      }
    }

    this.interaction = { mode: "idle" };
    if (this.canvas) {
      this.canvas.style.cursor = this.spaceHeld ? "grab" : "default";
    }
    this.scheduleRender();
  };

  private isScrollableChild(target: EventTarget | null): boolean {
    let el = target instanceof HTMLElement ? target : null;
    while (el && el !== this.wheelTarget && el !== this.canvas) {
      const style = window.getComputedStyle(el);
      const canScrollY =
        (style.overflowY === "auto" || style.overflowY === "scroll") &&
        el.scrollHeight > el.clientHeight + 2;
      const canScrollX =
        (style.overflowX === "auto" || style.overflowX === "scroll") &&
        el.scrollWidth > el.clientWidth + 2;
      if (canScrollY || canScrollX || el.closest("[data-floating-panel]")) {
        return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  private handleWindowWheelCapture = (e: WheelEvent): void => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
    }
  };

  private handleWheel = (e: WheelEvent): void => {
    const snap = this.snapshot;
    if (!snap) return;
    const isZoomGesture = e.ctrlKey || e.metaKey;
    // Pinch/ctrl+wheel zooms the canvas even over scrollable cards; floating panels (PDF reader etc.) keep their own handling
    if (isZoomGesture) {
      if (e.target instanceof Element && e.target.closest("[data-floating-panel]")) return;
    } else if (this.isScrollableChild(e.target)) {
      return;
    }
    e.preventDefault();
    const screenPt = this.localPoint(e);
    const cam = snap.camera;
    const store = useCanvasStore.getState();

    const unitScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * unitScale;
    const dy = e.deltaY * unitScale;

    if (e.ctrlKey || e.metaKey || e.altKey) {
      // Windows Precision Touchpad pinch sends small pixel deltas; scale up gently for crisp pinch feel
      const sensitivity = e.deltaMode === 0 && Math.abs(dy) < 25 ? 0.011 : 0.0028;
      const factor = Math.exp(-dy * sensitivity);
      store.setCamera(zoomAroundPoint(cam, screenPt, cam.zoom * factor));
    } else {
      store.setCamera({
        x: cam.x + dx / cam.zoom,
        y: cam.y + dy / cam.zoom,
        zoom: cam.zoom,
      });
    }
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (this.isTypingTarget(e.target)) return;
    const store = useCanvasStore.getState();
    const snap = this.snapshot;
    if (!snap) return;

    if (e.code === "Space" && !this.spaceHeld) {
      this.spaceHeld = true;
      if (this.canvas && this.interaction.mode === "idle") {
        this.canvas.style.cursor = "grab";
      }
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (mod && key === "z") {
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if (mod && key === "y") {
      e.preventDefault();
      store.redo();
      return;
    }
    if (mod && key === "a") {
      e.preventDefault();
      store.select([...snap.document.zOrder]);
      return;
    }
    if (mod && key === "d") {
      e.preventDefault();
      this.duplicateSelected();
      return;
    }
    if (mod && e.altKey && key === "g") {
      e.preventDefault();
      if (snap.selectedIds.length > 0) {
        const id = store.wrapSelectionInFrame();
        if (id) store.setEditingId(id);
      }
      return;
    }
    if (!mod && e.shiftKey && e.code === "Digit2") {
      e.preventDefault();
      this.zoomToSelection();
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && snap.selectedIds.length > 0) {
      e.preventDefault();
      for (const id of snap.selectedIds) {
        this.roughCache.delete(id);
        this.strokePathCache.delete(id);
      }
      store.applyOps({ type: "delete", ids: [...snap.selectedIds] });
      return;
    }
    if (e.key === "Escape") {
      store.select([]);
      store.setEditingId(null);
      store.setTool("select");
      return;
    }
    if (mod && (e.key === "=" || e.key === "+")) {
      e.preventDefault();
      this.zoomBy(1.18);
      return;
    }
    if (mod && (e.key === "-" || e.key === "_")) {
      e.preventDefault();
      this.zoomBy(1 / 1.18);
      return;
    }
    if (mod && e.key === "0") {
      e.preventDefault();
      this.resetZoom();
      return;
    }
    if (e.shiftKey && e.key === "1") {
      e.preventDefault();
      this.fitToContent();
      return;
    }
    if (e.shiftKey && e.key === "0") {
      e.preventDefault();
      this.resetZoom();
      return;
    }
    if (e.key === "]" && snap.selectedIds.length > 0) {
      e.preventDefault();
      if (e.altKey) store.bringForward(snap.selectedIds);
      else store.bringToFront(snap.selectedIds);
      return;
    }
    if (e.key === "[" && snap.selectedIds.length > 0) {
      e.preventDefault();
      if (e.altKey) store.sendBackward(snap.selectedIds);
      else store.sendToBack(snap.selectedIds);
      return;
    }

    if (!mod && !e.altKey) {
      const toolMap: Record<string, ToolId> = {
        v: "select",
        h: "hand",
        r: "rectangle",
        o: "ellipse",
        d: "diamond",
        a: "arrow",
        l: "line",
        p: "pen",
        e: "eraser",
        t: "text",
        n: "note",
        f: "frame",
      };
      const mapped = toolMap[key];
      if (mapped) store.setTool(mapped);
    }
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    if (e.code === "Space") {
      this.spaceHeld = false;
      if (this.canvas && this.interaction.mode === "idle") {
        this.canvas.style.cursor = this.snapshot?.activeTool === "hand" ? "grab" : "default";
      }
    }
  };

  private duplicateSelected(): void {
    const snap = this.snapshot;
    if (!snap || snap.selectedIds.length === 0) return;
    // Duplicating a frame duplicates its contents too
    const sourceIds = new Set(snap.selectedIds);
    const selectedFrames = new Set(snap.selectedIds.filter((id) => snap.document.elements[id]?.type === "frame"));
    if (selectedFrames.size > 0) {
      for (const el of Object.values(snap.document.elements)) {
        if (el.frameId && selectedFrames.has(el.frameId)) sourceIds.add(el.id);
      }
    }
    const source = snap.document.zOrder
      .filter((id) => sourceIds.has(id))
      .map((id) => snap.document.elements[id]!)
      .filter(Boolean);
    const { ops, idMap } = cloneElements(source, 28, 28);
    if (ops.length === 0) return;
    const store = useCanvasStore.getState();
    store.applyOps(ops);
    store.select(snap.selectedIds.map((id) => idMap.get(id)).filter((id): id is string => Boolean(id)));
  }

  /** Finish the Frame tool: default-size frame on a plain click, adopt enclosed elements, start renaming. */
  private finishFrameDraw(id: string, startWorld: Point, created: boolean): void {
    const store = useCanvasStore.getState();
    if (!store.document) return;
    if (!created) {
      const now = new Date().toISOString();
      const frame: FrameElement = {
        id,
        type: "frame",
        x: startWorld.x - FRAME_DEFAULT_WIDTH / 2,
        y: startWorld.y - FRAME_DEFAULT_HEIGHT / 2,
        width: FRAME_DEFAULT_WIDTH,
        height: FRAME_DEFAULT_HEIGHT,
        opacity: 1,
        title: "",
        color: "gray",
        createdAt: now,
        updatedAt: now,
      };
      store.applyOps({ type: "upsert", element: frame }, { coalesceKey: `draw-${id}` });
    }
    this.updateMembership(Object.keys(useCanvasStore.getState().document?.elements ?? {}), `draw-${id}`);
    store.select([id]);
    store.setTool("select");
    store.setEditingId(id);
  }

  /** Re-derive `frameId` for the given elements from geometry, merged into the same undo step. */
  private updateMembership(ids: Iterable<string>, coalesceKey?: string): void {
    const store = useCanvasStore.getState();
    const doc = store.document;
    if (!doc) return;
    const idList = [...ids];
    const hasFrames = Object.values(doc.elements).some(isFrame);
    // Nothing to do if there are no frames and nothing currently claims membership
    if (!hasFrames && !idList.some((id) => doc.elements[id]?.frameId)) return;
    const patches = computeMembershipPatches(doc.elements, idList, getElementBounds);
    if (patches.length === 0) return;
    store.applyOps(
      patches.map((p) => ({ type: "patch" as const, id: p.id, patch: { frameId: p.frameId } })),
      { coalesceKey }
    );
  }

  /**
   * Render a frame and its contents to a PNG. Canvas-drawn items render exactly; DOM cards
   * (notes, links, PDFs, files) are drawn as static snapshots.
   */
  async exportFrameAsPng(frameId: string): Promise<Blob | null> {
    const snap = this.snapshot;
    const frame = snap?.document.elements[frameId];
    if (!snap || !frame || frame.type !== "frame") return null;
    const doc = snap.document;
    const theme = snap.theme;
    const members = doc.zOrder
      .map((id) => doc.elements[id])
      .filter((el): el is CanvasElement => Boolean(el && el.frameId === frameId));

    // Warm images used by members so the export isn't full of placeholders
    const loads: Array<Promise<unknown>> = [];
    for (const el of members) {
      if (el.type === "image") loads.push(this.imageCache.load(el.assetId, "md"));
      if (el.type === "excerpt" && el.imageAssetId) loads.push(this.imageCache.load(el.imageAssetId, "md"));
      if (el.type === "pdf") loads.push(this.imageCache.load(el.assetId, "cover"));
      if (el.type === "link" && el.thumbnailAssetId) loads.push(this.imageCache.load(el.thumbnailAssetId, "md"));
    }
    await Promise.all(loads);

    const header = 44;
    const pad = 24;
    const body = getElementBounds(frame);
    const area = {
      x: body.x - pad,
      y: body.y - header - pad,
      width: body.width + pad * 2,
      height: body.height + header + pad * 2,
    };
    const scale = Math.min(2, 8192 / Math.max(area.width, area.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(area.width * scale));
    canvas.height = Math.max(1, Math.round(area.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.scale(scale, scale);
    ctx.translate(-area.x, -area.y);
    ctx.fillStyle = theme === "dark" ? "#141518" : "#f7f8fa";
    ctx.fillRect(area.x, area.y, area.width, area.height);
    this.drawFrameBody(ctx, frame, theme, 1);

    ctx.save();
    ctx.font = `600 20px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = theme === "dark" ? "#e7e9ee" : "#1f2328";
    ctx.fillText(frameTitleText(frame), body.x, body.y - 14);
    ctx.restore();

    if (!frame.collapsed) {
      const prevRough = this.roughCanvas;
      this.roughCanvas = rough.canvas(canvas);
      try {
        for (const el of members) {
          ctx.save();
          ctx.globalAlpha = el.opacity;
          if (el.type === "shape") this.drawShape(ctx, el);
          else if (el.type === "connector") this.drawConnector(ctx, el);
          else if (el.type === "stroke") this.drawStroke(ctx, el);
          else if (el.type === "text") this.drawText(ctx, el);
          else if (el.type === "image") this.drawImage(ctx, el, theme, scale);
          else this.drawCardSnapshot(ctx, el, theme);
          ctx.restore();
        }
      } finally {
        this.roughCanvas = prevRough;
      }
    }

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
    canvas.width = 0;
    canvas.height = 0;
    return blob;
  }

  private drawCardSnapshot(ctx: CanvasRenderingContext2D, el: CanvasElement, theme: ThemeMode): void {
    const dark = theme === "dark";
    const surface = el.type === "note" ? el.backgroundColor : dark ? "#1c1e24" : "#ffffff";
    const textColor = el.type === "note" ? el.textColor : dark ? "#e7e9ee" : "#1f2328";
    const muted = dark ? "#8f96a3" : "#6b7280";
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(el.x, el.y, el.width, el.height, 12);
    ctx.fillStyle = surface;
    ctx.shadowColor = "rgba(0,0,0,0.12)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.fill();
    ctx.shadowColor = "transparent";
    ctx.strokeStyle = dark ? "rgba(255,255,255,0.1)" : "rgba(15,23,42,0.1)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.clip();

    const wrap = (text: string, x: number, y: number, maxW: number, lineH: number, maxLines: number) => {
      const words = text.replace(/\s+/g, " ").trim().split(" ");
      let line = "";
      let lines = 0;
      for (const w of words) {
        const test = line ? `${line} ${w}` : w;
        if (ctx.measureText(test).width > maxW && line) {
          ctx.fillText(line, x, y + lines * lineH);
          lines += 1;
          if (lines >= maxLines) return;
          line = w;
        } else {
          line = test;
        }
      }
      if (line && lines < maxLines) ctx.fillText(line, x, y + lines * lineH);
    };

    ctx.textBaseline = "top";
    const footerH = 44;
    if (el.type === "excerpt") {
      const accent = { yellow: "#eab308", green: "#22c55e", blue: "#3b82f6", pink: "#ec4899", purple: "#a855f7" }[el.color] ?? "#eab308";
      ctx.fillStyle = accent;
      ctx.fillRect(el.x, el.y, 4, el.height);
      const img = el.imageAssetId ? this.imageCache.getBestImage(el.imageAssetId, "md") : null;
      if (img) {
        const h = el.height - 34;
        const s = Math.min((el.width - 4) / img.naturalWidth, h / img.naturalHeight);
        const w = img.naturalWidth * s;
        ctx.drawImage(img, el.x + 4 + (el.width - 4 - w) / 2, el.y, w, img.naturalHeight * s);
      } else {
        ctx.fillStyle = textColor;
        ctx.font = `13.5px Georgia, "Times New Roman", serif`;
        wrap(el.text, el.x + 16, el.y + 12, el.width - 32, 20, Math.max(1, Math.floor((el.height - 64) / 20)));
      }
      ctx.fillStyle = muted;
      ctx.font = `11px Inter, "Segoe UI", system-ui, sans-serif`;
      wrap(`${el.sourceTitle} \u00B7 p. ${el.page}`, el.x + 16, el.y + el.height - 24, el.width - 32, 14, 1);
    } else if (el.type === "note") {
      ctx.fillStyle = textColor;
      ctx.font = `14px Inter, "Segoe UI", system-ui, sans-serif`;
      const plain = el.content
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/[#>*_`~]/g, "")
        .trim();
      wrap(plain || "Empty note", el.x + 14, el.y + 14, el.width - 28, 20, Math.max(1, Math.floor((el.height - 28) / 20)));
    } else {
      const imgId = el.type === "pdf" ? el.assetId : el.type === "link" ? el.thumbnailAssetId : undefined;
      const img = imgId ? this.imageCache.getBestImage(imgId, el.type === "pdf" ? "cover" : "md") : null;
      const mediaH = el.height - footerH;
      if (img && mediaH > 0) {
        const ir = img.naturalWidth / Math.max(1, img.naturalHeight);
        const ar = el.width / mediaH;
        let sw = img.naturalWidth;
        let sh = img.naturalHeight;
        if (ir > ar) sw = sh * ar;
        else sh = sw / ar;
        ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, el.x, el.y, el.width, mediaH);
      } else if (mediaH > 0) {
        ctx.fillStyle = dark ? "#262a33" : "#eef0f4";
        ctx.fillRect(el.x, el.y, el.width, mediaH);
      }
      const title =
        el.type === "pdf"
          ? el.title || el.fileName
          : el.type === "link"
            ? el.title || el.subtitle || el.url
            : el.type === "file"
              ? el.fileName
              : el.type;
      const subtitle =
        el.type === "pdf"
          ? `PDF \u00B7 ${el.pageCount}p`
          : el.type === "link"
            ? el.subtitle ?? ""
            : el.type === "file"
              ? el.mimeType
              : "";
      ctx.fillStyle = textColor;
      ctx.font = `600 13px Inter, "Segoe UI", system-ui, sans-serif`;
      wrap(title, el.x + 12, el.y + el.height - footerH + 8, el.width - 24, 16, 1);
      ctx.fillStyle = muted;
      ctx.font = `11.5px Inter, "Segoe UI", system-ui, sans-serif`;
      wrap(subtitle, el.x + 12, el.y + el.height - footerH + 26, el.width - 24, 14, 1);
    }
    ctx.restore();
  }
}
