import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEmptyCanvas } from "../shared/canvas";
import { createApp } from "../server/index";
import { WorkspaceError, WorkspaceManager } from "../server/workspace";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("WorkspaceManager", () => {
  it("initializes a missing folder with canvas.json, assets/, and assets/.cache/", async () => {
    const root = await makeTempDir("parking-ws-");
    const configPath = path.join(root, "config.json");
    const targetDir = path.join(root, "MyBoard");

    const manager = new WorkspaceManager({ configPath, defaultDir: targetDir });
    const ws = await manager.initWorkspace();

    expect(ws.folderPath).toBe(path.resolve(targetDir));
    const canvasRaw = await fs.readFile(path.join(targetDir, "canvas.json"), "utf8");
    expect(canvasRaw).toContain('\n  "schemaVersion": 1');
    const assetsStat = await fs.stat(path.join(targetDir, "assets"));
    const cacheStat = await fs.stat(path.join(targetDir, "assets", ".cache"));
    expect(assetsStat.isDirectory()).toBe(true);
    expect(cacheStat.isDirectory()).toBe(true);
  });

  it("saves atomically, serializes concurrent writes, and reloads intact state", async () => {
    const root = await makeTempDir("parking-atomic-");
    const configPath = path.join(root, "config.json");
    const targetDir = path.join(root, "Board");

    const manager = new WorkspaceManager({ configPath, defaultDir: targetDir });
    await manager.initWorkspace();

    await Promise.all(
      Array.from({ length: 10 }, (_, idx) => {
        const doc = createEmptyCanvas(`Save ${idx}`);
        doc.camera = { x: idx * 10, y: idx * 5, zoom: 1 + idx * 0.1 };
        return manager.saveCanvas(doc);
      })
    );

    const loaded = await manager.loadCanvas();
    expect(loaded.document.schemaVersion).toBe(1);
    expect(loaded.document.title).toMatch(/^Save \d$/);

    const entries = await fs.readdir(targetDir);
    expect(entries.some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  it("tracks and reorders recent folders", async () => {
    const root = await makeTempDir("parking-recent-");
    const configPath = path.join(root, "config.json");
    const dirA = path.join(root, "Alpha");
    const dirB = path.join(root, "Beta");

    const manager = new WorkspaceManager({ configPath, defaultDir: dirA });
    await manager.openFolder(dirA);
    await manager.openFolder(dirB);
    await manager.openFolder(dirA);

    const recent = await manager.listRecentFolders();
    expect(recent.activeFolderPath).toBe(path.resolve(dirA));
    expect(recent.recentFolders.map((r) => r.path)).toEqual([
      path.resolve(dirA),
      path.resolve(dirB),
    ]);
  });

  it("rejects non-directory target path and invalid canvas payload without clobbering", async () => {
    const root = await makeTempDir("parking-invalid-");
    const configPath = path.join(root, "config.json");
    const filePath = path.join(root, "not-a-folder.txt");
    await fs.writeFile(filePath, "hello", "utf8");

    const boardDir = path.join(root, "ValidBoard");
    const manager = new WorkspaceManager({ configPath, defaultDir: boardDir });
    await manager.initWorkspace();

    await expect(manager.openFolder(filePath)).rejects.toBeInstanceOf(WorkspaceError);

    const original = await manager.loadCanvas();
    await expect(manager.saveCanvas({ bad: true })).rejects.toBeInstanceOf(WorkspaceError);
    const after = await manager.loadCanvas();
    expect(after.document).toEqual(original.document);
  });

  it("wires /api/canvas and /api/folders/* HTTP endpoints with nosniff header", async () => {
    const root = await makeTempDir("parking-api-");
    const configPath = path.join(root, "config.json");
    const dirA = path.join(root, "BoardA");
    const dirB = path.join(root, "BoardB");

    const { app, workspace } = createApp({ configPath, defaultDir: dirA });
    await workspace.initWorkspace();

    const getRes = await app.request("/api/canvas");
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("x-content-type-options")).toBe("nosniff");
    const initial = await getRes.json();
    expect(initial.label).toBe("BoardA");

    const updated = createEmptyCanvas("Updated via HTTP");
    const putRes = await app.request("/api/canvas", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(updated),
    });
    expect(putRes.status).toBe(200);
    const putBody = (await putRes.json()) as { ok: boolean; label: string; updatedAt: string };
    expect(putBody.ok).toBe(true);
    expect(putBody.label).toBe("BoardA");
    expect("document" in putBody).toBe(false);

    // Reject javascript: URLs inside link elements
    const badLinkDoc = createEmptyCanvas("Bad link");
    badLinkDoc.elements["bad"] = {
      id: "bad",
      type: "link",
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      opacity: 1,
      url: "javascript:alert(1)",
      platform: "generic",
      metaStatus: "fallback",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    badLinkDoc.zOrder.push("bad");
    const badLinkRes = await app.request("/api/canvas", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(badLinkDoc),
    });
    expect(badLinkRes.status).toBe(400);

    const badPut = await app.request("/api/canvas", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ schemaVersion: 999 }),
    });
    expect(badPut.status).toBe(400);

    const openRes = await app.request("/api/folders/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: dirB }),
    });
    expect(openRes.status).toBe(200);
    const opened = await openRes.json();
    expect(opened.label).toBe("BoardB");

    const recentRes = await app.request("/api/folders/recent");
    expect(recentRes.status).toBe(200);
    const recent = await recentRes.json();
    expect(recent.recentFolders).toHaveLength(2);
  });

  it("blocks DNS-rebinding Host headers, cross-origin CSRF, and text/plain JSON posts", async () => {
    const root = await makeTempDir("parking-csrf-");
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "BoardA"),
    });
    await workspace.initWorkspace();

    const evilHost = await app.request("/api/canvas", {
      headers: { host: "evil.example.com:4310" },
    });
    expect(evilHost.status).toBe(403);

    const evilOrigin = await app.request("/api/folders/open", {
      method: "POST",
      headers: {
        origin: "https://evil.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ path: path.join(root, "Hijack") }),
    });
    expect(evilOrigin.status).toBe(403);

    const crossSite = await app.request("/api/assets", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
      body: new FormData(),
    });
    expect(crossSite.status).toBe(403);

    const textPlainJson = await app.request("/api/folders/open", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ path: path.join(root, "Hijack") }),
    });
    expect(textPlainJson.status).toBe(415);

    // Legitimate localhost origin + application/json succeeds
    const okRes = await app.request("/api/canvas", {
      headers: { host: "127.0.0.1:4310", origin: "http://127.0.0.1:4310" },
    });
    expect(okRes.status).toBe(200);
  });
});
