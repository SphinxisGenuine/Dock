# PARKING — Project Specification

> A fast, local-first infinite canvas in the browser for collecting links, notes, images, sketches, and full PDFs—backed directly by a plain folder on your PC.

**Status:** Draft v1.0 (ready for implementation)  
**Last updated:** 2026-12-20

---

## 1. Vision & Goals

PARKING is a personal "parking lot" for ideas, research, links, screenshots, quick sketches, and long-form PDFs. Everything lives in a real folder on your computer, opens in your regular browser, stays responsive at high item counts, and treats reading PDFs like opening a clean book.

### Core Goals
- **Frictionless capture:** Drag-and-drop or paste (`Ctrl+V`) links, images, PDFs, text, and arbitrary files directly onto the canvas.
- **Expressive lightweight thinking:** Write text, create sticky notes, and draw Excalidraw-style shapes, arrows, and freehand strokes with an optional sketchy look.
- **Smart link recognition:** Show cached YouTube thumbnails, clear platform badges for Reddit and X/Twitter, and clean preview cards for general websites—with graceful offline fallback.
- **Clean book-like PDF reading:** Click any PDF on the canvas to read it inside a distraction-free book UI, either as an **in-app tab** or **popped out as a floating resizable panel** over the canvas.
- **100% local & portable:** One PC folder = one infinite canvas (`canvas.json` + `assets/`). No accounts, no cloud, no proprietary database.
- **Highly optimized:** Smooth 60fps pan/zoom and interaction with 1,000+ mixed items via a hybrid HTML5 Canvas + virtualized DOM architecture, spatial indexing, and cached thumbnails.

### Non-Goals (Out of Scope for v1)
- Cloud sync, user accounts, or real-time multiplayer collaboration.
- Multiple nested boards inside one folder (use separate folders and the folder switcher instead).
- In-PDF text highlights, ink annotations, or margin notes (planned for v2).
- Live embedded iframes for YouTube, Reddit, or X directly on the canvas surface.
- Full offline webpage HTML archiving / reader-mode scraping.
- AI tagging, OCR, or semantic search.
- Mobile-first UI (desktop browser with mouse/trackpad/keyboard is primary).

---

## 2. Architecture & Tech Stack

### Chosen Stack
- **Frontend:** React + TypeScript + Vite
- **Rendering:** Hybrid high-performance **HTML5 2D Canvas** + **virtualized DOM overlay**
- **Spatial Index:** `rbush` (R-tree) for fast viewport culling, hit-testing, and marquee selection
- **Sketchy Drawing:** `roughjs` (optional toggle for hand-drawn vs. crisp geometric strokes)
- **PDF Engine:** `pdfjs-dist` with locally bundled worker (zero external CDN requests)
- **Freehand Smoothing:** `perfect-freehand` (or equivalent tapered stroke builder)
- **Local Companion Server:** Tiny Node.js + TypeScript server (e.g., Hono or Express)
- **Image Processing:** `sharp` (auto-generating resized WebP thumbnails and previews into `assets/.cache/`)
- **Icons:** `lucide-react` (plus small inline SVG marks for YouTube, Reddit, and X badges)
- **State Management:** Lightweight external store (e.g., Zustand) with command/history stack for Undo/Redo

### Runtime Model
- Running the local command starts the tiny server bound strictly to `127.0.0.1` (default port e.g. `4310`) and serves the built frontend (or proxies Vite in dev mode).
- Accepts an optional CLI folder flag (e.g., `--dir "C:\Users\...\MyCanvas"`). If omitted, opens the last-used folder from user config, or falls back to a default folder (e.g., `~/Parking`).
- Opens cleanly in the user's normal desktop browser.

```mermaid
flowchart LR
    Browser["Browser App (React + TS)"]
    Canvas["HTML5 Canvas Layer (Grid, Shapes, Strokes, Thumbnails, Minimap)"]
    Overlay["Virtualized DOM Overlay (Active Edit, Link Badges, Sticky Cards)"]
    PDF["PDF Book Reader (In-App Tab or Floating Panel, pdf.js)"]
    Server["Local Node Server (127.0.0.1)"]
    Disk["PC Folder (canvas.json + assets/ + assets/.cache/)"]
    Web["External Web (Metadata / Thumbnail Fetch Only)"]

    Browser --> Canvas
    Browser --> Overlay
    Browser --> PDF
    Browser -- "HTTP JSON / Binary" --> Server
    Server -- "Atomic Read/Write" --> Disk
    Server -- "Optional Best-Effort" --> Web
```

---

## 3. On-Disk Storage & Folder Model

### Rule: Single Infinite Canvas per Folder
Every workspace folder is self-contained and human-readable:

```text
<your-canvas-folder>/
├── canvas.json              # Entire canvas state, elements, camera, PDF reading state
└── assets/
    ├── <assetId>.<ext>      # Original pasted/dropped images, PDFs, generic files
    ├── <assetId>.thumb.jpg  # Cached link preview thumbnails (YouTube, OG images)
    └── .cache/              # Regenerable display thumbnails (WebP mips, PDF page-1 covers)
        ├── <assetId>-sm.webp
        ├── <assetId>-md.webp
        └── <pdfId>-cover.webp
```

### App-Level Local Config
Stored outside the canvas folder (e.g., `~/.parking/config.json`):
- `recentFolders`: ordered list of `{ path, label, lastOpenedAt }`
- `lastFolderPath`: folder reopened on next launch if no `--dir` flag is provided
- `theme`: `"light" | "dark"`

### Folder Switching
- In-app **Open / Switch Folder** dialog accessible from the top bar.
- Lists recent folders with one-click switching.
- Allows typing or pasting any local folder path to open an existing canvas or initialize a new empty one (`canvas.json` + `assets/` created automatically).
- Also supports passing `--dir <path>` on server startup.

### Crash-Safe Persistence
- All writes to `canvas.json` are **atomic**: serialize pretty-printed JSON (2-space indent, git-friendly) → write to `canvas.json.tmp` in the same folder → flush → `rename` over `canvas.json`.
- Auto-save is debounced (e.g., `400ms` after edits) with an immediate flush before switching folders or on `beforeunload` / `visibilitychange`.
- File uploads (`assets/`) are written before the referencing element is committed to `canvas.json`.
- If `assets/.cache/` is deleted, the server transparently regenerates thumbnails on demand.

---

## 4. Data Schema (`canvas.json`)

```ts
export interface CanvasDocument {
  schemaVersion: 1;
  title: string;
  updatedAt: string; // ISO-8601
  camera: {
    x: number;
    y: number;
    zoom: number; // clamped, e.g. 0.1 to 5.0
  };
  preferences: {
    sketchyMode: boolean; // Excalidraw-style rough strokes vs clean geometry
    showGrid: boolean;
    showMinimap: boolean;
  };
  elements: Record<string, CanvasElement>;
  zOrder: string[]; // back-to-front element IDs
  assets: Record<string, AssetMeta>;
  pdfReadingState: Record<string, PdfReadingState>; // keyed by assetId
}

export type ElementType =
  | "shape"      // rectangle, ellipse, diamond
  | "connector"  // line, arrow
  | "stroke"     // freehand pen
  | "text"       // standalone canvas text
  | "note"       // sticky note / resizable Markdown card
  | "link"       // YouTube, Reddit, X, or generic URL card
  | "image"      // pasted or dropped image
  | "pdf"        // dropped PDF document card
  | "file";      // any other dropped file

export interface BaseElement {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number; // reserved; default 0
  opacity: number;   // 0..1
  createdAt: string;
  updatedAt: string;
}

export interface ShapeElement extends BaseElement {
  type: "shape";
  shapeKind: "rectangle" | "ellipse" | "diamond";
  strokeColor: string;
  fillColor: string; // "transparent" or hex
  strokeWidth: number;
  sketchy: boolean;
  seed: number;      // deterministic roughjs seed
  label?: string;    // optional centered short text
}

export interface ConnectorElement extends BaseElement {
  type: "connector";
  connectorKind: "line" | "arrow";
  points: Array<[number, number]>; // relative to (x, y)
  strokeColor: string;
  strokeWidth: number;
  sketchy: boolean;
  seed: number;
}

export interface StrokeElement extends BaseElement {
  type: "stroke";
  points: Array<[number, number, number?]>; // [dx, dy, pressure?] relative to (x, y)
  strokeColor: string;
  strokeWidth: number;
}

export interface TextElement extends BaseElement {
  type: "text";
  text: string;
  fontSize: number;
  color: string;
  align: "left" | "center" | "right";
  fontFamily: "sans" | "hand" | "mono";
}

export interface NoteElement extends BaseElement {
  type: "note";
  content: string; // Markdown text
  backgroundColor: string;
  textColor: string;
}

export type LinkPlatform = "youtube" | "reddit" | "x" | "generic";

export interface LinkElement extends BaseElement {
  type: "link";
  url: string;
  platform: LinkPlatform;
  title?: string;
  subtitle?: string;          // e.g. channel name, r/subreddit, @handle, domain
  description?: string;
  thumbnailAssetId?: string;  // cached image in assets/
  faviconAssetId?: string;
  metaStatus: "pending" | "ready" | "fallback";
  platformMeta?: {
    videoId?: string;
    subreddit?: string;
    handle?: string;
    postId?: string;
  };
}

export interface ImageElement extends BaseElement {
  type: "image";
  assetId: string;
  naturalWidth: number;
  naturalHeight: number;
  caption?: string;
}

export interface PdfElement extends BaseElement {
  type: "pdf";
  assetId: string;
  fileName: string;
  title?: string;
  pageCount: number;
}

export interface FileElement extends BaseElement {
  type: "file";
  assetId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export type CanvasElement =
  | ShapeElement
  | ConnectorElement
  | StrokeElement
  | TextElement
  | NoteElement
  | LinkElement
  | ImageElement
  | PdfElement
  | FileElement;

export interface AssetMeta {
  id: string;
  fileName: string;       // stored filename under assets/
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  pageCount?: number;
  createdAt: string;
}

export interface PdfReadingState {
  lastPage: number;
  viewMode: "single" | "spread";
  coverPageOffset: boolean; // true = page 1 shown solo like a book cover
  theme: "light" | "sepia" | "dark";
  zoom: number | "fit-width" | "fit-page";
  sidebarOpen: boolean;
}
```

---

## 5. Feature Specifications

### 5.1 Universal Paste & Drag-and-Drop
Supports both clipboard paste (`Ctrl+V`) and OS drag-and-drop onto any point on the canvas (placed at drop cursor or viewport center; multiple dropped items cascade/grid neatly so they never stack identically):

| Input | Behavior |
|---|---|
| **Single URL** | Creates a `link` card immediately with URL-parsed platform badge, then triggers async metadata fetch |
| **Multiple URLs** (newline-separated) | Creates a neat horizontal/grid row of `link` cards |
| **Browser link HTML drop** | Extracts `href` and anchor text as initial title |
| **Image file / clipboard screenshot** | Uploads to `assets/`, creates `image` card sized reasonably (max initial width ~480px preserving aspect ratio), generates cached WebP thumbnails |
| **PDF file** | Uploads to `assets/`, extracts page count & cover thumbnail (page 1 → `assets/.cache/`), creates crisp book-style `pdf` card |
| **Short plain text** | Creates standalone `text` element |
| **Multi-line / long text or Markdown** | Creates resizable `note` card (with quick toggle to convert between Note and plain Text) |
| **Any other file** | Saves to `assets/`, creates compact `file` card with icon, filename, size, and open/download button |

### 5.2 Smart Link Cards & Platform Detection
URL parsing happens instantaneously on the client *and* server so cards appear with zero lag. Server enrichment runs asynchronously with short timeouts and caches images locally inside `assets/`:

- **YouTube** (`youtube.com/watch`, `youtu.be`, `youtube.com/shorts`, `youtube.com/live`):
  - Extracts `videoId`.
  - Fetches title + channel via oEmbed and downloads HD thumbnail locally into `assets/`.
  - Card displays 16:9 thumbnail, subtle play glyph, small red YouTube badge, title, and channel.
  - Click opens the video externally (or quick copy-link / refresh metadata actions on hover).
- **Reddit** (`reddit.com`, `old.reddit.com`, `redd.it`):
  - Parses `r/<subreddit>` and post ID from URL immediately.
  - Displays crisp **Reddit badge/icon** and `r/<subreddit>` pill; adds fetched title and thumbnail when reachable.
- **X / Twitter** (`x.com`, `twitter.com`):
  - Parses `@handle` and status ID from URL immediately.
  - Displays crisp **X badge/icon** and `@handle` pill; attempts lightweight oEmbed title/snippet fetch when reachable.
- **Generic websites:**
  - Parses clean hostname.
  - Fetches favicon, `<title>`, `og:description`, and `og:image` (cached locally in `assets/`).
- **Graceful fallback & retry:**
  - If offline, timed out, or blocked (e.g., 403/rate limit), card sets `metaStatus: "fallback"`, retains parsed platform badge + URL/handle/subreddit, and offers a one-click **Retry preview** action on hover.

### 5.3 Drawing, Text & Notes (v1 Toolset)
Minimal floating toolbar with single-key shortcuts:

| Tool | Shortcut | Notes |
|---|---|---|
| Select / Move / Resize | `V` | Click, Shift-click, marquee drag, corner/edge resize handles |
| Pan Hand | `H` (or hold `Space`) | Smooth drag pan; middle-mouse pan always available |
| Rectangle | `R` | Supports fill, stroke, width, opacity, optional sketchy toggle |
| Circle / Ellipse | `O` | Shift-drag locks to circle |
| Diamond | `D` | Decision/flowchart box |
| Arrow | `A` | Straight/two-point arrow with clean arrowhead |
| Line | `L` | Straight connector line |
| Freehand Pen | `P` | Tapered smooth curve stroke |
| Eraser | `E` | Drag-to-erase strokes & shapes with live fade feedback |
| Canvas Text | `T` | Click anywhere to type inline; Esc commits |
| Sticky Note | `N` | Resizable Markdown card with subtle color presets |

**Style Controls:** Contextual floating bar appears when a tool or element is selected:
- **Sketchy vs. Clean** toggle (applies Excalidraw-style hand-drawn lines or sharp geometry)
- Stroke color palette (theme-aware defaults), Fill color / transparent, Stroke width (S / M / L), Opacity
- Z-order quick actions: Bring to front (`]`) / Send to back (`[`)

### 5.4 Clean Book-Like PDF Reader (Tab + Floating Panel)
Clicking a PDF card opens a clean, distraction-free book reader powered by bundled `pdfjs-dist`:

- **Default mode (Tab):** Opens as a new tab in the top tab bar right beside `Canvas` (multiple PDFs can be open simultaneously; middle-click or `×` closes a tab).
- **Pop-out mode (Floating Panel):** One-click **"Pop out"** button in the reader header turns the PDF into a **resizable, draggable floating panel** over the canvas (with quick Dock Left / Dock Right / Free Float presets) so you can read and draw/write notes side by side. A matching **"Expand to tab"** button sends it back to a full tab.
- **Book Experience:**
  - **Single-page** or **two-page book spread** toggle (with optional cover-page offset so page 1 sits alone and pages 2–3 open side by side).
  - **Reading themes:** Light (crisp paper), Sepia (warm book tint), Dark (comfortable low-glare reading).
  - **Text layer** enabled for crisp selection and copying.
  - **Collapsible Outline / Table of Contents sidebar** + direct page-number jump input + subtle progress indicator.
  - **Keyboard controls:** `←` / `→` turn pages, `Space` next page, `Home` / `End`, `+` / `-` zoom, `0` fit page, `Esc` closes floating panel (or returns focus to Canvas tab).
  - **Memory:** `lastPage`, `viewMode`, `coverPageOffset`, `theme`, and `zoom` persist per PDF in `canvas.json`.
  - **Performance:** Only renders visible page(s) + ±1 adjacent buffer page; cancels stale render tasks immediately on rapid paging/zooming.

### 5.5 Navigation, Editing & Polish
- **Zoom & Pan:** `Ctrl` + scroll wheel / trackpad pinch zooms anchored under cursor (`0.1×`–`5×`). `Shift+1` zooms to fit all content; `Shift+0` resets to `100%`.
- **Undo / Redo:** `Ctrl+Z` / `Ctrl+Shift+Z` (and `Ctrl+Y`). Pointer drags and freehand strokes coalesce into a single history step.
- **Selection & Clipboard:** Marquee drag select, Shift-click toggle, `Ctrl+A` select all, `Ctrl+D` duplicate, `Delete`/`Backspace` remove, `Ctrl+C` / `Ctrl+V` copy/paste canvas elements (or external clipboard content).
- **Quick Search (`Ctrl+K`):** Instant command/search palette indexing canvas text, sticky note content, link titles/URLs/platforms, and PDF filenames. Selecting a result smoothly pans/zooms to the item and briefly highlights it.
- **Minimap:** Collapsible corner minimap rendered on Canvas showing bounding boxes of elements and the current viewport rectangle; click or drag to jump instantly.
- **Visual Aesthetic:** Light/Dark mode toggle, subtle dot grid (fades smoothly when zoomed far out), calm rounded cards, minimal floating chrome so content stays front and center.
- **Status Indicator:** Quiet pill showing `Saved`, `Saving…`, or error/retry state—never modal popups for routine saves.

---

## 6. Performance & Optimization Strategy

| Technique | Why It Matters |
|---|---|
| **Hybrid Canvas + Virtualized DOM** | Static shapes, strokes, grid, minimap, and raster previews draw on one DPR-scaled `<canvas>`. DOM nodes mount *only* for elements intersecting the viewport (plus small overscan) that need rich text selection, Markdown, or interactive controls. |
| **Spatial Indexing (`rbush`)** | $O(\log n)$ viewport queries, pointer hit-testing, and marquee selection—no linear scan over all elements per frame. |
| **Cached Mipmap Thumbnails (`assets/.cache/`)** | Large pasted screenshots (e.g., 4K PNGs) auto-generate compact WebP thumbnails (`~320px` and `~1024px`). Canvas draws the matching tier for the current zoom and lazily loads originals only when zoomed in closely. |
| **PDF Cover Pre-rendering** | Server or first client open generates a single WebP cover for page 1 so PDF cards on the canvas never initialize `pdf.js` just to sit on the board. |
| **RAF Coalescing & Offscreen Caching** | Pan/zoom/draw updates schedule at most one `requestAnimationFrame` per frame. Rough.js drawables are memoized per element `id + seed + sketchy` so sketchy shapes don't re-jitter or recalculate each frame. |
| **Zero Inline Heavy Iframes** | YouTube/Reddit/X cards render as lightweight cached thumbnails + badges instead of spawning heavy embedded browser frames. |
| **Lazy PDF Paging** | Reader renders visible spread + ±1 buffer, releases offscreen canvases to keep RAM bounded. |

### Target Performance Budgets (v1)
- **Pan/Zoom:** Smooth 60fps (`< 16.6ms`/frame) with **1,000+ mixed elements** (including 150+ image/link cards).
- **Initial Load:** `< 1s` to interactive canvas on a typical local folder.
- **Paste / Drop Feedback:** Card placeholder appears immediately (`< 50ms`); asset upload & metadata fetch complete asynchronously.

---

## 7. Local Server API Contract

All endpoints live under `/api` on `http://127.0.0.1:<port>`:

| Method & Route | Purpose |
|---|---|
| `GET /api/canvas` | Load current folder's `canvas.json`, folder path, and preferences |
| `PUT /api/canvas` | Atomically save `canvas.json` |
| `GET /api/folders/recent` | List recent canvas folders and active folder |
| `POST /api/folders/open` | Validate/initialize and switch active folder (`{ path }`) |
| `POST /api/assets` | Multipart upload for images, PDFs, or generic files; generates cached WebP thumbnails for images; returns `AssetMeta` |
| `GET /api/assets/:id` | Stream original asset (supports HTTP Range requests for large PDFs!) |
| `GET /api/assets/:id/thumb?size=sm\|md` | Serve cached thumbnail (generates lazily if missing) |
| `POST /api/assets/:id/cover` | Upload/store generated PDF page-1 cover image in `assets/.cache/` |
| `POST /api/links/preview` | Parse URL, fetch best-effort metadata & cache thumbnail/favicon locally (`{ url }`) |
| `DELETE /api/assets/:id` | Optional cleanup endpoint for unreferenced assets |

### Local Security Guardrails
- Bind server **only** to `127.0.0.1` (never `0.0.0.0`).
- Validate every asset ID strictly (UUID/alphanumeric regex) and resolve paths with normalized containment checks to prevent path traversal.
- For `/api/links/preview`:
  - Allow only `http:` and `https:` schemes.
  - Block requests resolving to loopback, link-local, or private LAN IP ranges (SSRF protection).
  - Enforce request timeout (e.g., `6s`), redirect cap (e.g., `5`), and max response size (HTML `2MB`, thumbnail `5MB`).
- Sanitize rendered Markdown (no raw unsafe HTML execution).
- Content-Type verification + `X-Content-Type-Options: nosniff` on served files.

---

## 8. Suggested Repository Structure

```text
PARKING/
├── SPEC.md
├── package.json
├── tsconfig.json
├── vite.config.ts
├── server/
│   ├── index.ts              # Server bootstrap, CLI flags (--dir, --port), 127.0.0.1 bind
│   ├── config.ts             # ~/.parking/config.json & recent folders manager
│   ├── workspace.ts          # Atomic canvas.json read/write, folder validation/init
│   ├── assets.ts             # Upload, HTTP Range streaming, sharp thumbnail pipeline
│   ├── linkPreview.ts        # YouTube / Reddit / X / OG parser + safe local caching
│   └── security.ts           # Path containment, ID checks, SSRF guards
├── src/
│   ├── main.tsx
│   ├── App.tsx               # Shell: top bar (tabs + folder switcher), canvas/PDF host
│   ├── types/
│   │   └── canvas.ts         # Shared CanvasDocument & element types
│   ├── store/
│   │   ├── canvasStore.ts    # Zustand store, spatial index sync, selection, camera
│   │   ├── history.ts        # Undo/redo command stack
│   │   └── tabsStore.ts      # Open PDF tabs & floating panel state
│   ├── canvas/
│   │   ├── CanvasViewport.tsx # Hybrid <canvas> + virtualized DOM overlay container
│   │   ├── renderer.ts       # DPR canvas loop: grid, shapes, strokes, thumbs, handles
│   │   ├── roughCache.ts     # Memoized roughjs drawable cache
│   │   ├── spatialIndex.ts   # rbush wrapper for culling & hit-testing
│   │   ├── interactions.ts   # Pointer/wheel/drag/marquee/resize/eraser state machine
│   │   ├── ingestion.ts      # Paste & drag-and-drop parser (URL/img/PDF/text/file)
│   │   └── Minimap.tsx       # Collapsible navigation minimap
│   ├── components/
│   │   ├── TopBar.tsx        # Tabs, folder switcher, search button, theme & save pill
│   │   ├── Toolbar.tsx       # Minimal floating tool & style palette
│   │   ├── LinkCardOverlay.tsx
│   │   ├── NoteCardOverlay.tsx
│   │   ├── TextEditorOverlay.tsx
│   │   ├── PdfCardOverlay.tsx
│   │   ├── SearchPalette.tsx # Ctrl+K jump-to-item palette
│   │   └── FolderDialog.tsx  # Open/Switch PC folder with recent list
│   ├── pdf/
│   │   ├── PdfReader.tsx     # Book-style reader core (single/spread, themes, TOC, text)
│   │   ├── FloatingPdfPanel.tsx # Resizable/draggable panel wrapper over canvas
│   │   └── pdfCover.ts       # Client-side page-1 cover helper using pdfjs-dist
│   └── lib/
│       ├── api.ts            # Typed fetch wrappers for /api/*
│       ├── urlParser.ts      # Instant YouTube / Reddit / X URL detection
│       └── geometry.ts       # Bounds, hit-tests, snapping helpers
└── tests/
    ├── workspace.test.ts     # Atomic writes, schema load/save, path guards
    ├── urlParser.test.ts     # YouTube / Reddit / X / generic URL parsing
    └── spatialIndex.test.ts  # Viewport queries & marquee selection accuracy
```

---

## 9. Implementation Milestones

### Milestone 1 — Foundation & Storage
- Scaffold Vite + React + TypeScript + local Node server.
- Implement `~/.parking/config.json`, `--dir` flag, atomic `canvas.json` read/write, and `assets/` upload + Range streaming + `sharp` thumbnail generation.
- Implement Folder Switcher dialog and light/dark theme toggle.

### Milestone 2 — High-Perf Canvas Core
- Build hybrid HTML5 Canvas viewport with DPR scaling, dot grid, cursor-anchored zoom, `Space`/middle-mouse pan, and `rbush` spatial index.
- Add Undo/Redo stack, marquee multi-select, move, resize, duplicate, delete, and z-order.
- Implement drawing tools: Rectangle, Ellipse, Diamond, Arrow, Line, Freehand Pen, Eraser, Canvas Text, Sticky Note, plus Sketchy/Clean toggle.

### Milestone 3 — Ingestion & Smart Link Cards
- Wire clipboard paste (`Ctrl+V`) and OS drag-and-drop for URLs, images, PDFs, text, and arbitrary files.
- Implement URL platform parser (YouTube, Reddit, X, generic) + SSRF-safe server metadata/thumbnail fetcher with local caching and offline fallback/retry.
- Generate and cache multi-resolution WebP thumbnails for pasted images and page-1 cover thumbnails for PDFs.

### Milestone 4 — Book-Like PDF Reader (Tab + Floating Panel)
- Integrate bundled `pdfjs-dist` with Range-backed local streaming.
- Build clean book UI: single/two-page spread with cover offset, light/sepia/dark themes, text selection layer, collapsible TOC sidebar, keyboard shortcuts, and per-PDF saved reading state.
- Add seamless toggle between **In-App Tab** and **Floating Resizable Panel** (with dock left/right/float).

### Milestone 5 — Navigation & Performance Hardening
- Add `Ctrl+K` quick search / jump-to-item palette.
- Add collapsible corner minimap.
- Stress-test with a synthetic 1,000+ item canvas (mixed shapes, strokes, images, links, PDFs); verify smooth 60fps pan/zoom and bounded memory.
- Add automated unit tests for `workspace`, `urlParser`, and `spatialIndex`.

---

## 10. Verification & Acceptance Criteria

- [ ] Dropping/pasting a YouTube link renders a cached thumbnail + YouTube badge and works offline after initial fetch.
- [ ] Dropping/pasting a Reddit or X link renders the correct platform badge + `r/subreddit` or `@handle` indicator even when metadata fetching is blocked.
- [ ] Pasting a screenshot or dropping an image saves the file into `assets/`, generates `.cache/` thumbnails, and persists across server restarts.
- [ ] Drawing rectangles, circles, diamonds, arrows, freehand strokes, standalone text, and sticky notes works with both Clean and Sketchy modes and clean Undo/Redo.
- [ ] Dropping a PDF saves it to `assets/`, shows a page-1 cover card on the canvas, opens in an in-app tab on click, can pop out to a floating resizable panel over the canvas, supports single/two-page spread + light/sepia/dark themes + TOC + text selection, and remembers the last read page on reload.
- [ ] Switching folders in the UI loads/initializes a separate `canvas.json` + `assets/` folder on disk.
- [ ] Closing and restarting the server preserves all elements, camera position, and PDF reading states via atomic saves.
- [ ] Pan/zoom stays smooth with 1,000+ elements on screen (verified via browser Performance profile).
- [ ] Automated tests pass for storage safety, URL parsing, and spatial indexing.

---

## 11. Future Ideas (Post-v1)
- In-PDF highlights, bookmarks, and linked excerpt cards dropped directly onto the canvas.
- Titled Frames/sections to visually group regions of the infinite canvas.
- Endpoint snapping/binding for arrows attached to shapes & cards.
- Optional export of the canvas region to PNG/SVG.
- Asset garbage-collection command to clean orphaned files from `assets/`.
- Optional keyboard-driven radial tool menu.
