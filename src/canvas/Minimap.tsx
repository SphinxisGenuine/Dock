import { useEffect, useRef } from "react";
import type { CanvasDocument } from "../../shared/canvas";
import { getElementBounds, unionBounds, type Rect } from "../lib/geometry";
import { useCanvasStore, type ThemeMode } from "../store/canvasStore";

interface MinimapProps {
  document: CanvasDocument;
  theme: ThemeMode;
  viewportWidth: number;
  viewportHeight: number;
}

const MAP_W = 192;
const MAP_H = 128;
const PAD = 10;

interface CachedMapTransform {
  minX: number;
  minY: number;
  scale: number;
}

export function Minimap({ document, theme, viewportWidth, viewportHeight }: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);
  const transformRef = useRef<CachedMapTransform>({ minX: 0, minY: 0, scale: 1 });
  const boundsCacheRef = useRef<{
    elementsRef: CanvasDocument["elements"] | null;
    theme: ThemeMode | null;
    list: Array<{ type: string; rect: Rect }>;
    union: Rect | null;
  }>({
    elementsRef: null,
    theme: null,
    list: [],
    union: null,
  });

  // Size main & offscreen canvases once on mount (DPR-aware)
  useEffect(() => {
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
  }, []);

  // Re-render offscreen elements bitmap only when elements/theme/viewport size change (NOT on camera pan/zoom)
  useEffect(() => {
    const drawFrame = () => {
      const canvas = canvasRef.current;
      const off = offscreenRef.current;
      if (!canvas || !off) return;
      const ctx = canvas.getContext("2d");
      const octx = off.getContext("2d");
      if (!ctx || !octx) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cam = useCanvasStore.getState().camera;
      const vpRect: Rect = {
        x: cam.x,
        y: cam.y,
        width: Math.max(1, viewportWidth / cam.zoom),
        height: Math.max(1, viewportHeight / cam.zoom),
      };

      // Cache element bounds in a single pass when elements object changes
      const elementsChanged = boundsCacheRef.current.elementsRef !== document.elements;
      const themeChanged = boundsCacheRef.current.theme !== theme;
      if (elementsChanged) {
        const list = Object.values(document.elements).map((el) => ({
          type: el.type,
          rect: getElementBounds(el),
        }));
        boundsCacheRef.current = {
          elementsRef: document.elements,
          theme,
          list,
          union: unionBounds(list.map((i) => i.rect)),
        };
      } else if (themeChanged) {
        boundsCacheRef.current.theme = theme;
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

      // Rebuild offscreen elements layer only when transform, elements, or theme changed
      if (transformChanged || elementsChanged || themeChanged) {
        octx.setTransform(dpr, 0, 0, dpr, 0, 0);
        octx.clearRect(0, 0, MAP_W, MAP_H);
        for (const item of cached.list) {
          const b = item.rect;
          octx.fillStyle =
            item.type === "pdf"
              ? "#e11d48"
              : item.type === "link"
                ? "#3b82f6"
                : item.type === "note"
                  ? "#f59e0b"
                  : item.type === "text"
                    ? "#10b981"
                    : item.type === "image"
                      ? "#a855f7"
                      : item.type === "file"
                        ? "#06b6d4"
                        : theme === "dark"
                          ? "rgba(255,255,255,0.42)"
                          : "rgba(15,23,42,0.34)";
          octx.fillRect(
            (b.x - minX) * scale,
            (b.y - minY) * scale,
            Math.max(2, b.width * scale),
            Math.max(2, b.height * scale)
          );
        }
      }

      // Fast composite: blit offscreen elements + draw viewport frame
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(off, 0, 0);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const vx = (vpRect.x - minX) * scale;
      const vy = (vpRect.y - minY) * scale;
      const vw = Math.max(8, vpRect.width * scale);
      const vh = Math.max(6, vpRect.height * scale);
      ctx.fillStyle = "rgba(37, 99, 235, 0.12)";
      ctx.strokeStyle = "#2563eb";
      ctx.lineWidth = 1.5;
      ctx.fillRect(vx, vy, vw, vh);
      ctx.strokeRect(vx, vy, vw, vh);
    };

    drawFrame();

    // Subscribe imperatively to camera updates without React re-rendering Minimap
    return useCanvasStore.subscribe((state, prev) => {
      if (state.camera !== prev.camera) drawFrame();
    });
  }, [document.elements, theme, viewportWidth, viewportHeight]);

  const jumpTo = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const { minX, minY, scale } = transformRef.current;
    const worldX = sx / scale + minX;
    const worldY = sy / scale + minY;
    const cam = useCanvasStore.getState().camera;
    useCanvasStore.getState().setCamera({
      x: worldX - viewportWidth / (2 * cam.zoom),
      y: worldY - viewportHeight / (2 * cam.zoom),
      zoom: cam.zoom,
    });
  };

  return (
    <div
      style={{
        position: "absolute",
        bottom: 16,
        right: 16,
        width: MAP_W,
        height: MAP_H,
        borderRadius: 10,
        background: "var(--bg-surface)",
        backdropFilter: "blur(10px)",
        boxShadow: "var(--shadow-md)",
        overflow: "hidden",
        zIndex: 25,
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: MAP_W, height: MAP_H, display: "block", cursor: "pointer" }}
        onPointerDown={(e) => {
          e.stopPropagation();
          draggingRef.current = true;
          jumpTo(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          e.stopPropagation();
          jumpTo(e.clientX, e.clientY);
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerLeave={() => {
          draggingRef.current = false;
        }}
      />
    </div>
  );
}
