import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../server/index";
import type { AssetMeta } from "../shared/canvas";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function makeSamplePng(width = 800, height = 600): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 64, g: 128, b: 220, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("AssetStore & /api/assets/*", () => {
  it("uploads an image, generates WebP thumbnails, and regenerates after cache wipe", async () => {
    const root = await makeTempDir("parking-assets-");
    const boardDir = path.join(root, "Board");
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: boardDir,
    });
    await workspace.initWorkspace();

    const png = await makeSamplePng(1200, 800);
    const form = new FormData();
    form.append("file", new File([new Uint8Array(png)], "shot.png", { type: "image/png" }));

    const uploadRes = await app.request("/api/assets", { method: "POST", body: form });
    expect(uploadRes.status).toBe(201);
    const meta = (await uploadRes.json()) as AssetMeta;
    expect(meta.width).toBe(1200);
    expect(meta.height).toBe(800);
    expect(meta.fileName).toMatch(/\.png$/);

    const smPath = path.join(boardDir, "assets", ".cache", `${meta.id}-sm.webp`);
    const mdPath = path.join(boardDir, "assets", ".cache", `${meta.id}-md.webp`);
    expect((await fs.stat(smPath)).isFile()).toBe(true);
    expect((await fs.stat(mdPath)).isFile()).toBe(true);

    // Wipe cache and confirm transparent regeneration
    await fs.rm(path.join(boardDir, "assets", ".cache"), { recursive: true, force: true });
    const thumbRes = await app.request(`/api/assets/${meta.id}/thumb?size=sm`);
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get("content-type")).toBe("image/webp");
    expect(thumbRes.headers.get("x-content-type-options")).toBe("nosniff");
    const regenerated = Buffer.from(await thumbRes.arrayBuffer());
    expect(regenerated.byteLength).toBeGreaterThan(0);
    expect((await fs.stat(smPath)).isFile()).toBe(true);
  });

  it("supports HTTP Range streaming for PDFs/binary assets", async () => {
    const root = await makeTempDir("parking-range-");
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "Board"),
    });
    await workspace.initWorkspace();

    const payload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const form = new FormData();
    form.append("file", new File([payload], "book.pdf", { type: "application/pdf" }));

    const uploadRes = await app.request("/api/assets", { method: "POST", body: form });
    const meta = (await uploadRes.json()) as AssetMeta;

    const rangeRes = await app.request(`/api/assets/${meta.id}`, {
      headers: { range: "bytes=10-15" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("accept-ranges")).toBe("bytes");
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 10-15/${payload.byteLength}`);
    expect(await rangeRes.text()).toBe("ABCDEF");

    const badRange = await app.request(`/api/assets/${meta.id}`, {
      headers: { range: "bytes=999-1000" },
    });
    expect(badRange.status).toBe(416);
  });

  it("stores PDF cover images and deletes originals + cached derivatives", async () => {
    const root = await makeTempDir("parking-cover-");
    const boardDir = path.join(root, "Board");
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: boardDir,
    });
    await workspace.initWorkspace();

    const form = new FormData();
    form.append("file", new File([Buffer.from("%PDF-1.4 fake")], "doc.pdf", { type: "application/pdf" }));
    const meta = (await (await app.request("/api/assets", { method: "POST", body: form })).json()) as AssetMeta;

    const coverPng = await makeSamplePng(400, 560);
    const coverRes = await app.request(`/api/assets/${meta.id}/cover`, {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: new Uint8Array(coverPng),
    });
    expect(coverRes.status).toBe(201);

    const getCover = await app.request(`/api/assets/${meta.id}/thumb?size=cover`);
    expect(getCover.status).toBe(200);
    expect(getCover.headers.get("content-type")).toBe("image/webp");

    const delRes = await app.request(`/api/assets/${meta.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);

    const afterGet = await app.request(`/api/assets/${meta.id}`);
    expect(afterGet.status).toBe(404);
    const afterCover = await app.request(`/api/assets/${meta.id}/thumb?size=cover`);
    expect(afterCover.status).toBe(404);
  });

  it("rejects path traversal and malformed asset IDs", async () => {
    const root = await makeTempDir("parking-sec-");
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "Board"),
    });
    await workspace.initWorkspace();

    const res1 = await app.request("/api/assets/..%2Fcanvas.json");
    expect([400, 404]).toContain(res1.status);
    const res2 = await app.request("/api/assets/bad!id");
    expect(res2.status).toBe(400);
    const res3 = await app.request("/api/assets/short");
    expect(res3.status).toBe(400);
  });

  it("sandboxes uploaded SVGs and forces attachment disposition", async () => {
    const root = await makeTempDir("parking-svg-");
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "Board"),
    });
    await workspace.initWorkspace();

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const form = new FormData();
    form.append("file", new File([new Uint8Array(svg)], "xss.svg", { type: "image/svg+xml" }));
    const meta = (await (await app.request("/api/assets", { method: "POST", body: form })).json()) as AssetMeta;

    const getRes = await app.request(`/api/assets/${meta.id}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-security-policy")).toContain("sandbox");
    expect(getRes.headers.get("content-disposition")).toContain("attachment");
  });

  it("updates markdown/README assets in place via PUT /api/assets/:id with no-cache", async () => {
    const root = await makeTempDir("parking-md-");
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "Board"),
    });
    await workspace.initWorkspace();

    const initial = Buffer.from("# Hello\n\nFirst draft.");
    const form = new FormData();
    form.append("file", new File([new Uint8Array(initial)], "README.md", { type: "text/markdown" }));
    const meta = (await (await app.request("/api/assets", { method: "POST", body: form })).json()) as AssetMeta;

    const putRes = await app.request(`/api/assets/${meta.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "# Updated\n\nSaved!" }),
    });
    expect(putRes.status).toBe(200);

    const getRes = await app.request(`/api/assets/${meta.id}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("no-cache");
    expect(await getRes.text()).toBe("# Updated\n\nSaved!");
  });
});
