import { useEffect, useRef } from "react";
import type { CanvasDocument } from "../../shared/canvas";
import { getElementBounds, unionBounds } from "../lib/geometry";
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

export function Minimap({ document, theme, viewportWidth, viewportHeight }: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingRef = useRef(false);
  const transformRef = useRef({ minX: 0, minY: 0, scale: 1 });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = MAP_W * dpr;
    canvas.height = MAP_H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, MAP_W, MAP_H);

    const cam = document.camera;
    const vpRect = {
      x: cam.x,
      y: cam.y,
      width: Math.max(1, viewportWidth / cam.zoom),
      height: Math.max(1, viewportHeight / cam.zoom),
    };

    const elBounds = Object.values(document.elements).map(getElementBounds);
    const total = unionBounds([...elBounds, vpRect]) ?? vpRect;
    const scale = Math.min(
      (MAP_W - PAD * 2) / Math.max(1, total.width),
      (MAP_H - PAD * 2) / Math.max(1, total.height)
    );
    const offsetX = PAD + ((MAP_W - PAD * 2) - total.width * scale) / 2;
    const offsetY = PAD + ((MAP_H - PAD * 2) - total.height * scale) / 2;

    transformRef.current = {
      minX: total.x - offsetX / scale,
      minY: total.y - offsetY / scale,
      scale,
    };

    // Draw element dots/rects
    for (const el of Object.values(document.elements)) {
      const b = getElementBounds(el);
      const x = (b.x - transformRef.current.minX) * scale;
      const y = (b.y - transformRef.current.minY) * scale;
      const w = Math.max(2, b.width * scale);
      const h = Math.max(2, b.height * scale);
      ctx.fillStyle =
        el.type === "pdf"
          ? "#e11d48"
          : el.type === "link"
            ? "#2563eb"
            : el.type === "note"
              ? "#eab308"
              : theme === "dark"
                ? "rgba(255,255,255,0.42)"
                : "rgba(15,23,42,0.34)";
      ctx.fillRect(x, y, w, h);
    }

    // Draw viewport frame
    const vx = (vpRect.x - transformRef.current.minX) * scale;
    const vy = (vpRect.y - transformRef.current.minY) * scale;
    const vw = Math.max(8, vpRect.width * scale);
    const vh = Math.max(6, vpRect.height * scale);

    ctx.fillStyle = "rgba(37, 99, 235, 0.12)";
    ctx.strokeStyle = "#2563eb";
    ctx.lineWidth = 1.5;
    ctx.fillRect(vx, vy, vw, vh);
    ctx.strokeRect(vx, vy, vw, vh);
  }, [document, theme, viewportWidth, viewportHeight]);

  const jumpTo = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const { minX, minY, scale } = transformRef.current;
    const worldX = sx / scale + minX;
    const worldY = sy / scale + minY;
    const cam = useCanvasStore.getState().document?.camera;
    if (!cam) return;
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
