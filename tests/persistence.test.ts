import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyCanvas, type CanvasDocument, type ShapeElement } from "../shared/canvas";
import { WorkspaceManager } from "../server/workspace";
import { ApiError, api } from "../src/lib/api";
import { hasUnsavedChanges, useCanvasStore } from "../src/store/canvasStore";

function rect(id: string): ShapeElement {
  const now = new Date().toISOString();
  return {
    id,
    type: "shape",
    shapeKind: "rectangle",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    opacity: 1,
    strokeColor: "#000",
    fillColor: "transparent",
    strokeWidth: 2,
    sketchy: false,
    seed: 1,
    createdAt: now,
    updatedAt: now,
  };
}

const okSave = { ok: true as const, label: "board", updatedAt: "now" };

async function loadBoard(doc: CanvasDocument = createEmptyCanvas("board")) {
  vi.spyOn(api, "getCanvas").mockResolvedValueOnce({ folderPath: "/board", label: "board", document: doc });
  await useCanvasStore.getState().load();
}

describe("save pipeline", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.restoreAllMocks();
    await loadBoard();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("flushSave waits for an in-flight save and then saves later changes", async () => {
    let release!: () => void;
    const save = vi
      .spyOn(api, "saveCanvas")
      .mockImplementationOnce(() => new Promise((r) => (release = () => r(okSave))))
      .mockResolvedValue(okSave);
    const store = useCanvasStore.getState();
    store.applyOps({ type: "upsert", element: rect("a") });
    const first = store.flushSave();
    store.applyOps({ type: "upsert", element: rect("b") });
    const second = store.flushSave();
    release();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(Object.keys(save.mock.calls[1]![0].elements)).toEqual(["a", "b"]);
    expect(save.mock.calls[1]![1]).toBe("/board");
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("keeps retrying a failed save until it reaches disk", async () => {
    const save = vi
      .spyOn(api, "saveCanvas")
      .mockRejectedValueOnce(new Error("disk busy"))
      .mockResolvedValue(okSave);
    const store = useCanvasStore.getState();
    store.applyOps({ type: "upsert", element: rect("a") });
    expect(await store.flushSave()).toBe(false);
    expect(useCanvasStore.getState().saveStatus).toBe("error");
    expect(hasUnsavedChanges()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(useCanvasStore.getState().saveStatus).toBe("saved");
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("does not retry a save the server refused because another folder is open", async () => {
    const save = vi
      .spyOn(api, "saveCanvas")
      .mockRejectedValue(new ApiError("moved", 409, "FOLDER_MISMATCH"));
    const store = useCanvasStore.getState();
    store.applyOps({ type: "upsert", element: rect("a") });
    expect(await store.flushSave()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("refuses to switch folders while changes are unsaved", async () => {
    vi.spyOn(api, "saveCanvas").mockRejectedValue(new Error("disk full"));
    const open = vi.spyOn(api, "openFolder");
    const store = useCanvasStore.getState();
    store.applyOps({ type: "upsert", element: rect("a") });
    await expect(store.switchFolder("/other")).rejects.toThrow("disk full");
    expect(open).not.toHaveBeenCalled();
    expect(useCanvasStore.getState().document?.elements.a).toBeDefined();
  });

  it("merges a Quick Note card from disk without undoing local edits or deletes", async () => {
    vi.spyOn(api, "saveCanvas").mockResolvedValue(okSave);
    const base = createEmptyCanvas("board");
    base.elements.old = rect("old");
    base.zOrder = ["old"];
    await loadBoard(base);
    const store = useCanvasStore.getState();
    store.applyOps({ type: "delete", ids: ["old"] });
    store.applyOps({ type: "upsert", element: rect("mine") });

    const disk = structuredClone(base);
    disk.elements.note = rect("note");
    disk.zOrder.push("note");
    vi.spyOn(api, "getCanvas").mockResolvedValueOnce({ folderPath: "/board", label: "board", document: disk });
    await store.mergeRemoteChanges();

    const els = useCanvasStore.getState().document!.elements;
    expect(Object.keys(els).sort()).toEqual(["mine", "note"]);
  });
});

describe("server canvas durability", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
  });
  async function setup() {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dock-persist-"));
    dirs.push(root);
    const board = path.join(root, "Board");
    const manager = new WorkspaceManager({ configPath: path.join(root, "config.json"), defaultDir: board });
    await manager.initWorkspace();
    return { manager, board, canvasPath: path.join(board, "canvas.json") };
  }

  it("keeps the previous version as canvas.json.bak", async () => {
    const { manager, canvasPath } = await setup();
    await manager.saveCanvas(createEmptyCanvas("first"));
    await manager.saveCanvas(createEmptyCanvas("second"));
    const bak = JSON.parse(await fs.readFile(`${canvasPath}.bak`, "utf8")) as CanvasDocument;
    expect(bak.title).toBe("first");
  });

  it("restores a damaged canvas.json from the backup and keeps the damaged copy", async () => {
    const { manager, board, canvasPath } = await setup();
    await manager.saveCanvas(createEmptyCanvas("good"));
    await manager.saveCanvas(createEmptyCanvas("good"));
    await fs.writeFile(canvasPath, '{"schemaVersion": 1, "tit', "utf8");
    const loaded = await manager.loadCanvas();
    expect(loaded.document.title).toBe("good");
    const files = await fs.readdir(board);
    expect(files.some((f) => f.startsWith("canvas.json.corrupt-"))).toBe(true);
  });

  it("refuses a save meant for a folder that is no longer open", async () => {
    const { manager } = await setup();
    await expect(manager.saveCanvas(createEmptyCanvas("x"), "/some/other/folder")).rejects.toMatchObject({
      code: "FOLDER_MISMATCH",
    });
  });
});
