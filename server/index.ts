import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AssetStore, type ThumbnailSize } from "./assets";
import { LinkPreviewService, type LinkPreviewDeps } from "./linkPreview";
import {
  WorkspaceError,
  WorkspaceManager,
  type WorkspaceOptions,
} from "./workspace";
import type {
  ApiErrorResponse,
  HealthResponse,
  LinkPreviewRequest,
  OpenFolderRequest,
} from "../shared/canvas";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4310;

const ALLOWED_LOCAL_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1"]);

function isAllowedHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true; // In-process app.request() tests omit Host
  const trimmed = hostHeader.trim().toLowerCase();
  // Match ipv6 bracketed [::1]:port or hostname:port
  let hostname: string;
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx === -1) return false;
    hostname = trimmed.slice(1, closeIdx);
  } else {
    hostname = trimmed.split(":")[0] ?? "";
  }
  return ALLOWED_LOCAL_HOSTNAMES.has(hostname);
}

function isAllowedOriginHeader(originHeader: string | undefined): boolean {
  if (!originHeader) return true; // Same-origin non-fetch or direct local CLI/tests
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return ALLOWED_LOCAL_HOSTNAMES.has(host);
  } catch {
    return false;
  }
}

const MAX_CANVAS_BYTES = 25 * 1024 * 1024;
const MAX_ASSET_BYTES = 250 * 1024 * 1024;
const MAX_COVER_BYTES = 5 * 1024 * 1024;

function exceedsContentLength(header: string | undefined, maxBytes: number): boolean {
  if (!header) return false;
  const parsed = Number.parseInt(header, 10);
  return Number.isFinite(parsed) && parsed > maxBytes;
}

export interface CreateAppOptions extends WorkspaceOptions {
  workspace?: WorkspaceManager;
  assets?: AssetStore;
  linkPreviewDeps?: LinkPreviewDeps;
}

export function createApp(options: CreateAppOptions = {}): {
  app: Hono;
  workspace: WorkspaceManager;
  assets: AssetStore;
  linkPreview: LinkPreviewService;
} {
  const workspace =
    options.workspace ??
    new WorkspaceManager({
      configPath: options.configPath,
      defaultDir: options.defaultDir,
    });
  const assets = options.assets ?? new AssetStore(workspace);
  const linkPreview = new LinkPreviewService(assets, options.linkPreviewDeps);

  const app = new Hono();

  app.use("*", async (c, next) => {
    const host = c.req.header("host");
    if (!isAllowedHostHeader(host)) {
      const body: ApiErrorResponse = { error: "Forbidden host header", code: "INVALID_HOST" };
      return c.json(body, 403);
    }

    const reqPath = c.req.path;
    const method = c.req.method.toUpperCase();
    if (
      reqPath.startsWith("/api/") &&
      (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE")
    ) {
      const origin = c.req.header("origin");
      if (!isAllowedOriginHeader(origin)) {
        const body: ApiErrorResponse = { error: "Cross-origin request blocked", code: "CSRF_BLOCKED" };
        return c.json(body, 403);
      }

      const fetchSite = c.req.header("sec-fetch-site");
      if (fetchSite === "cross-site") {
        const body: ApiErrorResponse = { error: "Cross-site request blocked", code: "CSRF_BLOCKED" };
        return c.json(body, 403);
      }

      // Require application/json on JSON endpoints to defeat simple-request form/text-plain CSRF
      const isJsonRoute =
        reqPath === "/api/canvas" ||
        reqPath === "/api/folders/open" ||
        reqPath === "/api/links/preview";
      if (isJsonRoute) {
        const contentType = (c.req.header("content-type") ?? "").toLowerCase();
        if (!contentType.startsWith("application/json")) {
          const body: ApiErrorResponse = {
            error: "Content-Type must be application/json",
            code: "INVALID_CONTENT_TYPE",
          };
          return c.json(body, 415);
        }
      }
    }

    await next();
    c.header("X-Content-Type-Options", "nosniff");
  });

  app.onError((err, c) => {
    if (err instanceof WorkspaceError) {
      const body: ApiErrorResponse = { error: err.message, code: err.code };
      return c.json(body, err.status as 400 | 403 | 404 | 409 | 415 | 416 | 500);
    }
    console.error("Unhandled server error:", err);
    const body: ApiErrorResponse = { error: "Internal server error" };
    return c.json(body, 500);
  });

  app.get("/api/health", (c) => {
    const body: HealthResponse = { ok: true };
    return c.json(body);
  });

  app.get("/api/canvas", async (c) => {
    const result = await workspace.loadCanvas();
    return c.json(result);
  });

  app.put("/api/canvas", async (c) => {
    if (exceedsContentLength(c.req.header("content-length"), MAX_CANVAS_BYTES)) {
      return c.json({ error: "Canvas payload too large", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
    }
    const rawText = await c.req.text();
    if (Buffer.byteLength(rawText, "utf8") > MAX_CANVAS_BYTES) {
      return c.json({ error: "Canvas payload too large", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      const body: ApiErrorResponse = { error: "Invalid JSON body", code: "INVALID_JSON" };
      return c.json(body, 400);
    }
    const result = await workspace.saveCanvas(payload, c.req.query("folder"));
    return c.json(result);
  });

  app.get("/api/folders/recent", async (c) => {
    const result = await workspace.listRecentFolders();
    return c.json(result);
  });

  app.post("/api/folders/open", async (c) => {
    let body: Partial<OpenFolderRequest>;
    try {
      body = (await c.req.json()) as Partial<OpenFolderRequest>;
    } catch {
      const err: ApiErrorResponse = { error: "Invalid JSON body", code: "INVALID_JSON" };
      return c.json(err, 400);
    }
    if (typeof body.path !== "string") {
      const err: ApiErrorResponse = { error: "Missing folder path", code: "INVALID_PATH" };
      return c.json(err, 400);
    }
    await workspace.openFolder(body.path);
    const canvas = await workspace.loadCanvas();
    return c.json(canvas);
  });

  app.post("/api/assets", async (c) => {
    if (exceedsContentLength(c.req.header("content-length"), MAX_ASSET_BYTES)) {
      return c.json({ error: "Asset exceeds max upload size", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
    }
    const formData = await c.req.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      const err: ApiErrorResponse = { error: "Missing multipart 'file' field", code: "MISSING_FILE" };
      return c.json(err, 400);
    }
    if (file.size > MAX_ASSET_BYTES) {
      return c.json({ error: "Asset exceeds max upload size", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
    }
    const arrayBuffer = await file.arrayBuffer();
    const meta = await assets.saveAsset({
      data: Buffer.from(arrayBuffer),
      originalName: file.name || "upload.bin",
      mimeType: file.type || "application/octet-stream",
    });
    return c.json(meta, 201);
  });

  app.get("/api/assets/:id", async (c) => {
    const id = c.req.param("id");
    const range = c.req.header("range");
    const streamed = await assets.getAsset(id, range);
    return new Response(streamed.body, {
      status: streamed.status,
      headers: streamed.headers,
    });
  });

  app.get("/api/assets/:id/thumb", async (c) => {
    const id = c.req.param("id");
    const rawSize = c.req.query("size") ?? "sm";
    if (rawSize !== "sm" && rawSize !== "md" && rawSize !== "cover") {
      const err: ApiErrorResponse = { error: "Invalid thumbnail size", code: "INVALID_THUMB_SIZE" };
      return c.json(err, 400);
    }
    const streamed = await assets.getThumbnail(id, rawSize as ThumbnailSize);
    return new Response(streamed.body, {
      status: streamed.status,
      headers: streamed.headers,
    });
  });

  app.post("/api/assets/:id/cover", async (c) => {
    if (exceedsContentLength(c.req.header("content-length"), MAX_COVER_BYTES)) {
      return c.json({ error: "Cover payload too large", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
    }
    const id = c.req.param("id");
    const contentType = c.req.header("content-type") ?? "";
    let data: Buffer;
    if (contentType.includes("multipart/form-data")) {
      const formData = await c.req.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        const err: ApiErrorResponse = { error: "Missing multipart 'file' field", code: "MISSING_FILE" };
        return c.json(err, 400);
      }
      if (file.size > MAX_COVER_BYTES) {
        return c.json({ error: "Cover payload too large", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
      }
      data = Buffer.from(await file.arrayBuffer());
    } else {
      data = Buffer.from(await c.req.arrayBuffer());
    }
    if (data.byteLength > MAX_COVER_BYTES) {
      return c.json({ error: "Cover payload too large", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
    }
    if (data.byteLength === 0) {
      const err: ApiErrorResponse = { error: "Empty cover payload", code: "EMPTY_COVER" };
      return c.json(err, 400);
    }
    const result = await assets.saveCover(id, data);
    return c.json(result, 201);
  });

  app.put("/api/assets/:id", async (c) => {
    if (exceedsContentLength(c.req.header("content-length"), 10 * 1024 * 1024)) {
      return c.json({ error: "Text asset payload too large", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
    }
    const id = c.req.param("id");
    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    let content: string;
    if (contentType.startsWith("application/json")) {
      const body = (await c.req.json()) as { content?: unknown };
      if (typeof body.content !== "string") {
        return c.json({ error: "Missing string 'content' field", code: "INVALID_CONTENT" } satisfies ApiErrorResponse, 400);
      }
      content = body.content;
    } else if (contentType.startsWith("text/")) {
      content = await c.req.text();
    } else {
      return c.json({ error: "Content-Type must be application/json or text/*", code: "INVALID_CONTENT_TYPE" } satisfies ApiErrorResponse, 415);
    }
    if (Buffer.byteLength(content, "utf8") > 10 * 1024 * 1024) {
      return c.json({ error: "Text asset payload too large", code: "PAYLOAD_TOO_LARGE" } satisfies ApiErrorResponse, 413);
    }
    const meta = await assets.updateTextAsset(id, content);
    return c.json(meta);
  });

  app.delete("/api/assets/:id", async (c) => {
    const id = c.req.param("id");
    const result = await assets.deleteAsset(id);
    return c.json(result);
  });

  app.post("/api/links/preview", async (c) => {
    let body: Partial<LinkPreviewRequest>;
    try {
      body = (await c.req.json()) as Partial<LinkPreviewRequest>;
    } catch {
      const err: ApiErrorResponse = { error: "Invalid JSON body", code: "INVALID_JSON" };
      return c.json(err, 400);
    }
    if (typeof body.url !== "string") {
      const err: ApiErrorResponse = { error: "Missing URL", code: "INVALID_URL" };
      return c.json(err, 400);
    }
    const preview = await linkPreview.previewLink(body.url);
    return c.json(preview);
  });

  // Static production frontend serving resolved relative to server module (fallback cwd/dist)
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const distDir = path.resolve(moduleDir, "../dist");
  const mimeMap: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
  };
  app.get("*", async (c) => {
    const reqPath = c.req.path;
    if (reqPath.startsWith("/api/")) {
      return c.json({ error: "Not found" } satisfies ApiErrorResponse, 404);
    }
    const relPath = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const resolved = path.resolve(distDir, relPath);
    const rel = path.relative(distDir, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return c.text("Forbidden", 403);
    }
    try {
      const [realBase, realTarget] = await Promise.all([
        fs.realpath(distDir),
        fs.realpath(resolved),
      ]);
      const realRel = path.relative(realBase, realTarget);
      if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
        return c.text("Forbidden", 403);
      }
      const stat = await fs.stat(realTarget);
      if (stat.isFile()) {
        const data = await fs.readFile(realTarget);
        const ext = path.extname(realTarget).toLowerCase();
        const isHashedAsset = reqPath.startsWith("/assets/");
        return new Response(new Uint8Array(data), {
          status: 200,
          headers: {
            "Content-Type": mimeMap[ext] ?? "application/octet-stream",
            "Cache-Control": isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
    } catch {
      // Fall through to SPA index.html
    }
    try {
      const indexHtml = await fs.readFile(path.join(distDir, "index.html"));
      return new Response(new Uint8Array(indexHtml), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return c.text("Frontend not built yet. Run `npm run build` or `npm run dev`.", 404);
    }
  });

  return { app, workspace, assets, linkPreview };
}

function parseCliArgs(argv: string[]): { dir?: string; port: number } {
  let dir: string | undefined;
  let port = DEFAULT_PORT;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dir" && argv[i + 1]) {
      dir = argv[i + 1];
      i += 1;
    } else if (arg?.startsWith("--dir=")) {
      dir = arg.slice("--dir=".length);
    } else if (arg === "--port" && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1]!, 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) {
        port = parsed;
      }
      i += 1;
    } else if (arg?.startsWith("--port=")) {
      const parsed = Number.parseInt(arg.slice("--port=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) {
        port = parsed;
      }
    }
  }

  return { dir, port };
}

export async function startServer(argv: string[] = process.argv.slice(2)): Promise<void> {
  const { dir, port } = parseCliArgs(argv);
  const { app, workspace } = createApp();
  const active = await workspace.initWorkspace(dir);

  serve(
    {
      fetch: app.fetch,
      hostname: DEFAULT_HOST,
      port,
    },
    (info) => {
      console.log(`Dock server listening on http://${DEFAULT_HOST}:${info.port}`);
      console.log(`Active workspace: ${active.folderPath}`);
    }
  );
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error("Failed to start Dock server:", err);
    process.exit(1);
  });
}
