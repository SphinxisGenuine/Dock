import { createEmptyCanvas, type CanvasDocument, type CanvasElement } from "../shared/canvas";

/**
 * Dev helper to generate a synthetic 1,200+ mixed-element canvas document
 * for spatial-index and 60fps pan/zoom stress testing.
 */
export function buildSyntheticCanvas(count = 1200): CanvasDocument {
  const doc = createEmptyCanvas("Perf Stress Test");
  const now = new Date().toISOString();
  const cols = 40;

  for (let i = 0; i < count; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = col * 340;
    const y = row * 260;
    const id = `el-${i}`;
    let el: CanvasElement;

    const mod = i % 5;
    if (mod === 0) {
      el = {
        id,
        type: "shape",
        shapeKind: i % 3 === 0 ? "rectangle" : i % 3 === 1 ? "ellipse" : "diamond",
        x,
        y,
        width: 180,
        height: 110,
        opacity: 1,
        strokeColor: "#1f2328",
        fillColor: "#dbeafe",
        strokeWidth: 2,
        sketchy: i % 2 === 0,
        seed: i + 1,
        createdAt: now,
        updatedAt: now,
      };
    } else if (mod === 1) {
      el = {
        id,
        type: "link",
        x,
        y,
        width: 300,
        height: 150,
        opacity: 1,
        url: i % 3 === 0 ? `https://youtu.be/vid${i}` : i % 3 === 1 ? `https://reddit.com/r/dev/comments/${i}` : `https://x.com/user/status/${i}`,
        platform: i % 3 === 0 ? "youtube" : i % 3 === 1 ? "reddit" : "x",
        title: `Sample link card #${i}`,
        subtitle: i % 3 === 0 ? "YouTube" : i % 3 === 1 ? "r/dev" : "@user",
        metaStatus: "fallback",
        createdAt: now,
        updatedAt: now,
      };
    } else if (mod === 2) {
      el = {
        id,
        type: "note",
        x,
        y,
        width: 240,
        height: 160,
        opacity: 1,
        content: `# Note ${i}\n- Idea item for stress testing\n- Keyword alpha-${i}`,
        backgroundColor: "#fff7cc",
        textColor: "#1f2328",
        createdAt: now,
        updatedAt: now,
      };
    } else if (mod === 3) {
      el = {
        id,
        type: "text",
        x,
        y,
        width: 160,
        height: 36,
        opacity: 1,
        text: `Heading ${i}`,
        fontSize: 18,
        color: "#1f2328",
        align: "left",
        fontFamily: "sans",
        createdAt: now,
        updatedAt: now,
      };
    } else {
      el = {
        id,
        type: "pdf",
        x,
        y,
        width: 220,
        height: 300,
        opacity: 1,
        assetId: `pdf-asset-${i}`,
        fileName: `book-${i}.pdf`,
        title: `Book Volume ${i}`,
        pageCount: 120 + (i % 180),
        createdAt: now,
        updatedAt: now,
      };
    }

    doc.elements[id] = el;
    doc.zOrder.push(id);
  }

  return doc;
}
