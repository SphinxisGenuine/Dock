import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpRight,
  ArrowUpToLine,
  Bold,
  ChevronsDownUp,
  ChevronsUpDown,
  Circle,
  Diamond,
  Eraser,
  Focus,
  Frame,
  Hand,
  ImageDown,
  Italic,
  Minus,
  MousePointer2,
  PenTool,
  Pencil,
  Plus,
  Redo2,
  Square,
  StickyNote,
  Type,
  Underline,
  Undo2,
  Wand2,
} from "lucide-react";
import type { FrameColor, FrameElement, TextElement } from "../../shared/canvas";
import { FRAME_COLORS, FRAME_COLOR_ORDER } from "../canvas/frames";
import { measureTextBox } from "./TextEditorOverlay";
import { useCanvasStore, type ToolId } from "../store/canvasStore";

const TOOLS: Array<{ id: ToolId; label: string; key: string; icon: typeof Square }> = [
  { id: "select", label: "Select", key: "V", icon: MousePointer2 },
  { id: "hand", label: "Pan", key: "H", icon: Hand },
  { id: "rectangle", label: "Rectangle", key: "R", icon: Square },
  { id: "ellipse", label: "Ellipse", key: "O", icon: Circle },
  { id: "diamond", label: "Diamond", key: "D", icon: Diamond },
  { id: "arrow", label: "Arrow", key: "A", icon: ArrowUpRight },
  { id: "line", label: "Line", key: "L", icon: Minus },
  { id: "pen", label: "Pen", key: "P", icon: PenTool },
  { id: "eraser", label: "Eraser", key: "E", icon: Eraser },
  { id: "text", label: "Text", key: "T", icon: Type },
  { id: "note", label: "Sticky note", key: "N", icon: StickyNote },
  { id: "frame", label: "Frame", key: "F", icon: Frame },
];

const STROKE_COLORS = ["#1f2328", "#e8eaed", "#2563eb", "#dc2626", "#16a34a", "#ea580c", "#9333ea"];
const FILL_COLORS = ["transparent", "#dbeafe", "#dcfce7", "#fef3c7", "#fee2e2", "#f3e8ff"];
const NOTE_COLORS_LIGHT = ["#fff7cc", "#dcfce7", "#dbeafe", "#fce7f3", "#f3e8ff"];
const NOTE_COLORS_DARK = ["#2d2a1e", "#1b2b22", "#1b2538", "#301f2b", "#261f33"];

const DRAWING_TOOLS = new Set<ToolId>(["rectangle", "ellipse", "diamond", "arrow", "line", "pen", "text", "note"]);

interface ToolbarProps {
  onZoomToFrame?: (frameId: string) => void;
  onExportFrame?: (frameId: string) => void;
}

export function Toolbar({ onZoomToFrame, onExportFrame }: ToolbarProps = {}) {
  const activeTool = useCanvasStore((s) => s.activeTool);
  const style = useCanvasStore((s) => s.style);
  const theme = useCanvasStore((s) => s.theme);
  const selectedIds = useCanvasStore((s) => s.selectedIds);
  const document = useCanvasStore((s) => s.document);
  const canUndo = useCanvasStore((s) => s.past.length > 0);
  const canRedo = useCanvasStore((s) => s.future.length > 0);
  const setTool = useCanvasStore((s) => s.setTool);
  const setStyle = useCanvasStore((s) => s.setStyle);
  const applyOps = useCanvasStore((s) => s.applyOps);
  const bringToFront = useCanvasStore((s) => s.bringToFront);
  const sendToBack = useCanvasStore((s) => s.sendToBack);
  const bringForward = useCanvasStore((s) => s.bringForward);
  const sendBackward = useCanvasStore((s) => s.sendBackward);
  const undo = useCanvasStore((s) => s.undo);
  const setEditingId = useCanvasStore((s) => s.setEditingId);
  const wrapSelectionInFrame = useCanvasStore((s) => s.wrapSelectionInFrame);
  const redo = useCanvasStore((s) => s.redo);

  const selectedElements = document
    ? selectedIds.map((id) => document.elements[id]).filter((el) => Boolean(el))
    : [];
  const hasStyledSelection = selectedElements.some(
    (el) => el && (el.type === "shape" || el.type === "connector" || el.type === "stroke" || el.type === "text" || el.type === "note")
  );
  const selectedFrames = selectedElements.filter((el): el is FrameElement => el?.type === "frame");
  const onlyFramesSelected = selectedElements.length > 0 && selectedFrames.length === selectedElements.length;
  const showStyleBar = DRAWING_TOOLS.has(activeTool) || (selectedIds.length > 0 && !onlyFramesSelected);
  const singleFrame = selectedFrames.length === 1 ? selectedFrames[0]! : null;
  const allCollapsed = selectedFrames.length > 0 && selectedFrames.every((f) => f.collapsed);

  const patchFrames = (patch: Partial<FrameElement>) => {
    if (selectedFrames.length === 0) return;
    applyOps(selectedFrames.map((f) => ({ type: "patch" as const, id: f.id, patch })));
  };
  const showAppearanceControls = DRAWING_TOOLS.has(activeTool) || hasStyledSelection;
  const showNoteSwatches =
    activeTool === "note" || selectedElements.some((el) => el?.type === "note");
  const selectedTextElements = selectedElements.filter(
    (el): el is TextElement => el?.type === "text"
  );
  const showTextControls = activeTool === "text" || selectedTextElements.length > 0;
  const activeText = selectedTextElements[0];
  const currentFontSize = activeText?.fontSize ?? style.fontSize;
  const currentFontFamily = activeText?.fontFamily ?? style.fontFamily;
  const currentBold = Boolean(activeText?.bold ?? style.bold);
  const currentItalic = Boolean(activeText?.italic ?? style.italic);
  const currentUnderline = Boolean(activeText?.underline ?? style.underline);
  const notePalette = theme === "dark" ? NOTE_COLORS_DARK : NOTE_COLORS_LIGHT;

  const patchSelected = (patch: Record<string, unknown>) => {
    if (selectedIds.length === 0 || !document) return;
    const ops = selectedIds
      .map((id) => {
        const el = document.elements[id];
        if (!el) return null;
        if ("strokeColor" in patch && (el.type === "shape" || el.type === "connector" || el.type === "stroke")) {
          return { type: "patch" as const, id, patch: { strokeColor: patch.strokeColor as string } };
        }
        if ("strokeColor" in patch && el.type === "text") {
          return { type: "patch" as const, id, patch: { color: patch.strokeColor as string } };
        }
        if ("fillColor" in patch && el.type === "shape") {
          return { type: "patch" as const, id, patch: { fillColor: patch.fillColor as string } };
        }
        if ("strokeWidth" in patch && (el.type === "shape" || el.type === "connector" || el.type === "stroke")) {
          return { type: "patch" as const, id, patch: { strokeWidth: patch.strokeWidth as number } };
        }
        if ("sketchy" in patch && (el.type === "shape" || el.type === "connector")) {
          return { type: "patch" as const, id, patch: { sketchy: patch.sketchy as boolean } };
        }
        if ("opacity" in patch) {
          return { type: "patch" as const, id, patch: { opacity: patch.opacity as number } };
        }
        if ("backgroundColor" in patch && el.type === "note") {
          return { type: "patch" as const, id, patch: { backgroundColor: patch.backgroundColor as string } };
        }
        if (el.type === "text") {
          const textPatch: Partial<TextElement> = {};
          if ("fontSize" in patch) textPatch.fontSize = patch.fontSize as number;
          if ("fontFamily" in patch) textPatch.fontFamily = patch.fontFamily as TextElement["fontFamily"];
          if ("bold" in patch) textPatch.bold = patch.bold as boolean;
          if ("italic" in patch) textPatch.italic = patch.italic as boolean;
          if ("underline" in patch) textPatch.underline = patch.underline as boolean;
          if (Object.keys(textPatch).length > 0) {
            const nextSize = textPatch.fontSize ?? el.fontSize;
            const nextBold = textPatch.bold ?? el.bold;
            const sized = measureTextBox(el.text || "Text", nextSize, nextBold);
            return { type: "patch" as const, id, patch: { ...textPatch, ...sized } };
          }
        }
        return null;
      })
      .filter((op): op is NonNullable<typeof op> => Boolean(op));
    if (ops.length > 0) applyOps(ops);
  };

  return (
    <div className="toolbar-wrap">
      {selectedFrames.length > 0 && (
        <div className="toolbar-pill" style={{ gap: 6, padding: "5px 9px" }} aria-label="Frame options">
          <span style={{ fontSize: 11.5, fontWeight: 600, color: "var(--text-secondary)", padding: "0 2px" }}>
            {singleFrame ? "Frame" : `${selectedFrames.length} frames`}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            {FRAME_COLOR_ORDER.map((c: FrameColor) => (
              <button
                key={c}
                className={`swatch-btn ${selectedFrames.every((f) => f.color === c) ? "active" : ""}`}
                style={{ background: FRAME_COLORS[c].accent }}
                onClick={() => patchFrames({ color: c })}
                title={`${c[0]!.toUpperCase()}${c.slice(1)} frame`}
                aria-label={`${c} frame colour`}
              />
            ))}
          </div>
          <div className="toolbar-divider" />
          {singleFrame && (
            <button className="icon-btn" onClick={() => setEditingId(singleFrame.id)} title="Rename frame (double-click title)">
              <Pencil size={14} />
            </button>
          )}
          <button
            className={`icon-btn ${allCollapsed ? "active" : ""}`}
            onClick={() => patchFrames({ collapsed: !allCollapsed })}
            title={allCollapsed ? "Expand frame" : "Collapse frame (hide its contents)"}
          >
            {allCollapsed ? <ChevronsUpDown size={15} /> : <ChevronsDownUp size={15} />}
          </button>
          {singleFrame && onZoomToFrame && (
            <button className="icon-btn" onClick={() => onZoomToFrame(singleFrame.id)} title="Zoom to frame (Shift+2)">
              <Focus size={15} />
            </button>
          )}
          {singleFrame && onExportFrame && (
            <button className="icon-btn" onClick={() => onExportFrame(singleFrame.id)} title="Export frame as PNG">
              <ImageDown size={15} />
            </button>
          )}
        </div>
      )}

      {selectedIds.length > 0 && selectedFrames.length === 0 && activeTool === "select" && (
        <div className="toolbar-pill" style={{ padding: "4px 6px" }}>
          <button
            className="pill-btn"
            onClick={() => {
              const id = wrapSelectionInFrame();
              if (id) setEditingId(id);
            }}
            title="Group the selection in a titled frame (Ctrl+Alt+G)"
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <Frame size={13} />
            Frame selection
          </button>
        </div>
      )}

      {showStyleBar && (
        <div className="toolbar-pill" style={{ gap: 6, padding: "5px 9px" }}>
          {showAppearanceControls && (
            <>
              <button
                className={`pill-btn ${style.sketchy ? "active" : ""}`}
                style={{ height: 26, fontSize: 11.5, padding: "0 8px" }}
                title="Toggle sketchy hand-drawn style"
                onClick={() => {
                  const next = !style.sketchy;
                  setStyle({ sketchy: next });
                  patchSelected({ sketchy: next });
                }}
              >
                <Wand2 size={13} />
                {style.sketchy ? "Sketchy" : "Clean"}
              </button>

              <div className="toolbar-divider" />
            </>
          )}

          {showAppearanceControls && showTextControls && (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 3 }}>
                <button
                  className="icon-btn"
                  style={{ height: 24, width: 24 }}
                  title="Decrease font size"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const next = Math.max(8, currentFontSize - (currentFontSize > 28 ? 4 : 2));
                    setStyle({ fontSize: next });
                    patchSelected({ fontSize: next });
                  }}
                >
                  <Minus size={12} />
                </button>
                <input
                  type="number"
                  min={8}
                  max={160}
                  value={currentFontSize}
                  title="Font size"
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    if (!Number.isFinite(parsed)) return;
                    const next = Math.max(8, Math.min(160, parsed));
                    setStyle({ fontSize: next });
                    patchSelected({ fontSize: next });
                  }}
                  style={{
                    width: 40,
                    height: 24,
                    textAlign: "center",
                    borderRadius: 6,
                    border: "1px solid var(--border-subtle)",
                    background: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                    fontSize: 11.5,
                    fontWeight: 600,
                  }}
                />
                <button
                  className="icon-btn"
                  style={{ height: 24, width: 24 }}
                  title="Increase font size"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const next = Math.min(160, currentFontSize + (currentFontSize >= 28 ? 4 : 2));
                    setStyle({ fontSize: next });
                    patchSelected({ fontSize: next });
                  }}
                >
                  <Plus size={12} />
                </button>
              </div>

              <div className="toolbar-divider" />

              <select
                value={currentFontFamily}
                title="Font family"
                onMouseDown={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const next = e.target.value as TextElement["fontFamily"];
                  setStyle({ fontFamily: next });
                  patchSelected({ fontFamily: next });
                }}
                style={{
                  height: 24,
                  borderRadius: 6,
                  border: "1px solid var(--border-subtle)",
                  background: "var(--bg-canvas)",
                  color: "var(--text-primary)",
                  fontSize: 11.5,
                  padding: "0 5px",
                  cursor: "pointer",
                }}
              >
                <option value="sans">Sans</option>
                <option value="serif">Serif</option>
                <option value="hand">Hand</option>
                <option value="mono">Mono</option>
              </select>

              <div className="toolbar-divider" />

              <button
                className={`icon-btn ${currentBold ? "active" : ""}`}
                style={{ height: 24, width: 24 }}
                title="Bold (Ctrl+B)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const next = !currentBold;
                  setStyle({ bold: next });
                  patchSelected({ bold: next });
                }}
              >
                <Bold size={13} />
              </button>
              <button
                className={`icon-btn ${currentItalic ? "active" : ""}`}
                style={{ height: 24, width: 24 }}
                title="Italic (Ctrl+I)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const next = !currentItalic;
                  setStyle({ italic: next });
                  patchSelected({ italic: next });
                }}
              >
                <Italic size={13} />
              </button>
              <button
                className={`icon-btn ${currentUnderline ? "active" : ""}`}
                style={{ height: 24, width: 24 }}
                title="Underline (Ctrl+U)"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const next = !currentUnderline;
                  setStyle({ underline: next });
                  patchSelected({ underline: next });
                }}
              >
                <Underline size={13} />
              </button>

              <div className="toolbar-divider" />
            </>
          )}

          {showAppearanceControls && !showNoteSwatches && (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                {STROKE_COLORS.map((color) => (
                  <button
                    key={color}
                    className={`swatch-btn ${style.strokeColor === color ? "active" : ""}`}
                    style={{ background: color, borderColor: "rgba(127,127,127,0.35)" }}
                    title={`Stroke ${color}`}
                    onClick={() => {
                      setStyle({ strokeColor: color });
                      patchSelected({ strokeColor: color });
                    }}
                  />
                ))}
              </div>

              {(activeTool === "rectangle" ||
                activeTool === "ellipse" ||
                activeTool === "diamond" ||
                selectedElements.some((el) => el?.type === "shape")) && (
                <>
                  <div className="toolbar-divider" />
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    {FILL_COLORS.map((fill) => (
                      <button
                        key={fill}
                        className={`swatch-btn ${style.fillColor === fill ? "active" : ""}`}
                        style={{
                          background: fill === "transparent" ? "repeating-linear-gradient(45deg, transparent, transparent 3px, rgba(127,127,127,0.35) 3px, rgba(127,127,127,0.35) 5px)" : fill,
                          borderColor: "rgba(127,127,127,0.35)",
                        }}
                        title={`Fill ${fill}`}
                        onClick={() => {
                          setStyle({ fillColor: fill });
                          patchSelected({ fillColor: fill });
                        }}
                      />
                    ))}
                  </div>
                </>
              )}

              {!showTextControls && (
                <>
                  <div className="toolbar-divider" />

                  <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                    {[1.5, 2.5, 4.5].map((w, idx) => (
                      <button
                        key={w}
                        className={`pill-btn ${style.strokeWidth === w ? "active" : ""}`}
                        style={{ height: 24, padding: "0 7px", fontSize: 11 }}
                        onClick={() => {
                          setStyle({ strokeWidth: w });
                          patchSelected({ strokeWidth: w });
                        }}
                        title={`Stroke width ${["S", "M", "L"][idx]}`}
                      >
                        {["S", "M", "L"][idx]}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {showAppearanceControls && showNoteSwatches && (
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              {notePalette.map((bg) => (
                <button
                  key={bg}
                  className={`swatch-btn ${style.noteColor === bg ? "active" : ""}`}
                  style={{ background: bg, borderColor: "rgba(127,127,127,0.35)" }}
                  title="Note color"
                  onClick={() => {
                    setStyle({ noteColor: bg });
                    patchSelected({ backgroundColor: bg });
                  }}
                />
              ))}
            </div>
          )}

          {selectedIds.length > 0 && (
            <>
              {showAppearanceControls && <div className="toolbar-divider" />}
              <button
                className="icon-btn"
                style={{ height: 26, width: 26 }}
                title="Bring forward one layer (Alt+])"
                aria-label="Bring forward"
                onClick={() => bringForward(selectedIds)}
              >
                <ArrowUp size={14} />
              </button>
              <button
                className="icon-btn"
                style={{ height: 26, width: 26 }}
                title="Send backward one layer (Alt+[)"
                aria-label="Send backward"
                onClick={() => sendBackward(selectedIds)}
              >
                <ArrowDown size={14} />
              </button>
              <button
                className="icon-btn"
                style={{ height: 26, width: 26 }}
                title="Bring to front (])"
                aria-label="Bring to front"
                onClick={() => bringToFront(selectedIds)}
              >
                <ArrowUpToLine size={14} />
              </button>
              <button
                className="icon-btn"
                style={{ height: 26, width: 26 }}
                title="Send to back ([)"
                aria-label="Send to back"
                onClick={() => sendToBack(selectedIds)}
              >
                <ArrowDownToLine size={14} />
              </button>
            </>
          )}
        </div>
      )}

      <div className="toolbar-pill" role="toolbar" aria-label="Canvas tools">
        {TOOLS.map(({ id, label, key, icon: Icon }) => (
          <button
            key={id}
            className={`icon-btn ${activeTool === id ? "active" : ""}`}
            onClick={() => setTool(id)}
            title={`${label} (${key})`}
            aria-label={label}
          >
            <Icon size={16} />
          </button>
        ))}

        <div className="toolbar-divider" />

        <button
          className="icon-btn"
          onClick={undo}
          disabled={!canUndo}
          style={{ opacity: canUndo ? 1 : 0.4 }}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
        >
          <Undo2 size={15} />
        </button>
        <button
          className="icon-btn"
          onClick={redo}
          disabled={!canRedo}
          style={{ opacity: canRedo ? 1 : 0.4 }}
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
        >
          <Redo2 size={15} />
        </button>
      </div>
    </div>
  );
}
