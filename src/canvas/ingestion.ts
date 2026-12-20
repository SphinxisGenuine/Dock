import type {
  FileElement,
  ImageElement,
  NoteElement,
  TextElement,
} from "../../shared/canvas";
import { api } from "../lib/api";
import type { Point } from "../lib/geometry";
import { useCanvasStore } from "../store/canvasStore";

export type UrlDropHandler = (
  urls: Array<{ url: string; titleHint?: string }>,
  worldPoint: Point
) => void;
export type PdfDropHandler = (files: File[], worldPoint: Point) => Promise<void>;

let urlHandler: UrlDropHandler | null = null;
let pdfHandler: PdfDropHandler | null = null;

export function registerUrlDropHandler(handler: UrlDropHandler): void {
  urlHandler = handler;
}

export function registerPdfDropHandler(handler: PdfDropHandler): void {
  pdfHandler = handler;
}

export function classifyText(raw: string): "text" | "note" {
  const trimmed = raw.trim();
  if (trimmed.includes("\n") || trimmed.length > 100) return "note";
  return "text";
}

export function computeCascadeOffsets(
  count: number,
  origin: Point,
  itemWidth = 300,
  itemHeight = 200,
  gap = 24
): Point[] {
  if (count <= 0) return [];
  const cols = Math.min(count, 4);
  const points: Point[] = [];
  for (let i = 0; i < count; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    points.push({
      x: origin.x + col * (itemWidth + gap),
      y: origin.y + row * (itemHeight + gap),
    });
  }
  return points;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** idx;
  return `${value >= 10 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

function isPdfFile(file: File): boolean {
  return (
    file.type.toLowerCase() === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  );
}

function isImageFile(file: File): boolean {
  return (
    file.type.toLowerCase().startsWith("image/") ||
    /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(file.name)
  );
}

function fitInitialSize(natW: number, natH: number, maxW = 460): { w: number; h: number } {
  if (natW <= 0 || natH <= 0) return { w: 320, h: 240 };
  const scale = natW > maxW ? maxW / natW : 1;
  return {
    w: Math.max(80, Math.round(natW * scale)),
    h: Math.max(60, Math.round(natH * scale)),
  };
}

function extractUrlsFromText(text: string): Array<{ url: string; titleHint?: string }> {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const results: Array<{ url: string; titleHint?: string }> = [];
  for (const line of lines) {
    if (!/^https?:\/\/\S+$/i.test(line)) return [];
    try {
      const parsed = new URL(line);
      results.push({ url: parsed.href });
    } catch {
      return [];
    }
  }
  return results;
}

function extractUrlsFromHtml(html: string): Array<{ url: string; titleHint?: string }> {
  const re = /<a\s+[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const out: Array<{ url: string; titleHint?: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const url = match[1];
    const titleHint = match[2]?.replace(/<[^>]+>/g, "").trim() || undefined;
    if (url) out.push({ url, titleHint });
  }
  return out;
}

export async function ingestFiles(files: File[], worldPoint: Point): Promise<void> {
  if (files.length === 0) return;

  const pdfFiles = files.filter(isPdfFile);
  const otherFiles = files.filter((f) => !isPdfFile(f));

  if (pdfFiles.length > 0 && pdfHandler) {
    await pdfHandler(pdfFiles, worldPoint);
  }

  const queue = pdfHandler ? otherFiles : files;
  if (queue.length === 0) return;

  const store = useCanvasStore.getState();
  const positions = computeCascadeOffsets(queue.length, worldPoint, 320, 220, 28);

  await Promise.all(
    queue.map(async (file, idx) => {
      const pos = positions[idx] ?? worldPoint;
      const now = new Date().toISOString();

      try {
        const meta = await api.uploadAsset(file, file.name || (isImageFile(file) ? "pasted-image.png" : "file.bin"));
        store.applyOps({ type: "addAsset", asset: meta }, { recordHistory: false });

        if (isImageFile(file)) {
          const sized = fitInitialSize(meta.width ?? 400, meta.height ?? 300);
          const imgEl: ImageElement = {
            id: `img-${crypto.randomUUID().slice(0, 8)}`,
            type: "image",
            x: pos.x,
            y: pos.y,
            width: sized.w,
            height: sized.h,
            opacity: 1,
            assetId: meta.id,
            naturalWidth: meta.width ?? sized.w,
            naturalHeight: meta.height ?? sized.h,
            createdAt: now,
            updatedAt: now,
          };
          store.applyOps({ type: "upsert", element: imgEl });
          if (queue.length === 1) store.select([imgEl.id]);
        } else {
          const fileEl: FileElement = {
            id: `file-${crypto.randomUUID().slice(0, 8)}`,
            type: "file",
            x: pos.x,
            y: pos.y,
            width: 260,
            height: 76,
            opacity: 1,
            assetId: meta.id,
            fileName: meta.originalName,
            mimeType: meta.mimeType,
            sizeBytes: meta.sizeBytes,
            createdAt: now,
            updatedAt: now,
          };
          store.applyOps({ type: "upsert", element: fileEl });
          if (queue.length === 1) store.select([fileEl.id]);
        }
      } catch (err) {
        console.error("Failed to upload dropped/pasted file:", err);
      }
    })
  );
}

function ingestTextOrUrls(text: string, html: string, worldPoint: Point): boolean {
  const store = useCanvasStore.getState();

  // Check URLs first (plain URL list or HTML anchor drop)
  const plainUrls = extractUrlsFromText(text);
  const htmlUrls = plainUrls.length === 0 && html ? extractUrlsFromHtml(html) : [];
  const urls = plainUrls.length > 0 ? plainUrls : htmlUrls;

  if (urls.length > 0 && urlHandler) {
    urlHandler(urls, worldPoint);
    return true;
  }

  const trimmed = text.trim();
  if (!trimmed) return false;

  const now = new Date().toISOString();
  const kind = classifyText(trimmed);

  if (kind === "text") {
    const width = Math.max(120, Math.min(600, Math.round(trimmed.length * 10.5 + 24)));
    const el: TextElement = {
      id: `text-${crypto.randomUUID().slice(0, 8)}`,
      type: "text",
      x: worldPoint.x,
      y: worldPoint.y,
      width,
      height: 36,
      opacity: 1,
      text: trimmed,
      fontSize: 18,
      color: store.style.strokeColor,
      align: "left",
      fontFamily: "sans",
      createdAt: now,
      updatedAt: now,
    };
    store.applyOps({ type: "upsert", element: el });
    store.select([el.id]);
  } else {
    const lines = trimmed.split(/\r?\n/).length;
    const height = Math.max(160, Math.min(520, lines * 24 + 56));
    const el: NoteElement = {
      id: `note-${crypto.randomUUID().slice(0, 8)}`,
      type: "note",
      x: worldPoint.x,
      y: worldPoint.y,
      width: 320,
      height,
      opacity: 1,
      content: trimmed,
      backgroundColor: store.style.noteColor,
      textColor: store.theme === "dark" ? "#f1f3f5" : "#1f2328",
      createdAt: now,
      updatedAt: now,
    };
    store.applyOps({ type: "upsert", element: el });
    store.select([el.id]);
  }
  return true;
}

export function ingestPaste(e: ClipboardEvent, worldPoint: Point): boolean {
  const dt = e.clipboardData;
  if (!dt) return false;

  const files: File[] = [];
  for (let i = 0; i < dt.items.length; i += 1) {
    const item = dt.items[i];
    if (item && item.kind === "file") {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }

  if (files.length > 0) {
    e.preventDefault();
    void ingestFiles(files, worldPoint);
    return true;
  }

  const text = dt.getData("text/plain");
  const html = dt.getData("text/html");
  if (text || html) {
    const handled = ingestTextOrUrls(text, html, worldPoint);
    if (handled) e.preventDefault();
    return handled;
  }
  return false;
}

export function ingestDrop(e: DragEvent, worldPoint: Point): boolean {
  const dt = e.dataTransfer;
  if (!dt) return false;

  const files = Array.from(dt.files ?? []);
  if (files.length > 0) {
    void ingestFiles(files, worldPoint);
    return true;
  }

  const uriList = dt.getData("text/uri-list");
  const plain = dt.getData("text/plain");
  const html = dt.getData("text/html");
  const candidate = uriList
    ? uriList
        .split(/\r?\n/)
        .filter((l) => l && !l.startsWith("#"))
        .join("\n")
    : plain;

  return ingestTextOrUrls(candidate, html, worldPoint);
}
