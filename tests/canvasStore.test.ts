import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEmptyCanvas, type ShapeElement } from "../shared/canvas";
import { api } from "../src/lib/api";
import { useCanvasStore } from "../src/store/canvasStore";

function makeRect(id: string, x: number, y: number): ShapeElement {
  const now = new Date().toISOString();
  return {
    id,
    type: "shape",
    shapeKind: "rectangle",
    x,
    y,
    width: 120,
    height: 80,
    opacity: 1,
    strokeColor: "#111111",
    fillColor: "transparent",
    strokeWidth: 2,
    sketchy: false,
    seed: 1,
    createdAt: now,
    updatedAt: now,
  };
}

describe("canvasStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.restoreAllMocks();
    useCanvasStore.setState({
      loadState: "ready",
      loadError: null,
      folderPath: "/board-a",
      folderLabel: "board-a",
      document: createEmptyCanvas("board-a"),
      saveStatus: "saved",
      saveError: null,
      selectedIds: [],
      editingId: null,
      past: [],
      future: [],
    });
  });

  it("supports undo/redo with coalesced drag batches", () => {
    const store = useCanvasStore.getState();
    store.applyOps({ type: "upsert", element: makeRect("r1", 0, 0) });

    // Simulate 3 rapid pointer moves coalesced into one undo step
    store.applyOps({ type: "patch", id: "r1", patch: { x: 10 } }, { coalesceKey: "drag-r1" });
    store.applyOps({ type: "patch", id: "r1", patch: { x: 25 } }, { coalesceKey: "drag-r1" });
    store.applyOps({ type: "patch", id: "r1", patch: { x: 50 } }, { coalesceKey: "drag-r1" });

    expect(useCanvasStore.getState().document?.elements.r1?.x).toBe(50);

    // First undo reverts entire drag back to x = 0
    useCanvasStore.getState().undo();
    expect(useCanvasStore.getState().document?.elements.r1?.x).toBe(0);

    // Second undo removes r1
    useCanvasStore.getState().undo();
    expect(useCanvasStore.getState().document?.elements.r1).toBeUndefined();

    // Redo restores r1, then drag position
    useCanvasStore.getState().redo();
    expect(useCanvasStore.getState().document?.elements.r1?.x).toBe(0);
    useCanvasStore.getState().redo();
    expect(useCanvasStore.getState().document?.elements.r1?.x).toBe(50);
  });

  it("debounces auto-save and flushes before folder switch", async () => {
    const saveSpy = vi.spyOn(api, "saveCanvas").mockImplementation(async (doc) => ({
      folderPath: "/board-a",
      label: "board-a",
      document: doc,
    }));
    const openSpy = vi.spyOn(api, "openFolder").mockResolvedValue({
      folderPath: "/board-b",
      label: "board-b",
      document: createEmptyCanvas("board-b"),
    });

    const store = useCanvasStore.getState();
    store.applyOps({ type: "upsert", element: makeRect("r1", 10, 10) });
    store.applyOps({ type: "patch", id: "r1", patch: { y: 40 } });

    expect(saveSpy).not.toHaveBeenCalled();

    // Switching folders must flush pending save immediately before opening board-b
    await useCanvasStore.getState().switchFolder("/board-b");
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith("/board-b");
    expect(useCanvasStore.getState().folderLabel).toBe("board-b");
    expect(saveSpy.mock.invocationCallOrder[0]!).toBeLessThan(
      openSpy.mock.invocationCallOrder[0]!
    );
  });

  it("marks saveStatus error on failed save and recovers on retry", async () => {
    vi.spyOn(api, "saveCanvas")
      .mockRejectedValueOnce(new Error("Disk full"))
      .mockImplementationOnce(async (doc) => ({
        folderPath: "/board-a",
        label: "board-a",
        document: doc,
      }));

    useCanvasStore.getState().applyOps({ type: "upsert", element: makeRect("r1", 0, 0) });
    await vi.advanceTimersByTimeAsync(450);

    expect(useCanvasStore.getState().saveStatus).toBe("error");
    expect(useCanvasStore.getState().saveError).toBe("Disk full");

    await useCanvasStore.getState().flushSave();
    expect(useCanvasStore.getState().saveStatus).toBe("saved");
  });
});
