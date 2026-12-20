import crypto from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import sharp from "sharp";
import type { AssetMeta } from "../shared/canvas";
import { WorkspaceError, type WorkspaceManager } from "./workspace";

export type ThumbnailSize = "sm" | "md" | "cover";

const ASSET_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const SAFE_EXT_RE = /^\.[a-z0-9]{1,10}$/;

const THUMB_WIDTHS: Record<"sm" | "md", number> = {
  sm: 320,
  md: 1024,
};

const COVER_MAX_WIDTH = 640;
const MAX_INPUT_PIXELS = 40_000_000; // 40MP cap against decompression bombs

const RASTER_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".tif", ".tiff"]);
const INLINE_SAFE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".tif", ".tiff", ".pdf"]);

const MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/x-markdown": ".md",
  "text/csv": ".csv",
  "application/json": ".json",
  "application/zip": ".zip",
};

const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".mdx": "text/markdown; charset=utf-8",
  ".readme": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".zip": "application/zip",
};

export interface SaveAssetInput {
  data: Buffer;
  originalName: string;
  mimeType: string;
}

export interface StreamedAsset {
  status: 200 | 206;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array>;
}

export function assertValidAssetId(id: string): string {
  if (typeof id !== "string" || !ASSET_ID_RE.test(id)) {
    throw new WorkspaceError("Invalid asset ID", 400, "INVALID_ASSET_ID");
  }
  return id;
}

function resolveContained(baseDir: string, fileName: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new WorkspaceError("Invalid asset path", 400, "PATH_TRAVERSAL");
  }
  return resolvedTarget;
}

function pickExtension(originalName: string, mimeType: string): string {
  const cleanMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const rawExt = path.extname(originalName).toLowerCase();
  if (SAFE_EXT_RE.test(rawExt)) {
    return rawExt === ".jpeg" ? ".jpg" : rawExt;
  }
  return MIME_TO_EXT[cleanMime] ?? ".bin";
}

function inferMimeType(ext: string): string {
  return EXT_TO_MIME[ext.toLowerCase()] ?? "application/octet-stream";
}

async function verifyRealContained(baseDir: string, targetPath: string): Promise<string> {
  const realBase = await fs.realpath(baseDir);
  const realTarget = await fs.realpath(targetPath);
  const rel = path.relative(realBase, realTarget);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new WorkspaceError("Invalid asset path", 400, "PATH_TRAVERSAL");
  }
  return realTarget;
}

async function atomicWriteBinary(targetPath: string, data: Buffer): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
  );
  const handle = await fs.open(tmpPath, "w");
  try {
    await handle.writeFile(data);
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => undefined);
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
  await handle.close();
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

function parseRangeHeader(
  rangeHeader: string,
  totalSize: number
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) return null;
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return null;

  if (!startStr && endStr) {
    // Suffix byte range: last N bytes
    const suffix = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    const start = Math.max(0, totalSize - suffix);
    return { start, end: totalSize - 1 };
  }

  const start = Number.parseInt(startStr!, 10);
  const end = endStr ? Number.parseInt(endStr, 10) : totalSize - 1;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return null;
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

export class AssetStore {
  private cachedAssetsDir: string | null = null;
  private readonly fileIndex = new Map<string, string>();

  constructor(private readonly workspace: WorkspaceManager) {}

  private ensureIndexFor(assetsDir: string): void {
    if (this.cachedAssetsDir !== assetsDir) {
      this.cachedAssetsDir = assetsDir;
      this.fileIndex.clear();
    }
  }

  private async findAssetFile(id: string): Promise<{ fileName: string; fullPath: string; ext: string }> {
    const safeId = assertValidAssetId(id);
    const ws = this.workspace.getActiveWorkspace();
    this.ensureIndexFor(ws.assetsDir);

    let match = this.fileIndex.get(safeId);
    if (match) {
      const candidatePath = resolveContained(ws.assetsDir, match);
      try {
        const realPath = await verifyRealContained(ws.assetsDir, candidatePath);
        return { fileName: match, fullPath: realPath, ext: path.extname(match).toLowerCase() };
      } catch (err) {
        if (err instanceof WorkspaceError && err.code === "PATH_TRAVERSAL") throw err;
        this.fileIndex.delete(safeId);
        match = undefined;
      }
    }

    const entries = await fs.readdir(ws.assetsDir);
    const prefix = `${safeId}.`;
    match = entries.find((name) => name.startsWith(prefix) && !name.endsWith(".tmp"));
    if (!match) {
      throw new WorkspaceError("Asset not found", 404, "ASSET_NOT_FOUND");
    }
    this.fileIndex.set(safeId, match);
    const candidatePath = resolveContained(ws.assetsDir, match);
    const realPath = await verifyRealContained(ws.assetsDir, candidatePath);
    return { fileName: match, fullPath: realPath, ext: path.extname(match).toLowerCase() };
  }

  private async generateThumb(
    sourcePath: string,
    id: string,
    size: "sm" | "md"
  ): Promise<string> {
    const ws = this.workspace.getActiveWorkspace();
    await fs.mkdir(ws.cacheDir, { recursive: true });
    const targetName = `${id}-${size}.webp`;
    const targetPath = resolveContained(ws.cacheDir, targetName);
    const width = THUMB_WIDTHS[size];

    const output = await sharp(sourcePath, { failOn: "none", limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: size === "sm" ? 78 : 84 })
      .toBuffer();

    await atomicWriteBinary(targetPath, output);
    return targetPath;
  }

  async saveAsset(input: SaveAssetInput): Promise<AssetMeta> {
    const ws = this.workspace.getActiveWorkspace();
    await fs.mkdir(ws.assetsDir, { recursive: true });
    await fs.mkdir(ws.cacheDir, { recursive: true });
    this.ensureIndexFor(ws.assetsDir);

    const id = crypto.randomUUID();
    const ext = pickExtension(input.originalName, input.mimeType);
    const fileName = `${id}${ext}`;
    const fullPath = resolveContained(ws.assetsDir, fileName);

    await atomicWriteBinary(fullPath, input.data);
    this.fileIndex.set(id, fileName);

    const meta: AssetMeta = {
      id,
      fileName,
      originalName: path.basename(input.originalName || fileName),
      mimeType: input.mimeType?.split(";")[0]?.trim() || inferMimeType(ext),
      sizeBytes: input.data.byteLength,
      createdAt: new Date().toISOString(),
    };

    if (RASTER_EXTS.has(ext)) {
      try {
        const info = await sharp(fullPath, { failOn: "none", limitInputPixels: MAX_INPUT_PIXELS }).metadata();
        if (info.width) meta.width = info.width;
        if (info.height) meta.height = info.height;
        await Promise.all([
          this.generateThumb(fullPath, id, "sm"),
          this.generateThumb(fullPath, id, "md"),
        ]);
      } catch {
        // Non-fatal: keep original even if thumbnail generation fails on exotic image
      }
    }

    return meta;
  }

  async getAsset(id: string, rangeHeader?: string | null): Promise<StreamedAsset> {
    const { fileName, fullPath, ext } = await this.findAssetFile(id);
    const stat = await fs.stat(fullPath);
    const totalSize = stat.size;
    const mimeType = inferMimeType(ext);
    const isInlineSafe = INLINE_SAFE_EXTS.has(ext);
    const isEditableText =
      ext === ".md" || ext === ".markdown" || ext === ".mdx" || ext === ".txt" || ext === ".readme";

    const baseHeaders: Record<string, string> = {
      "Content-Type": mimeType,
      "Accept-Ranges": "bytes",
      "Cache-Control": isEditableText ? "no-cache" : "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      ...(isInlineSafe
        ? {}
        : { "Content-Disposition": `attachment; filename="${fileName.replace(/["\\\r\n]/g, "_")}"` }),
    };

    if (rangeHeader && totalSize > 0) {
      const range = parseRangeHeader(rangeHeader, totalSize);
      if (!range) {
        throw new WorkspaceError("Range Not Satisfiable", 416, "RANGE_NOT_SATISFIABLE");
      }
      const chunkLength = range.end - range.start + 1;
      const nodeStream = createReadStream(fullPath, { start: range.start, end: range.end });
      return {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${range.start}-${range.end}/${totalSize}`,
          "Content-Length": String(chunkLength),
        },
        body: Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>,
      };
    }

    const nodeStream = createReadStream(fullPath);
    return {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(totalSize),
      },
      body: Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>,
    };
  }

  async getThumbnail(id: string, size: ThumbnailSize): Promise<StreamedAsset> {
    const safeId = assertValidAssetId(id);
    const ws = this.workspace.getActiveWorkspace();
    const thumbPath = resolveContained(ws.cacheDir, `${safeId}-${size}.webp`);

    let exists = false;
    try {
      const stat = await fs.stat(thumbPath);
      exists = stat.isFile();
    } catch {
      exists = false;
    }

    if (!exists) {
      if (size === "cover") {
        throw new WorkspaceError("Cover thumbnail not found", 404, "COVER_NOT_FOUND");
      }
      const original = await this.findAssetFile(safeId);
      if (!RASTER_EXTS.has(original.ext)) {
        throw new WorkspaceError("Asset does not support thumbnails", 404, "NO_THUMBNAIL");
      }
      await this.generateThumb(original.fullPath, safeId, size);
    }

    const stat = await fs.stat(thumbPath);
    const nodeStream = createReadStream(thumbPath);
    return {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": String(stat.size),
        "Cache-Control": size === "cover" ? "private, max-age=3600" : "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
      body: Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>,
    };
  }

  async saveCover(id: string, data: Buffer): Promise<{ ok: true }> {
    const safeId = assertValidAssetId(id);
    // Ensure parent asset exists before storing a cover
    await this.findAssetFile(safeId);
    const ws = this.workspace.getActiveWorkspace();
    await fs.mkdir(ws.cacheDir, { recursive: true });
    const targetPath = resolveContained(ws.cacheDir, `${safeId}-cover.webp`);

    const webp = await sharp(data, { failOn: "none", limitInputPixels: MAX_INPUT_PIXELS })
      .resize({ width: COVER_MAX_WIDTH, withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer();

    await atomicWriteBinary(targetPath, webp);
    return { ok: true };
  }

  async updateTextAsset(id: string, text: string): Promise<AssetMeta> {
    const { fileName, fullPath, ext } = await this.findAssetFile(id);
    const editableExts = new Set([".md", ".markdown", ".mdx", ".txt", ".readme"]);
    if (!editableExts.has(ext)) {
      throw new WorkspaceError("Only text/markdown assets can be edited in place", 400, "NOT_EDITABLE");
    }
    const buf = Buffer.from(text, "utf8");
    await atomicWriteBinary(fullPath, buf);
    return {
      id: assertValidAssetId(id),
      fileName,
      originalName: fileName,
      mimeType: inferMimeType(ext),
      sizeBytes: buf.byteLength,
      createdAt: new Date().toISOString(),
    };
  }

  async deleteAsset(id: string): Promise<{ deleted: true }> {
    const { fullPath } = await this.findAssetFile(id);
    const safeId = assertValidAssetId(id);
    const ws = this.workspace.getActiveWorkspace();

    await fs.unlink(fullPath);
    this.fileIndex.delete(safeId);
    await Promise.all(
      (["sm", "md", "cover"] as const).map((size) => {
        const thumbPath = resolveContained(ws.cacheDir, `${safeId}-${size}.webp`);
        return fs.unlink(thumbPath).catch(() => undefined);
      })
    );
    return { deleted: true };
  }
}
