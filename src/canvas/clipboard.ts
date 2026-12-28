import type { CanvasElement } from "../../shared/canvas";
import { assetUrl } from "../lib/api";
import { getElementBounds, unionBounds, type Point, type Rect } from "../lib/geometry";
import { useCanvasStore, type CanvasOp } from "../store/canvasStore";

/**
 * Copy, cut and paste of board items.
 *
 * A copy puts three things on the system clipboard:
 * - the items themselves (JSON inside a marked HTML element), so pasting back into Dock recreates them;
 * - plain text other apps understand: link URLs, text and note content, file names;
 * - for a single image, the picture itself as PNG, so it pastes into chat apps, docs and editors.
 */

const MARKER_ATTR = "data-dock-clipboard";
const PASTE_OFFSET = 24;

interface ClipboardPayload {
  v: 1;
  /** Folder the items came from: their image/file assets only exist there. */
  folder: string;
  elements: CanvasElement[];
}

/** Selected items plus the contents of any selected frame, in z-order. */
function collectSelection(): CanvasElement[] {
  const { document: doc, selectedIds } = useCanvasStore.getState();
  if (!doc || selectedIds.length === 0) return [];
  const ids = new Set(selectedIds);
  const frames = new Set(selectedIds.filter((id) => doc.elements[id]?.type === "frame"));
  if (frames.size > 0) {
    for (const el of Object.values(doc.elements)) {
      if (el.frameId && frames.has(el.frameId)) ids.add(el.id);
    }
  }
  return doc.zOrder.filter((id) => ids.has(id)).map((id) => doc.elements[id]!).filter(Boolean);
}

/**
 * Clone elements with fresh ids, shifted by (dx, dy). Frame membership and connector bindings
 * between cloned items follow the clones; links to items outside the set are dropped.
 */
export function cloneElements(
  source: CanvasElement[],
  dx: number,
  dy: number
): { ops: CanvasOp[]; idMap: Map<string, string> } {
  const now = new Date().toISOString();
  const idMap = new Map<string, string>();
  for (const el of source) idMap.set(el.id, `${el.type}-${crypto.randomUUID().slice(0, 8)}`);
  const ops: CanvasOp[] = [];
  for (const el of source) {
    const cloned = {
      ...structuredClone(el),
      id: idMap.get(el.id)!,
      x: el.x + dx,
      y: el.y + dy,
      createdAt: now,
      updatedAt: now,
    } as CanvasElement;
    cloned.frameId = el.frameId ? idMap.get(el.frameId) : undefined;
    if (cloned.type === "connector") {
      const start = cloned.startBinding && idMap.get(cloned.startBinding.elementId);
      const end = cloned.endBinding && idMap.get(cloned.endBinding.elementId);
      cloned.startBinding = start && cloned.startBinding ? { ...cloned.startBinding, elementId: start } : undefined;
      cloned.endBinding = end && cloned.endBinding ? { ...cloned.endBinding, elementId: end } : undefined;
    }
    ops.push({ type: "upsert", element: cloned });
  }
  return { ops, idMap };
}

function plainTextOf(el: CanvasElement): string | null {
  switch (el.type) {
    case "link":
      return el.url;
    case "text":
      return el.text;
    case "note":
      return el.content;
    case "excerpt":
      return el.text || null;
    case "pdf":
      return el.title || el.fileName;
    case "file":
      return el.fileName;
    case "frame":
      return el.title || null;
    default:
      return null;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function htmlOf(el: CanvasElement): string | null {
  if (el.type === "image") return `<img src="${escapeHtml(assetUrl(el.assetId))}" alt="">`;
  if (el.type === "link") return `<a href="${escapeHtml(el.url)}">${escapeHtml(el.title || el.url)}</a>`;
  const text = plainTextOf(el);
  return text ? `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>` : null;
}

function encodePayload(payload: ClipboardPayload): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function decodePayload(b64: string): ClipboardPayload | null {
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as ClipboardPayload;
    return parsed?.v === 1 && Array.isArray(parsed.elements) ? parsed : null;
  } catch {
    return null;
  }
}

async function imageAsPng(assetId: string): Promise<Blob> {
  const res = await fetch(assetUrl(assetId));
  if (!res.ok) throw new Error(`Image fetch failed (${res.status})`);
  const blob = await res.blob();
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encode failed"))), "image/png")
  );
}

/**
 * Handle a `copy`/`cut` event for the board selection. Returns false (and leaves the event alone)
 * when nothing on the board is selected.
 */
export function copySelectionToClipboard(e: ClipboardEvent, cut: boolean): boolean {
  const elements = collectSelection();
  if (elements.length === 0 || !e.clipboardData) return false;
  const store = useCanvasStore.getState();

  const text = elements.map(plainTextOf).filter((t): t is string => Boolean(t)).join("\n\n");
  const payload = encodePayload({ v: 1, folder: store.folderPath, elements });
  const html =
    `<span ${MARKER_ATTR}="${payload}"></span>` +
    elements.map(htmlOf).filter(Boolean).join("\n");

  e.preventDefault();
  e.clipboardData.setData("text/plain", text);
  e.clipboardData.setData("text/html", html);

  // A single picture also goes on the clipboard as an image, for pasting into other apps
  const images = elements.filter((el) => el.type === "image");
  if (images.length === 1 && navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    const items: Record<string, Promise<Blob>> = {
      "image/png": imageAsPng(images[0]!.assetId),
      "text/html": Promise.resolve(new Blob([html], { type: "text/html" })),
    };
    if (text) items["text/plain"] = Promise.resolve(new Blob([text], { type: "text/plain" }));
    // If this fails (e.g. an SVG), the text/HTML copy above is still on the clipboard
    navigator.clipboard.write([new ClipboardItem(items)]).catch((err) => {
      console.warn("Could not copy the image itself:", err);
      void navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]).catch(() => undefined);
    });
  }

  if (cut) {
    store.applyOps({ type: "delete", ids: elements.map((el) => el.id) });
  }
  return true;
}

let lastPaste: { key: string; count: number } | null = null;

/**
 * Paste board items copied from Dock. Returns false when the clipboard holds no Dock items
 * (or items from another folder, whose pictures and files would be missing here).
 */
export function pasteBoardItems(html: string, viewport: Rect): boolean {
  const match = html.match(new RegExp(`${MARKER_ATTR}="([A-Za-z0-9+/=]+)"`));
  if (!match?.[1]) return false;
  const payload = decodePayload(match[1]);
  const store = useCanvasStore.getState();
  if (!payload || !store.document) return false;
  if (payload.folder.toLowerCase() !== store.folderPath.toLowerCase()) return false;

  const bounds = unionBounds(payload.elements.map(getElementBounds));
  if (!bounds) return false;

  // Paste just offset from the originals while they're on screen (again and again, a step further);
  // otherwise put the group in the middle of the view.
  const visible =
    bounds.x < viewport.x + viewport.width &&
    bounds.x + bounds.width > viewport.x &&
    bounds.y < viewport.y + viewport.height &&
    bounds.y + bounds.height > viewport.y;
  let delta: Point;
  if (visible) {
    const key = match[1].slice(0, 64) + match[1].length;
    lastPaste = lastPaste?.key === key ? { key, count: lastPaste.count + 1 } : { key, count: 1 };
    delta = { x: PASTE_OFFSET * lastPaste.count, y: PASTE_OFFSET * lastPaste.count };
  } else {
    lastPaste = null;
    delta = {
      x: viewport.x + viewport.width / 2 - (bounds.x + bounds.width / 2),
      y: viewport.y + viewport.height / 2 - (bounds.y + bounds.height / 2),
    };
  }

  const { ops, idMap } = cloneElements(payload.elements, delta.x, delta.y);
  store.applyOps(ops);
  store.select([...idMap.values()].filter((id) => useCanvasStore.getState().document?.elements[id]));
  return true;
}
