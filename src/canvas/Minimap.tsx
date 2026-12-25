import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Maximize } from "lucide-react";
import type { CanvasDocument, FrameColor } from "../../shared/canvas";
import { getElementBounds, unionBounds, type Rect } from "../lib/geometry";
import { useCanvasStore, type ThemeMode } from "../store/canvasStore";
import { FRAME_COLORS, computeHiddenIds, frameTitleText } from "./frames";

interface MinimapProps {
  document: CanvasDocument;
  theme: ThemeMode;
  viewportWidth: number;
  viewportHeight: number;
  /** Double-clicking a frame in the map zooms to it. */
  onFocusFrame?: (frameId: string) => void;
  onFitAll?: () => void;
}

const MAP_W = 224;
const MAP_H = 148;
const PAD = 12;
const COLLAPSED_KEY = "dock.minimapCollapsed";

interface CachedMapTransform {
  minX: number;
  minY: number;
  scale: number;
}

interface MapItem {
  type: string;
  rect: Rect;
}

interface MapFrame {
  id: string;
  rect: Rect;
  title: string;
  color: FrameColor;
}

/** Softer per-type tints so the map reads as structure, not confetti. */
function itemColor(type: string, theme: ThemeMode): string {
  const dark = theme === "dark";
  switch (type) {
    case "excerpt":
    case "pdf":
      return dark ? "rgba(251,113,133,0.85)" : "rgba(225,29,72,0.7)";
    case "link":
      return dark ? "rgba(96,165,250,0.85)" : "rgba(37,99,235,0.65)";
    case "note":
      return dark ? "rgba(251,191,36,0.85)" : "rgba(217,119,6,0.65)";
    case "image":
      return dark ? "rgba(192,132,252,0.85)" : "rgba(147,51,234,0.6)";
    case "file":
      return dark ? "rgba(34,211,238,0.8)" : "rgba(8,145,178,0.6)";
    case "text":
      return dark ? "rgba(52,211,153,0.8)" : "rgba(5,150,105,0.6)";
    default:
      return dark ? "rgba(255,255,255,0.38)" : "rgba(15,23,42,0.3)";
  }
}

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function Minimap({
  document,
  theme,
  viewportWidth,
  viewportHeight,
  onFocusFrame,
  onFitAll,
}: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{ offsetX: number; offsetY: number } | null>(null);
  const transformRef = useRef<CachedMapTransform>({ minX: 0, minY: 0, scale: 1 });
  const vpScreenRef = useRef<Rect>({ x: 0, y: 0, width: 0, height: 0 });
  const framesRef = useRef<MapFrame[]>([]);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [dragging, setDragging] = useState(false);
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null);
  const boundsCacheRef = useRef<{
    elementsRef: CanvasDocument["elements"] | null;
    items: MapItem[];
    frames: MapFrame[];
    union: Rect | null;
  }>({ elementsRef: null, items: [], frames: [], union: null });

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      // ignore
    }
  }, [collapsed]);

  // Size main & offscreen canvases (DPR-aware) whenever the map is shown
  useEffect(() => {
    if (collapsed) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = MAP_W * dpr;
      canvas.height = MAP_H * dpr;
    }
    const off = window.document.createElement("canvas");
    off.width = MAP_W * dpr;
    off.height = MAP_H * dpr;
    offscreenRef.current = off;
    // Force the layer to rebuild for the fresh canvases
    boundsCacheRef.current.elementsRef = null;
    return () => {
      off.width = 0;
      off.height = 0;
      offscreenRef.current = null;
    };
  }, [collapsed]);

  // Rebuild the element layer only when elements/theme/viewport change; camera moves just recomposite
  useEffect(() => {
    let lastTheme: ThemeMode | null = null;
    const drawMap = () => {
      const cam = useCanvasStore.getState().camera;
      if (zoomLabelRef.current) zoomLabelRef.current.textContent = `${Math.round(cam.zoom * 100)}%`;
      const canvas = canvasRef.current;
      const off = offscreenRef.current;
      if (collapsed || !canvas || !off) return;
      const ctx = canvas.getContext("2d");
      const octx = off.getContext("2d");
      if (!ctx || !octx) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vpRect: Rect = {
        x: cam.x,
        y: cam.y,
        width: Math.max(1, viewportWidth / cam.zoom),
        height: Math.max(1, viewportHeight / cam.zoom),
      };

      const elementsChanged = boundsCacheRef.current.elementsRef !== document.elements;
      if (elementsChanged) {
        const hidden = computeHiddenIds(document.elements);
        const items: MapItem[] = [];
        const frames: MapFrame[] = [];
        for (const id of document.zOrder) {
          const el = document.elements[id];
          if (!el || hidden.has(id)) continue;
          const rect = getElementBounds(el);
          if (el.type === "frame") {
            frames.push({ id, rect, title: frameTitleText(el), color: el.color });
          } else {
            items.push({ type: el.type, rect });
          }
        }
        boundsCacheRef.current = {
          elementsRef: document.elements,
          items,
          frames,
          union: unionBounds([...frames.map((f) => f.rect), ...items.map((i) => i.rect)]),
        };
        framesRef.current = frames;
      }

      const cached = boundsCacheRef.current;
      const total = unionBounds(cached.union ? [cached.union, vpRect] : [vpRect]) ?? vpRect;
      const scale = Math.min(
        (MAP_W - PAD * 2) / Math.max(1, total.width),
        (MAP_H - PAD * 2) / Math.max(1, total.height)
      );
      const offsetX = PAD + (MAP_W - PAD * 2 - total.width * scale) / 2;
      const offsetY = PAD + (MAP_H - PAD * 2 - total.height * scale) / 2;
      const minX = total.x - offsetX / scale;
      const minY = total.y - offsetY / scale;

      const prevT = transformRef.current;
      const transformChanged =
        Math.abs(prevT.minX - minX) > 0.5 ||
        Math.abs(prevT.minY - minY) > 0.5 ||
        Math.abs(prevT.scale - scale) > 1e-5;
      transformRef.current = { minX, minY, scale };
      const themeChanged = lastTheme !== theme;
      lastTheme = theme;

      if (transformChanged || elementsChanged || themeChanged) {
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);
        octx.clearRect(0, 0, MAP_W, MAP_H);
        const toMap = (r: Rect) => ({
          x: (r.x - minX) * scale,
          y: (r.y - minY) * scale,
          w: Math.max(2, r.width * scale),
          h: Math.max(2, r.height * scale),
        });

        // Frames first: tinted sections with their titles
        for (const f of cached.frames) {
          const m = toMap(f.rect);
          const accent = (FRAME_COLORS[f.color] ?? FRAME_COLORS.gray).accent;
          octx.beginPath();
          octx.roundRect(m.x, m.y, m.w, m.h, Math.min(4, m.w / 4, m.h / 4));
          octx.globalAlpha = theme === "dark" ? 0.16 : 0.1;
          octx.fillStyle = accent;
          octx.fill();
          octx.globalAlpha = 0.75;
          octx.strokeStyle = accent;
          octx.lineWidth = 1;
          octx.stroke();
          octx.globalAlpha = 1;
          if (m.w > 34 && m.h > 14) {
            octx.save();
            octx.beginPath();
            octx.rect(m.x, m.y, m.w, m.h);
            octx.clip();
            octx.font = `600 8.5px Inter, "Segoe UI", system-ui, sans-serif`;
            octx.textBaseline = "top";
            octx.fillStyle = theme === "dark" ? "rgba(231,233,238,0.85)" : "rgba(31,35,40,0.78)";
            octx.fillText(f.title, m.x + 3, m.y + 3);
            octx.restore();
          }
        }

        for (const item of cached.items) {
          const m = toMap(item.rect);
          octx.fillStyle = itemColor(item.type, theme);
          octx.beginPath();
          octx.roundRect(m.x, m.y, m.w, m.h, Math.min(1.5, m.w / 2, m.h / 2));
          octx.fill();
        }
      }

      // Composite: element layer, then dim everything outside the viewport
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(off, 0, 0);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const vx = (vpRect.x - minX) * scale;
      const vy = (vpRect.y - minY) * scale;
      const vw = Math.max(10, vpRect.width * scale);
      const vh = Math.max(8, vpRect.height * scale);
      vpScreenRef.current = { x: vx, y: vy, width: vw, height: vh };

      ctx.beginPath();
      ctx.rect(0, 0, MAP_W, MAP_H);
      ctx.roundRect(vx, vy, vw, vh, 4);
      ctx.fillStyle = theme === "dark" ? "rgba(0,0,0,0.38)" : "rgba(15,23,42,0.07)";
      ctx.fill("evenodd");

      ctx.beginPath();
      ctx.roundRect(vx, vy, vw, vh, 4);
      ctx.fillStyle = theme === "dark" ? "rgba(96,165,250,0.08)" : "rgba(37,99,235,0.05)";
      ctx.fill();
      ctx.strokeStyle = theme === "dark" ? "#60a5fa" : "#2563eb";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };

    drawMap();
    // Subscribe imperatively to camera updates without React re-rendering the Minimap
    return useCanvasStore.subscribe((state, prev) => {
      if (state.camera !== prev.camera) drawMap();
    });
  }, [document.elements, document.zOrder, theme, viewportWidth, viewportHeight, collapsed]);

  const mapPoint = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return rect ? { x: clientX - rect.left, y: clientY - rect.top } : { x: 0, y: 0 };
  };

  // Move the camera so the viewport's top-left lands at (map x - offset, map y - offset)
  const moveViewport = (mx: number, my: number, offsetX: number, offsetY: number) => {
    const { minX, minY, scale } = transformRef.current;
    const cam = useCanvasStore.getState().camera;
    useCanvasStore.getState().setCamera({
      x: (mx - offsetX) / scale + minX,
      y: (my - offsetY) / scale + minY,
      zoom: cam.zoom,
    });
  };

  const frameAt = (mx: number, my: number): string | null => {
    const { minX, minY, scale } = transformRef.current;
    const wx = mx / scale + minX;
    const wy = my / scale + minY;
    let best: { id: string; area: number } | null = null;
    for (const f of framesRef.current) {
      const r = f.rect;
      if (wx >= r.x && wx <= r.x + r.width && wy >= r.y && wy <= r.y + r.height) {
        const area = r.width * r.height;
        if (!best || area < best.area) best = { id: f.id, area };
      }
    }
    return best?.id ?? null;
  };

  return (
    <div className={`minimap ${collapsed ? "collapsed" : ""}`}>
      <div className="minimap-header">
        <span className="minimap-label">Overview</span>
        <span ref={zoomLabelRef} className="minimap-zoom" />
        {onFitAll && (
          <button className="minimap-btn" onClick={onFitAll} title="Fit everything (Shift+1)" aria-label="Fit everything">
            <Maximize size={12} />
          </button>
        )}
        <button
          className="minimap-btn"
          onClick={() => setCollapsed((v) => !v)}
          title={collapsed ? "Show overview" : "Hide overview"}
          aria-label={collapsed ? "Show overview" : "Hide overview"}
        >
          {collapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>
      {!collapsed && (
        <canvas
          ref={canvasRef}
          className="minimap-canvas"
          style={{ cursor: dragging ? "grabbing" : "grab" }}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            const p = mapPoint(e.clientX, e.clientY);
            const vp = vpScreenRef.current;
            const inside = p.x >= vp.x && p.x <= vp.x + vp.width && p.y >= vp.y && p.y <= vp.y + vp.height;
            // Grab the viewport where it was pressed; clicking elsewhere centres it there first
            const offset = inside
              ? { offsetX: p.x - vp.x, offsetY: p.y - vp.y }
              : { offsetX: vp.width / 2, offsetY: vp.height / 2 };
            dragRef.current = offset;
            setDragging(true);
            if (!inside) moveViewport(p.x, p.y, offset.offsetX, offset.offsetY);
          }}
          onPointerMove={(e) => {
            const d = dragRef.current;
            if (!d) return;
            e.stopPropagation();
            const p = mapPoint(e.clientX, e.clientY);
            moveViewport(p.x, p.y, d.offsetX, d.offsetY);
          }}
          onPointerUp={(e) => {
            dragRef.current = null;
            setDragging(false);
            if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragging(false);
          }}
          onDoubleClick={(e) => {
            if (!onFocusFrame) return;
            const p = mapPoint(e.clientX, e.clientY);
            const id = frameAt(p.x, p.y);
            if (id) onFocusFrame(id);
          }}
        />
      )}
    </div>
  );
}
