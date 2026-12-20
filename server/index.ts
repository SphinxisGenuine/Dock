import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { pathToFileURL } from "node:url";
import {
  WorkspaceError,
  WorkspaceManager,
  type WorkspaceOptions,
} from "./workspace";
import type { ApiErrorResponse, HealthResponse, OpenFolderRequest } from "../shared/canvas";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4310;

export interface CreateAppOptions extends WorkspaceOptions {
  workspace?: WorkspaceManager;
}

export function createApp(options: CreateAppOptions = {}): {
  app: Hono;
  workspace: WorkspaceManager;
} {
  const workspace =
    options.workspace ??
    new WorkspaceManager({
      configPath: options.configPath,
      defaultDir: options.defaultDir,
    });

  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
  });

  app.onError((err, c) => {
    if (err instanceof WorkspaceError) {
      const body: ApiErrorResponse = { error: err.message, code: err.code };
      return c.json(body, err.status as 400 | 404 | 500);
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
    let payload: unknown;
    try {
      payload = await c.req.json();
    } catch {
      const body: ApiErrorResponse = { error: "Invalid JSON body", code: "INVALID_JSON" };
      return c.json(body, 400);
    }
    const result = await workspace.saveCanvas(payload);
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

  return { app, workspace };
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
      console.log(`PARKING server listening on http://${DEFAULT_HOST}:${info.port}`);
      console.log(`Active workspace: ${active.folderPath}`);
    }
  );
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  startServer().catch((err) => {
    console.error("Failed to start PARKING server:", err);
    process.exit(1);
  });
}
