import type { CameraState, CanvasDocument, CanvasElement } from "../../shared/canvas";
import {
  getElementBounds,
  getResizeHandles,
  handleCursor,
  hitTestElement,
  hitTestHandle,
  normalizeRect,
  rectsIntersect,
  resizeRect,
  screenToWorld,
  unionBounds,
  worldToScreen,
  zoomAroundPoint,
  type HandleId,
  type Point,
  type Rect,
} from "../lib/geometry";
import { useCanvasStore, type ThemeMode, type ToolId } from "../store/canvasStore";
import { SpatialIndex } from "./spatialIndex";

export interface CanvasSnapshot {
  document: CanvasDocument;
  selectedIds: string[];
  theme: ThemeMode;
  activeTool: ToolId;
  editingId: string | null;
}

type InteractionState =
  | { mode: "idle" }
  | { mode: "pan"; startScreen: Point; startCamera: CameraState }
  | { mode: "marquee"; startWorld: Point; currentWorld: Point; additive: boolean; baseSelection: string[] }
  | { mode: "move"; startWorld: Point; initialRects: Map<string, { x: number; y: number }>; coalesceKey: string }
  | {
      mode: "resize";
      id: string;
      handle: HandleId;
      startWorld: Point;
      startRect: Rect;
      lockAspect: boolean;
      coalesceKey: string;
    };

const OVERSCAN_PX = 240;

export class CanvasEngine {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private width = 1;
  private height = 1;
  private dpr = 1;
  private rafId: number | null = null;

  private readonly spatialIndex = new SpatialIndex();
  private snapshot: CanvasSnapshot | null = null;
  private visibleIds: string[] = [];
  private visibleKey = "";
  private interaction: InteractionState = { mode: "idle" };
  private spaceHeld = false;
  private highlightId: string | null = null;
  private highlightUntil = 0;

  private onVisibleChange: ((ids: string[]) => void) | null = null;
  private lastViewportKey = "";

  // Extension hooks populated by later slices (T-06, T-07, T-08, T-09)
  renderElementHook:
    | ((ctx: CanvasRenderingContext2D, el: CanvasElement, theme: ThemeMode, zoom: number) => boolean)
    | null = null;

  mount(canvasEl: HTMLCanvasElement, onVisibleChange?: (ids: string[]) => void): void {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.onVisibleChange = onVisibleChange ?? null;

    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    if (canvasEl.parentElement) {
      this.resizeObserver.observe(canvasEl.parentElement);
    }

    canvasEl.addEventListener("pointerdown", this.handlePointerDown);
    window.addEventListener("pointermove", this.handlePointerMove);
    window.addEventListener("pointerup", this.handlePointerUp);
    canvasEl.addEventListener("wheel", this.handleWheel, { passive: false });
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

    if (this.canvas) {
      this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
      this.canvas.removeEventListener("wheel", this.handleWheel);
    }
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    this.canvas = null;
    this.ctx = null;
  }

  sync(snapshot: CanvasSnapshot): void {
    const prevElements = this.snapshot?.document.elements;
    this.snapshot = snapshot;
    if (prevElements !== snapshot.document.elements) {
      this.spatialIndex.sync(snapshot.document.elements);
    }
    this.updateVisibleIds();
    this.scheduleRender();
  }

  getVisibleIds(): string[] {
    return this.visibleIds;
  }

  worldToScreen(pt: Point): Point {
    const cam = this.snapshot?.document.camera ?? { x: 0, y: 0, zoom: 1 };
    return worldToScreen(pt, cam);
  }

  screenToWorld(pt: Point): Point {
    const cam = this.snapshot?.document.camera ?? { x: 0, y: 0, zoom: 1 };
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

  requestRender(): void {
    this.scheduleRender();
  }

  private resize(): void {
    if (!this.canvas || !this.canvas.parentElement) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.updateVisibleIds();
    this.scheduleRender();
  }

  private getViewportWorldRect(overscanPx = OVERSCAN_PX): Rect {
    const cam = this.snapshot?.document.camera ?? { x: 0, y: 0, zoom: 1 };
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
    const queried = new Set(this.spatialIndex.queryRect(vp));
    // Preserve z-order
    const ordered = this.snapshot.document.zOrder.filter((id) => queried.has(id));
    const key = ordered.join(",");
    if (key !== this.visibleKey) {
      this.visibleKey = key;
      this.visibleIds = ordered;
      this.onVisibleChange?.(ordered);
    }
    const vpKey = `${Math.round(vp.x)},${Math.round(vp.y)},${this.snapshot.document.camera.zoom.toFixed(3)}`;
    if (vpKey !== this.lastViewportKey) {
      this.lastViewportKey = vpKey;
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

    const { document: doc, theme, selectedIds } = snap;
    const cam = doc.camera;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    // Background fill
    ctx.fillStyle = theme === "dark" ? "#141518" : "#f7f8fa";
    ctx.fillRect(0, 0, this.width, this.height);

    // Subtle fading dot grid
    if (doc.preferences.showGrid) {
      this.drawDotGrid(ctx, cam, theme);
    }

    // World space transform
    ctx.save();
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);

    // Draw visible elements in z-order
    for (const id of this.visibleIds) {
      const el = doc.elements[id];
      if (!el) continue;
      if (this.renderElementHook && this.renderElementHook(ctx, el, theme, cam.zoom)) {
        continue;
      }
      this.drawFallbackElement(ctx, el, theme);
    }

    // Selection outlines & resize handles
    const selectedSet = new Set(selectedIds);
    const selectedBounds: Rect[] = [];
    for (const id of selectedSet) {
      const el = doc.elements[id];
      if (!el) continue;
      selectedBounds.push(getElementBounds(el));
    }

    if (selectedBounds.length === 1) {
      const onlyId = selectedIds[0]!;
      const onlyEl = doc.elements[onlyId];
      const r = selectedBounds[0]!;
      this.drawSelectionBox(ctx, r, cam.zoom, onlyEl?.type !== "stroke");
    } else if (selectedBounds.length > 1) {
      for (const r of selectedBounds) {
        ctx.save();
        ctx.strokeStyle = theme === "dark" ? "rgba(96,165,250,0.65)" : "rgba(37,99,235,0.55)";
        ctx.lineWidth = 1.2 / cam.zoom;
        ctx.strokeRect(r.x, r.y, r.width, r.height);
        ctx.restore();
      }
      const union = unionBounds(selectedBounds);
      if (union) this.drawSelectionBox(ctx, union, cam.zoom, false);
    }

    // Brief focus highlight pulse (for Ctrl+K jump)
    if (this.highlightId) {
      const remaining = this.highlightUntil - performance.now();
      const target = doc.elements[this.highlightId];
      if (remaining > 0 && target) {
        const b = getElementBounds(target);
        const alpha = Math.min(1, remaining / 400);
        const pad = 10 / cam.zoom;
        ctx.save();
        ctx.strokeStyle = `rgba(37, 99, 235, ${alpha * 0.9})`;
        ctx.lineWidth = 3 / cam.zoom;
        ctx.beginPath();
        ctx.roundRect(b.x - pad, b.y - pad, b.width + pad * 2, b.height + pad * 2, 12 / cam.zoom);
        ctx.stroke();
        ctx.restore();
        this.scheduleRender();
      } else {
        this.highlightId = null;
      }
    }

    // Marquee selection box
    if (this.interaction.mode === "marquee") {
      const mr = normalizeRect(this.interaction.startWorld, this.interaction.currentWorld);
      ctx.save();
      ctx.fillStyle = "rgba(37, 99, 235, 0.1)";
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.2 / cam.zoom;
      ctx.fillRect(mr.x, mr.y, mr.width, mr.height);
      ctx.strokeRect(mr.x, mr.y, mr.width, mr.height);
      ctx.restore();
    }

    ctx.restore();
  }

  private drawDotGrid(ctx: CanvasRenderingContext2D, cam: CameraState, theme: ThemeMode): void {
    const baseSpacing = 28;
    const screenSpacing = baseSpacing * cam.zoom;
    if (screenSpacing < 8) return;

    const fade = Math.min(1, Math.max(0, (screenSpacing - 8) / 14));
    const alpha = (theme === "dark" ? 0.16 : 0.18) * fade;
    ctx.fillStyle = theme === "dark" ? `rgba(255,255,255,${alpha})` : `rgba(15,23,42,${alpha})`;

    const radius = Math.min(1.8, Math.max(0.9, 1.2 * cam.zoom));
    const startX = Math.floor(cam.x / baseSpacing) * baseSpacing;
    const startY = Math.floor(cam.y / baseSpacing) * baseSpacing;
    const endX = cam.x + this.width / cam.zoom + baseSpacing;
    const endY = cam.y + this.height / cam.zoom + baseSpacing;

    for (let wx = startX; wx <= endX; wx += baseSpacing) {
      const sx = (wx - cam.x) * cam.zoom;
      for (let wy = startY; wy <= endY; wy += baseSpacing) {
        const sy = (wy - cam.y) * cam.zoom;
        ctx.fillRect(sx - radius / 2, sy - radius / 2, radius, radius);
      }
    }
  }

  private drawSelectionBox(
    ctx: CanvasRenderingContext2D,
    r: Rect,
    zoom: number,
    showHandles: boolean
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
    ctx.globalAlpha = el.opacity;
    ctx.fillStyle = theme === "dark" ? "#22252e" : "#ffffff";
    ctx.strokeStyle = theme === "dark" ? "rgba(255,255,255,0.18)" : "rgba(15,23,42,0.18)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.width, b.height, 8);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  private localPoint(e: PointerEvent | WheelEvent): Point {
    if (!this.canvas) return { x: 0, y: 0 };
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private topHitElement(worldPt: Point): CanvasElement | null {
    const snap = this.snapshot;
    if (!snap) return null;
    const candidates = new Set(this.spatialIndex.queryPoint(worldPt, 10 / snap.document.camera.zoom));
    const { zOrder, elements } = snap.document;
    for (let i = zOrder.length - 1; i >= 0; i -= 1) {
      const id = zOrder[i]!;
      if (!candidates.has(id)) continue;
      const el = elements[id];
      if (!el) continue;
      if (hitTestElement(worldPt, el, snap.document.camera.zoom)) {
        return el;
      }
    }
    return null;
  }

  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
  }

  private handlePointerDown = (e: PointerEvent): void => {
    const snap = this.snapshot;
    if (!snap || !this.canvas) return;

    const screenPt = this.localPoint(e);
    const worldPt = screenToWorld(screenPt, snap.document.camera);

    // Middle-mouse, space-hold, or hand tool => pan
    if (e.button === 1 || this.spaceHeld || snap.activeTool === "hand") {
      e.preventDefault();
      this.interaction = {
        mode: "pan",
        startScreen: screenPt,
        startCamera: { ...snap.document.camera },
      };
      this.canvas.style.cursor = "grabbing";
      return;
    }

    if (e.button !== 0) return;
    if (snap.activeTool !== "select") return;

    // Check resize handles on single selection first
    if (snap.selectedIds.length === 1) {
      const selEl = snap.document.elements[snap.selectedIds[0]!];
      if (selEl && selEl.type !== "stroke") {
        const b = getElementBounds(selEl);
        const pad = 4 / snap.document.camera.zoom;
        const padded = { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 };
        const handle = hitTestHandle(worldPt, padded, snap.document.camera.zoom);
        if (handle) {
          this.interaction = {
            mode: "resize",
            id: selEl.id,
            handle,
            startWorld: worldPt,
            startRect: b,
            lockAspect: selEl.type === "image" || e.shiftKey,
            coalesceKey: `resize-${selEl.id}-${Date.now()}`,
          };
          return;
        }
      }
    }

    const hit = this.topHitElement(worldPt);
    const store = useCanvasStore.getState();

    if (hit) {
      let nextSelected: string[];
      if (e.shiftKey) {
        nextSelected = snap.selectedIds.includes(hit.id)
          ? snap.selectedIds.filter((id) => id !== hit.id)
          : [...snap.selectedIds, hit.id];
      } else {
        nextSelected = snap.selectedIds.includes(hit.id) ? snap.selectedIds : [hit.id];
      }
      store.select(nextSelected);

      const initialRects = new Map<string, { x: number; y: number }>();
      for (const id of nextSelected) {
        const el = snap.document.elements[id];
        if (el) initialRects.set(id, { x: el.x, y: el.y });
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
    const worldPt = screenToWorld(screenPt, snap.document.camera);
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

    if (this.interaction.mode === "move") {
      const dx = worldPt.x - this.interaction.startWorld.x;
      const dy = worldPt.y - this.interaction.startWorld.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      const ops = Array.from(this.interaction.initialRects.entries()).map(([id, origin]) => ({
        type: "patch" as const,
        id,
        patch: { x: origin.x + dx, y: origin.y + dy },
      }));
      store.applyOps(ops, { coalesceKey: this.interaction.coalesceKey });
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
      store.applyOps(
        {
          type: "patch",
          id: this.interaction.id,
          patch: { x: next.x, y: next.y, width: next.width, height: next.height },
        },
        { coalesceKey: this.interaction.coalesceKey }
      );
      return;
    }

    if (this.interaction.mode === "marquee") {
      this.interaction.currentWorld = worldPt;
      const mr = normalizeRect(this.interaction.startWorld, worldPt);
      const hits = this.spatialIndex.queryRect(mr).filter((id) => {
        const el = snap.document.elements[id];
        return el ? rectsIntersect(mr, getElementBounds(el)) : false;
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
        if (selEl && selEl.type !== "stroke") {
          const b = getElementBounds(selEl);
          const pad = 4 / snap.document.camera.zoom;
          const handle = hitTestHandle(
            worldPt,
            { x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 },
            snap.document.camera.zoom
          );
          if (handle) {
            this.canvas.style.cursor = handleCursor(handle);
            return;
          }
        }
      }
      this.canvas.style.cursor = this.topHitElement(worldPt) ? "move" : "default";
    } else {
      this.canvas.style.cursor = "crosshair";
    }
  };

  private handlePointerUp = (): void => {
    if (this.interaction.mode === "idle") return;
    this.interaction = { mode: "idle" };
    if (this.canvas) {
      this.canvas.style.cursor = this.spaceHeld ? "grab" : "default";
    }
    this.scheduleRender();
  };

  private handleWheel = (e: WheelEvent): void => {
    const snap = this.snapshot;
    if (!snap) return;
    e.preventDefault();
    const screenPt = this.localPoint(e);
    const cam = snap.document.camera;
    const store = useCanvasStore.getState();

    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * 0.0022);
      store.setCamera(zoomAroundPoint(cam, screenPt, cam.zoom * factor));
    } else {
      store.setCamera({
        x: cam.x + e.deltaX / cam.zoom,
        y: cam.y + e.deltaY / cam.zoom,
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
    if ((e.key === "Delete" || e.key === "Backspace") && snap.selectedIds.length > 0) {
      e.preventDefault();
      store.applyOps({ type: "delete", ids: [...snap.selectedIds] });
      return;
    }
    if (e.key === "Escape") {
      store.select([]);
      store.setEditingId(null);
      store.setTool("select");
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
      store.bringToFront(snap.selectedIds);
      return;
    }
    if (e.key === "[" && snap.selectedIds.length > 0) {
      store.sendToBack(snap.selectedIds);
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
      };
      const mapped = toolMap[key];
      if (mapped) {
        store.setTool(mapped);
      }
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
    const now = new Date().toISOString();
    const ops = [];
    const newIds: string[] = [];

    for (const id of snap.selectedIds) {
      const el = snap.document.elements[id];
      if (!el) continue;
      const newId = `${el.type}-${crypto.randomUUID().slice(0, 8)}`;
      const cloned: CanvasElement = {
        ...structuredClone(el),
        id: newId,
        x: el.x + 28,
        y: el.y + 28,
        createdAt: now,
        updatedAt: now,
      };
      ops.push({ type: "upsert" as const, element: cloned });
      newIds.push(newId);
    }

    if (ops.length > 0) {
      const store = useCanvasStore.getState();
      store.applyOps(ops);
      store.select(newIds);
    }
  }
}
