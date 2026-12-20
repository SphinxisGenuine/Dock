import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { pathToFileURL } from "node:url";
import type { HealthResponse } from "../shared/canvas";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4310;

export function createApp(): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
  });

  app.get("/api/health", (c) => {
    const body: HealthResponse = { ok: true };
    return c.json(body);
  });

  return app;
}

export function startServer(port = DEFAULT_PORT): void {
  const app = createApp();
  serve(
    {
      fetch: app.fetch,
      hostname: DEFAULT_HOST,
      port,
    },
    (info) => {
      console.log(`PARKING server listening on http://${DEFAULT_HOST}:${info.port}`);
    }
  );
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  startServer();
}
