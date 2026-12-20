# PARKING — Implementation Plan

> Vertical-slice, fresh-agent-ready execution plan derived from [SPEC.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/SPEC.md).  
> **Before starting any ticket, read [state.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/state.md) first.**

---

## 1. Execution Rules

1. **Vertical slices only:** Every ticket delivers one narrow, complete, independently testable capability (code + wiring + tests) rather than horizontal layers.
2. **Backend / Frontend separation:** Every ticket is strictly tagged `[SCAFFOLD]`, `[BACKEND]`, or `[FRONTEND]`. Never mix backend and frontend implementation in the same ticket.
3. **Fresh-agent safe:** Each ticket lists exact blockers, spec sections to read, scope boundaries, files to own, and verifiable acceptance criteria.
4. **Few, deep modules with small interfaces:** Prefer deep cohesive modules (listed in Section 2) over scattering shallow helper files. Keep public interfaces tiny and well-typed.
5. **Respect blockers & update the ledger:** Only pick a ticket whose blockers are `DONE` in `state.md`. Mark it `IN_PROGRESS` before editing and `DONE` (with verification output + commit/notes) when finished.
6. **Commit per ticket:** After verifying a ticket and updating `state.md`, create a short, clear git commit before moving to the next ticket.

---

## 2. Deep Module Architecture (Small Interfaces)

### Shared Contract (`shared/`)
- **`shared/canvas.ts`** — Single source of truth for `CanvasDocument`, all `CanvasElement` variants, `AssetMeta`, `PdfReadingState`, API request/response DTOs, and `LinkPlatform`. Zero runtime dependencies.

### Backend Deep Modules (`server/`)
| Module | Owns | Public Interface (keep small) |
|---|---|---|
| `server/workspace.ts` | `~/.parking/config.json`, recent folders, path validation/containment, folder init, atomic `canvas.json` read/write (`.tmp` → flush → rename) | `initWorkspace(dir?)`, `getActiveWorkspace()`, `openFolder(path)`, `listRecentFolders()`, `loadCanvas()`, `saveCanvas(doc)` |
| `server/assets.ts` | Asset ID validation, containment checks, upload persistence, HTTP Range streaming, `sharp` WebP thumbnail cache (`sm`/`md`), PDF cover storage, optional delete | `saveAsset(file)`, `getAsset(id, rangeHeader?)`, `getThumbnail(id, size)`, `saveCover(id, buffer)`, `deleteAsset(id)` |
| `server/linkPreview.ts` | URL platform detection (YouTube/Reddit/X/generic), SSRF-safe HTTP fetching (scheme/IP/size/timeout/redirect guards), oEmbed/OG parsing, local thumbnail/favicon caching via `assets.ts` | `previewLink(url)` |
| `server/index.ts` | CLI flags (`--dir`, `--port`), `127.0.0.1` bind, thin route handlers wired to the 3 modules, static dist serving, security headers (`nosniff`) | `createServer(options)` / CLI entry |

### Frontend Deep Modules (`src/`)
| Module | Owns | Public Interface (keep small) |
|---|---|---|
| `src/lib/api.ts` | Typed fetch wrapper for all `/api/*` endpoints, uniform error handling | `api.getCanvas()`, `api.saveCanvas(doc)`, `api.getRecentFolders()`, `api.openFolder(path)`, `api.uploadAsset(file)`, `api.uploadCover(id, blob)`, `api.previewLink(url)`, `assetUrl(id)`, `thumbUrl(id, size)` |
| `src/store/canvasStore.ts` | Active `CanvasDocument`, camera, selection, active tool/style, coalesced Undo/Redo history, debounced atomic save + flush, folder switching, PDF reading state updates | `load()`, `switchFolder(path)`, `applyOps(ops, opts?)`, `undo()`, `redo()`, `setCamera(cam)`, `select(ids)`, `setTool(tool)`, `setStyle(patch)`, `updatePdfState(assetId, patch)`, `flushSave()` |
| `src/canvas/CanvasEngine.ts` | DPR `<canvas>` render loop, dot grid, `rbush` spatial index, memoized `roughjs` drawable cache, tapered freehand stroke renderer, image/cover mip loader, hit-testing, pan/zoom/marquee/move/resize/draw/erase state machine | `mount(el)`, `sync(snapshot)`, `getVisibleIds()`, `focusElement(id)`, `fitToContent()`, `resetZoom()`, `worldToScreen(p)`, `screenToWorld(p)`, `destroy()` |
| `src/canvas/ingestion.ts` | Paste & drop parsing, pure URL platform detection, cascading layout placement, optimistic card insertion + background upload/preview wiring | `ingestPaste(e, worldPoint)`, `ingestDrop(e, worldPoint)`, `retryLinkPreview(id)`, `parseUrl(raw)` |
| `src/pdf/PdfReader.tsx` | `pdfjs-dist` local worker lifecycle, render queue & stale-task cancellation, single/two-page spread with cover offset, Light/Sepia/Dark themes, text layer, TOC sidebar, keyboard nav, state persistence | `<PdfReader assetId fileName initialState mode onStateChange onToggleMode onClose />` |

---

## 3. Dependency Graph

```mermaid
flowchart TD
    T00["T-00 SCAFFOLD: Project, Structure, Shared Types, Test Harness"]
    T01["T-01 BACKEND: Workspace, Recent Folders, Atomic canvas.json"]
    T02["T-02 BACKEND: Assets, Range Streaming, WebP Thumbs, PDF Covers"]
    T03["T-03 BACKEND: SSRF-Safe Link Preview & Cached Thumbnails"]
    T04["T-04 FRONTEND: App Shell, Store, Auto-Save, Theme, Folder Dialog"]
    T05["T-05 FRONTEND: Hybrid Canvas Engine, Pan/Zoom, Spatial Index, Undo/Redo"]
    T06["T-06 FRONTEND: Drawing, Sketchy Cache, Eraser, Text, Sticky Notes"]
    T07["T-07 FRONTEND: Paste/Drop Images, Files, Text & Cached Mip Rendering"]
    T08["T-08 FRONTEND: Smart Link Cards (YouTube, Reddit, X, Generic)"]
    T09["T-09 FRONTEND: PDF Cards, Cover Gen & Book Reader (Tab + Floating)"]
    T10["T-10 FRONTEND: Ctrl+K Search, Minimap & 1,000-Item Perf Pass"]

    T00 --> T01
    T01 --> T02
    T02 --> T03
    T01 --> T04
    T04 --> T05
    T05 --> T06
    T02 --> T07
    T05 --> T07
    T03 --> T08
    T07 --> T08
    T02 --> T09
    T05 --> T09
    T07 --> T09
    T06 --> T10
    T08 --> T10
    T09 --> T10
```

**Parallelizable pairs:**
- After `T-01`: `T-02` `[BACKEND]` and `T-04` `[FRONTEND]` can run in parallel.
- After `T-02` & `T-05`: `T-03` `[BACKEND]` and `T-07` `[FRONTEND]` (and `T-06` `[FRONTEND]`) can run in parallel.
- After `T-07` & `T-03`: `T-08` `[FRONTEND]` and `T-09` `[FRONTEND]` can run in parallel.

---

## 4. Tickets

### T-00 — `[SCAFFOLD]` Project Scaffolding, Clean Structure, Shared Contracts & Harness
- **Blockers:** None
- **Must read before starting:** `SPEC.md` §§ 2, 3, 4, 7, 8
- **Goal:** Establish a clean, buildable, lintable, testable repository structure with strict TypeScript configs, Vite + local Node server dev scripts, and the single-source-of-truth contract in `shared/canvas.ts`.
- **Owns / Creates:**
  - `package.json` (scripts: `dev`, `dev:server`, `dev:web`, `build`, `start`, `typecheck`, `test`)
  - `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts` (proxy `/api` → `http://127.0.0.1:4310`)
  - `index.html`, minimal `src/main.tsx` + `src/App.tsx` (placeholder boot shell)
  - Minimal `server/index.ts` (binds `127.0.0.1:4310`, serves `GET /api/health` returning `{ ok: true }`)
  - `shared/canvas.ts` (exact schema types from `SPEC.md` § 4 + API DTO types + `createEmptyCanvas(title)` helper)
  - Directory placeholders only as needed: `server/`, `shared/`, `src/canvas/`, `src/components/`, `src/pdf/`, `src/store/`, `src/lib/`, `tests/`
  - `.gitignore` (ignores `node_modules`, `dist`, `.cache`, temp files)
  - Smoke test `tests/smoke.test.ts` verifying `vitest` runs cleanly
- **Core Dependencies to install:** `react`, `react-dom`, `zustand`, `rbush`, `roughjs`, `perfect-freehand`, `pdfjs-dist`, `lucide-react`, `hono`, `@hono/node-server`, `sharp`, plus dev deps (`typescript`, `vite`, `@vitejs/plugin-react`, `tsx`, `vitest`, `@types/*`).
- **Acceptance Criteria:**
  - [ ] `npm run typecheck` passes with strict mode on both frontend and server configs.
  - [ ] `npm test` runs Vitest and passes.
  - [ ] `npm run build` produces a clean frontend + server build without errors.
  - [ ] Starting the server binds strictly to `127.0.0.1` and `GET /api/health` returns `{ ok: true }`.
  - [ ] `shared/canvas.ts` defines all element types, `AssetMeta`, `PdfReadingState`, `CanvasDocument`, and API DTOs with zero UI/Node imports.
  - [ ] `README.md` or brief section documents exact dev/start/test commands (keep concise).

---

### T-01 — `[BACKEND]` Workspace Manager, Recent Folders & Atomic `canvas.json` Persistence
- **Blockers:** `T-00`
- **Must read before starting:** `SPEC.md` §§ 3, 4, 7; `shared/canvas.ts`
- **Goal:** Build the deep `server/workspace.ts` module and wire CLI flags (`--dir`, `--port`) + `/api/canvas` and `/api/folders/*` endpoints so any local PC folder can act as a crash-safe infinite canvas.
- **Owns / Creates:**
  - `server/workspace.ts` (deep module: manages `~/.parking/config.json`, recent folders list, path normalization/validation, initializing `canvas.json` + `assets/` + `assets/.cache/`, atomic temp→flush→rename writes, schema version check)
  - `server/index.ts` (update to accept `--dir` & `--port`, wire `GET /api/canvas`, `PUT /api/canvas`, `GET /api/folders/recent`, `POST /api/folders/open`, add `X-Content-Type-Options: nosniff` header)
  - `tests/workspace.test.ts` (uses temp directories + overridden config path; no pollution of user home)
- **Acceptance Criteria:**
  - [ ] Calling `openFolder(path)` on a brand-new folder creates `canvas.json` (valid `schemaVersion: 1`, 2-space pretty JSON), `assets/`, and `assets/.cache/`.
  - [ ] `PUT /api/canvas` writes atomically (temp file in same dir → fsync/flush → rename) and never corrupts `canvas.json` on concurrent writes (serialize writes per folder).
  - [ ] `GET /api/canvas` returns `{ folderPath, label, document }`.
  - [ ] `GET /api/folders/recent` and `POST /api/folders/open` persist and reorder `recentFolders` in the config file.
  - [ ] Invalid/non-directory paths or malformed `canvas.json` payloads return clear `400` JSON errors without overwriting existing data.
  - [ ] `--dir <path>` overrides `lastFolderPath` on startup; server stays bound strictly to `127.0.0.1`.
  - [ ] `tests/workspace.test.ts` covers init, atomic save, reload, recent folders ordering, invalid payload rejection, and missing-dir creation. All tests pass + `typecheck` passes.

---

### T-02 — `[BACKEND]` Asset Storage, HTTP Range Streaming, `sharp` WebP Thumbnails & PDF Cover Endpoint
- **Blockers:** `T-01`
- **Must read before starting:** `SPEC.md` §§ 3, 6, 7; `shared/canvas.ts`; `server/workspace.ts`
- **Goal:** Build the deep `server/assets.ts` module and wire `/api/assets/*` so images, PDFs, and arbitrary files upload safely to `assets/`, stream with HTTP Range support (crucial for large PDFs), serve cached WebP mipmaps from `assets/.cache/`, and store PDF page-1 cover thumbnails.
- **Owns / Creates:**
  - `server/assets.ts` (deep module: strict asset ID regex, resolved path containment guard, multipart/stream upload persistence, original dimensions extraction for images via `sharp`, lazy WebP thumbnail generation `sm: ~320px` and `md: ~1024px` into `assets/.cache/`, HTTP Range `206 Partial Content` streaming, `saveCover` storing `<id>-cover.webp`, `deleteAsset` cleaning original + cached files)
  - `server/index.ts` (wire `POST /api/assets`, `GET /api/assets/:id`, `GET /api/assets/:id/thumb?size=sm|md|cover`, `POST /api/assets/:id/cover`, `DELETE /api/assets/:id`)
  - `tests/assets.test.ts`
- **Acceptance Criteria:**
  - [ ] `POST /api/assets` saves uploaded file under `assets/<assetId>.<ext>`, returns `AssetMeta` (including `width`/`height` for raster images).
  - [ ] Image uploads generate `sm` and `md` WebP thumbnails in `assets/.cache/`. Deleting `assets/.cache/` and requesting `GET /api/assets/:id/thumb?size=sm` regenerates the thumbnail transparently.
  - [ ] `GET /api/assets/:id` supports `Range: bytes=start-end` returning `206 Partial Content`, `Content-Range`, `Accept-Ranges: bytes`, and correct byte slice.
  - [ ] `POST /api/assets/:id/cover` stores a cover image in `assets/.cache/<id>-cover.webp`, served via `GET /api/assets/:id/thumb?size=cover`.
  - [ ] `DELETE /api/assets/:id` removes the asset and its `.cache/` derivatives cleanly.
  - [ ] Path traversal attempts (e.g., `../canvas.json`, invalid chars in `:id`) are strictly rejected with `400`/`404`.
  - [ ] `X-Content-Type-Options: nosniff` and safe `Content-Type` headers are set.
  - [ ] `tests/assets.test.ts` passes covering upload, range streaming, thumbnail regen after cache wipe, cover upload, delete, and path traversal rejection.

---

### T-03 — `[BACKEND]` SSRF-Safe Link Metadata Preview & Local Thumbnail Caching
- **Blockers:** `T-02`
- **Must read before starting:** `SPEC.md` §§ 5.2, 7; `shared/canvas.ts`; `server/assets.ts`
- **Goal:** Build the deep `server/linkPreview.ts` module and wire `POST /api/links/preview` so YouTube, Reddit, X/Twitter, and generic URLs return parsed platform metadata and locally cached thumbnails/favicons—with strict SSRF protection and graceful offline fallback.
- **Owns / Creates:**
  - `server/linkPreview.ts` (deep module: URL platform parser for YouTube/Reddit/X/generic, SSRF guard blocking non-`http:`/`https:` schemes and DNS-resolved loopback/link-local/private IPv4+IPv6 ranges, timeout `6s`, max `5` redirects with re-validation per hop, body size caps HTML `2MB` / image `5MB`, YouTube oEmbed + cached HD thumbnail via `assets.ts`, Reddit/X oEmbed or OG best-effort fetch, generic `<title>` / `og:description` / `og:image` / favicon extraction + caching)
  - `server/index.ts` (wire `POST /api/links/preview`)
  - `tests/linkPreview.test.ts` (mocked fetch/DNS; no live internet required to pass tests)
- **Acceptance Criteria:**
  - [ ] YouTube URLs (`watch?v=`, `youtu.be/`, `shorts/`, `live/`) extract `videoId`, fetch title/channel, and cache thumbnail locally via `assets.ts` returning `thumbnailAssetId`.
  - [ ] Reddit URLs (`reddit.com`, `old.reddit.com`, `redd.it`) parse `subreddit` and `postId`; X URLs (`x.com`, `twitter.com`) parse `handle` and `postId`.
  - [ ] Generic URLs extract clean hostname, `<title>`, `og:description`, and cache `og:image`/favicon when available.
  - [ ] SSRF guards reject `file:`, `ftp:`, `javascript:`, `127.0.0.1`, `localhost`, `10.x`, `172.16-31.x`, `192.168.x`, `169.254.x`, `::1`, and redirects targeting private IPs.
  - [ ] When network fails, times out, or returns 403/429, endpoint still returns `200` with `metaStatus: "fallback"` and all URL-parsed fields intact (never crashes or returns empty blank).
  - [ ] `tests/linkPreview.test.ts` passes covering platform parsing, mocked YouTube/Reddit/X/generic success, offline fallback, and SSRF rejection.

---

### T-04 — `[FRONTEND]` App Shell, API Client, Store, Auto-Save, Theme Toggle & Folder Switcher
- **Blockers:** `T-01`
- **Must read before starting:** `SPEC.md` §§ 2, 3, 4, 5.5, 7; `shared/canvas.ts`
- **Goal:** Deliver the working frontend shell connected to the live backend workspace: loads `canvas.json`, persists changes with debounced atomic auto-save + status pill, toggles Light/Dark theme with clean CSS tokens, and lets users open/switch PC folders via recent list or path input.
- **Owns / Creates:**
  - `src/lib/api.ts` (typed fetch wrapper for all `/api/*` endpoints from `SPEC.md` § 7)
  - `src/store/canvasStore.ts` (Zustand store with `load`, `switchFolder`, `applyOps`, `setCamera`, `select`, `setTool`, `setStyle`, `updatePdfState`, debounced `400ms` auto-save, `flushSave`, save status `"idle" | "saving" | "saved" | "error"`, coalesced Undo/Redo history stack, `beforeunload`/`visibilitychange` flush)
  - `src/styles/theme.css` (clean Light/Dark CSS custom properties, subtle aesthetic, typography)
  - `src/components/TopBar.tsx` (tab strip placeholder with `Canvas` tab, folder label/switcher button, theme toggle, quiet save-status pill)
  - `src/components/FolderDialog.tsx` (recent folders list + path input to open/create a canvas folder + inline error display)
  - `src/App.tsx` (wires bootstrap load, TopBar, FolderDialog, error boundary/fallback if server unreachable)
  - `tests/canvasStore.test.ts` (tests Undo/Redo coalescing, debounce save, folder switch flush)
- **Acceptance Criteria:**
  - [ ] App boots cleanly against the local server and displays the active folder name and `Saved` status.
  - [ ] Toggling Light/Dark updates the whole UI immediately and persists across page reloads (`localStorage`).
  - [ ] Opening the Folder Switcher shows recent folders, lets the user enter a new folder path, flushes pending saves, switches cleanly, and reloads the new folder's state.
  - [ ] Debounced auto-save fires on document mutations, updates the status pill (`Saving…` → `Saved`), and shows a non-blocking retry state on error.
  - [ ] Undo/Redo stack handles single operations and coalesced batches cleanly.
  - [ ] `tests/canvasStore.test.ts`, `npm run typecheck`, and `npm run build` all pass.

---

### T-05 — `[FRONTEND]` Hybrid Canvas Engine: Pan/Zoom, Dot Grid, Spatial Index, Select/Move/Resize & Undo/Redo
- **Blockers:** `T-04`
- **Must read before starting:** `SPEC.md` §§ 2, 4, 5.3, 5.5, 6; `shared/canvas.ts`; `src/store/canvasStore.ts`
- **Goal:** Build the high-performance `CanvasEngine` core with DPR-aware HTML5 `<canvas>`, subtle fading dot grid, `rbush` spatial index, smooth cursor-anchored zoom & pan, marquee multi-select, move/resize handles, Duplicate/Delete/Select-All, and virtualized DOM overlay mounting slot.
- **Owns / Creates:**
  - `src/lib/geometry.ts` (world/screen transforms, bounding boxes, intersection, resize handle hit-testing, clamp zoom `0.1..5.0`)
  - `src/canvas/spatialIndex.ts` (`rbush` wrapper supporting upsert, remove, bulk sync, viewport query, point/rect hit-tests)
  - `src/canvas/CanvasEngine.ts` (RAF-coalesced DPR render loop, dot grid that fades cleanly when zoomed out, selection box + resize handles + marquee overlay, full pointer/wheel/keyboard state machine: `Space`-drag pan, middle-mouse pan, `H` hand tool, `V` select tool, `Ctrl`+wheel/pinch zoom at cursor, `Shift+1` fit content, `Shift+0` reset 100%, `Ctrl+D` duplicate, `Ctrl+A` select all, `Delete`/`Backspace`)
  - `src/canvas/CanvasViewport.tsx` (thin React host mounting `CanvasEngine` and exposing the viewport-culled overlay slot via `visibleIds` + camera transform wrapper)
  - `src/App.tsx` (mount `CanvasViewport`)
  - `tests/spatialIndex.test.ts` (culling, marquee query, update/remove accuracy)
- **Acceptance Criteria:**
  - [ ] Smooth cursor-anchored zoom (`0.1×`–`5×`) and pan (`Space`-drag, middle-mouse, hand tool) update camera and persist to `canvas.json`.
  - [ ] Subtle dot grid renders crisply on HiDPI/Retina displays in both Light and Dark themes and fades gracefully at low zoom.
  - [ ] Spatial index returns accurate visible element IDs in $O(\log n)$ time; DOM overlay mounts only for visible IDs + overscan margin.
  - [ ] Clicking, Shift-clicking, marquee dragging, moving, resizing, duplicating (`Ctrl+D`), and deleting elements all work and integrate as single coalesced Undo/Redo steps.
  - [ ] `Shift+1` fits all elements into view; `Shift+0` resets zoom to `100%`.
  - [ ] `tests/spatialIndex.test.ts`, `npm run typecheck`, and `npm run build` all pass.

---

### T-06 — `[FRONTEND]` Drawing & Writing Vertical Slice: Shapes, Connectors, Pen, Eraser, Text & Sticky Notes
- **Blockers:** `T-05`
- **Must read before starting:** `SPEC.md` §§ 4, 5.3, 6; `shared/canvas.ts`; `src/canvas/CanvasEngine.ts`
- **Goal:** Complete all Excalidraw-style drawing and writing tools with a memoized `roughjs` sketchy/clean toggle, tapered freehand pen (`perfect-freehand`), drag-to-erase, inline canvas text editing, resizable Markdown sticky notes, and a minimal floating Toolbar + contextual style bar.
- **Owns / Creates:**
  - `src/canvas/roughCache.ts` (memoizes `roughjs` drawables keyed by `id + seed + geometry + style + sketchy` so sketchy shapes never jitter or recompute per frame)
  - Update `src/canvas/CanvasEngine.ts` (add tools: Rectangle `R`, Ellipse `O` with Shift-circle lock, Diamond `D`, Arrow `A`, Line `L`, Pen `P`, Eraser `E` with live fade feedback, Text `T` click-to-place, Note `N` click/drag-to-place; draw shapes/connectors/strokes/static text on canvas)
  - `src/components/Toolbar.tsx` (minimal floating tool pill with single-key shortcuts + contextual style bar: Sketchy/Clean toggle, stroke color, fill color/transparent, stroke width S/M/L, opacity, z-order `[` / `]`)
  - `src/components/TextEditorOverlay.tsx` (virtualized inline `<textarea>` mounted only for actively edited text element; Esc or blur commits)
  - `src/components/NoteCardOverlay.tsx` (virtualized resizable Markdown sticky note card; safe sanitized Markdown rendering when unfocused, live edit on double-click, subtle tint presets, convert Note↔Text toggle)
  - `src/lib/markdown.ts` (tiny safe Markdown renderer without raw HTML injection)
  - `tests/roughCache.test.ts` (verifies deterministic caching & invalidation on style/geometry change)
- **Acceptance Criteria:**
  - [ ] All tools (`V`, `H`, `R`, `O`, `D`, `A`, `L`, `P`, `E`, `T`, `N`) work via both toolbar click and single-key shortcuts (shortcuts disabled while typing inside inputs/editors).
  - [ ] Sketchy toggle switches shapes/arrows smoothly between Excalidraw-style hand-drawn lines and clean geometric lines without frame-to-frame jitter.
  - [ ] Freehand pen produces smooth tapered strokes and erases cleanly with the Eraser tool.
  - [ ] Standalone text supports inline editing, font size/color/alignment; sticky notes render sanitized Markdown and persist edits across reload.
  - [ ] Contextual style bar updates selected elements and supports Bring to front (`]`) / Send to back (`[`).
  - [ ] Drawing/editing operations undo & redo cleanly and save to `canvas.json`.
  - [ ] `tests/roughCache.test.ts`, `npm run typecheck`, and `npm run build` all pass.

---

### T-07 — `[FRONTEND]` Universal Paste & Drag-and-Drop (Images, Files, Text) + Cached Mipmap Rendering
- **Blockers:** `T-02`, `T-05`
- **Must read before starting:** `SPEC.md` §§ 5.1, 6, 7; `shared/canvas.ts`; `src/canvas/CanvasEngine.ts`
- **Goal:** Enable zero-friction `Ctrl+V` paste and OS drag-and-drop onto the canvas at cursor/viewport center for images, clipboard screenshots, arbitrary files, and plain/multi-line text—rendering images directly on the HTML5 canvas via multi-resolution cached WebP thumbnails (`sm` / `md` / original).
- **Owns / Creates:**
  - `src/canvas/ingestion.ts` (handles `paste` and `drop` events, cascading placement offset for multi-item drops, optimistic placeholder creation `< 50ms`, background `api.uploadAsset`, short text → `text` element vs. long/multi-line → `note` card, arbitrary files → `file` card)
  - `src/canvas/imageCache.ts` (LRU in-memory `ImageBitmap`/image cache keyed by `assetId + tier`, picks `sm` when rendered `< 260px` wide, `md` up to `900px`, full original when zoomed closer; triggers single RAF repaint on decode)
  - Update `src/canvas/CanvasEngine.ts` (render `image` elements with crisp rounded corners + loading shimmer + aspect-locked resize; render `file` cards on canvas)
  - `src/components/FileCardOverlay.tsx` (hover open/download button for generic `file` elements)
  - `src/canvas/CanvasViewport.tsx` (bind `onDragOver`/`onDrop` with subtle drop-zone highlight and window `paste` handler when not editing text)
  - `tests/ingestion.test.ts` (text classification, multi-item cascading layout, drop parsing)
- **Acceptance Criteria:**
  - [ ] Pasting a screenshot (`Ctrl+V`) or dropping PNG/JPG/WebP/GIF/SVG uploads to `assets/`, appears immediately with placeholder feedback, and renders from cached `.cache/` thumbnails.
  - [ ] Zooming out uses `sm` thumbnails; zooming in upgrades smoothly to `md`/original without flicker or stalling pan/zoom.
  - [ ] Dropping multiple files arranges them cleanly in a non-overlapping row/grid around the drop point.
  - [ ] Pasting short single-line text creates a `text` element; multi-line/long text creates a `note` card.
  - [ ] Dropping an arbitrary file (e.g., `.zip`, `.csv`, `.txt`) saves to `assets/` and creates a clean `file` card with icon, filename, human-readable size, and download/open button.
  - [ ] Reloading the page preserves all pasted images, text, and files from disk.
  - [ ] `tests/ingestion.test.ts`, `npm run typecheck`, and `npm run build` all pass.

---

### T-08 — `[FRONTEND]` Smart Link Cards: Instant URL Parsing, YouTube Thumbnails, Reddit/X Badges & Offline Fallback
- **Blockers:** `T-03`, `T-07`
- **Must read before starting:** `SPEC.md` §§ 5.1, 5.2, 6, 7; `shared/canvas.ts`; `src/canvas/ingestion.ts`
- **Goal:** Extend ingestion and rendering so pasted/dropped URLs (single, multi-line batch, or browser HTML `<a>` drops) instantly appear as platform-aware cards—cached YouTube thumbnail + badge, crisp Reddit `r/subreddit` indicator, X `@handle` indicator, generic OG preview—and gracefully handle offline/blocked responses with a retry button.
- **Owns / Creates:**
  - `src/lib/urlParser.ts` (pure zero-dep URL extractor & platform detector for YouTube/Reddit/X/generic, handles single URL, newline-separated URLs, and HTML anchor drops)
  - Update `src/canvas/ingestion.ts` (route URL drops/pastes into instant optimistic `link` cards with `metaStatus: "pending"`, then fire `api.previewLink(url)` and patch metadata + `thumbnailAssetId`; expose `retryLinkPreview(id)`)
  - `src/components/LinkCardOverlay.tsx` (virtualized DOM overlay for visible `link` cards: crisp YouTube 16:9 cached thumbnail + play glyph + YouTube badge; Reddit icon + `r/<subreddit>` chip; X icon + `@handle` chip; generic favicon + title + domain; hover actions: Open external link, Copy URL, Retry preview on `fallback`)
  - Update `src/canvas/CanvasEngine.ts` (draw lightweight canvas placeholder frame & thumbnail preview so zoomed-out/rapid pans stay 60fps even with 150+ links)
  - `src/components/PlatformIcons.tsx` (tiny inline SVG marks for YouTube, Reddit, X)
  - `tests/urlParser.test.ts` (covers all YouTube variants, Reddit variants, X/Twitter variants, multi-URL batches, HTML anchor extraction, invalid strings)
- **Acceptance Criteria:**
  - [ ] Pasting/dropping a YouTube link renders a crisp 16:9 thumbnail cached locally in `assets/`, a small YouTube badge, title, and channel; thumbnail still displays when offline after initial fetch.
  - [ ] Pasting/dropping a Reddit link shows the Reddit indicator badge + `r/<subreddit>` chip even if metadata fetching fails or returns `fallback`.
  - [ ] Pasting/dropping an X/Twitter link shows the X indicator badge + `@handle` chip even if metadata fetching fails or returns `fallback`.
  - [ ] Generic URLs show domain, favicon, title, and cached OG image when available.
  - [ ] Dropping multiple newline-separated URLs creates a neat non-overlapping row of link cards.
  - [ ] Failed/fallback cards show a non-intrusive Retry preview button on hover that re-calls `POST /api/links/preview`.
  - [ ] `tests/urlParser.test.ts`, `npm run typecheck`, and `npm run build` all pass.

---

### T-09 — `[FRONTEND]` PDF Card Ingestion, Cover Generation & Book-Like PDF Reader (Tab + Floating Panel)
- **Blockers:** `T-02`, `T-05`, `T-07`
- **Must read before starting:** `SPEC.md` §§ 4, 5.1, 5.4, 6, 7; `shared/canvas.ts`; `src/store/canvasStore.ts`
- **Goal:** Complete the end-to-end PDF experience: dropping/pasting a `.pdf` saves it to `assets/`, generates a page-1 cover thumbnail into `assets/.cache/`, renders a crisp book-style card on the canvas, and clicking it opens a clean, distraction-free book reader (**in-app tab by default** with one-click **Pop out to floating resizable panel** over the canvas).
- **Owns / Creates:**
  - `src/pdf/pdfWorker.ts` (configures `pdfjs-dist` with locally bundled Vite worker—zero CDN calls)
  - `src/pdf/pdfCover.ts` (renders page 1 of an uploaded PDF to WebP Blob + extracts `pageCount` and optional PDF `title`, uploads cover via `api.uploadCover`)
  - Update `src/canvas/ingestion.ts` (route `.pdf` drops/pastes into `pdf` card creation + cover generation)
  - `src/components/PdfCardOverlay.tsx` (book-style canvas card showing cached page-1 cover, title/filename, page count, saved reading progress bar, single-click to open reader)
  - `src/store/tabsStore.ts` (manages open PDF tabs, active tab `canvas | <assetId>`, and popped-out floating panel state `{ assetId, rect, dock: "float" | "left" | "right" }`)
  - `src/pdf/PdfReader.tsx` (clean book UI: single-page / two-page spread toggle with cover-page offset, Light / Sepia / Dark themes, native text selection layer, collapsible Outline/TOC sidebar, direct page-jump input, keyboard nav `←`/`→`/`Space`/`Home`/`End`/`+`/`-`/`0`/`Esc`, lazy visible±1 page rendering with render-task cancellation, persists `PdfReadingState` via `canvasStore.updatePdfState`)
  - `src/pdf/FloatingPdfPanel.tsx` (draggable, resizable panel over the canvas with Dock Left / Dock Right / Free Float / Expand-to-Tab / Close controls)
  - Update `src/components/TopBar.tsx` and `src/App.tsx` (render open PDF tabs beside `Canvas` tab with close `×` / middle-click close, host active tab reader or floating panel alongside canvas)
- **Acceptance Criteria:**
  - [ ] Dropping or pasting a PDF saves it to `assets/`, displays a page-1 cover thumbnail + page count on the canvas, and never loads full `pdf.js` just to display the card after reload.
  - [ ] Clicking a PDF card opens it in a new **in-app tab** beside `Canvas` using local HTTP Range streaming (works completely offline, zero CDN requests).
  - [ ] Clicking **Pop out** turns the reader into a draggable, resizable **floating panel** over the canvas with Dock Left / Dock Right / Expand-to-Tab buttons so the user can read and draw/write notes simultaneously.
  - [ ] Reader supports Single-page vs. Two-page book spread with cover-page offset toggle, Light/Sepia/Dark themes, selectable text layer, collapsible Outline/TOC sidebar, and keyboard navigation.
  - [ ] Last read page, spread mode, cover offset, theme, and zoom persist per PDF in `canvas.json` and restore accurately after page/server reload.
  - [ ] Rapid page turns or zoom changes cancel stale PDF render tasks cleanly without flickering or leaking memory.
  - [ ] `npm run typecheck` and `npm run build` pass.

---

### T-10 — `[FRONTEND]` Quick Search Palette (`Ctrl+K`), Collapsible Minimap & 1,000-Item Performance Pass
- **Blockers:** `T-06`, `T-08`, `T-09`
- **Must read before starting:** `SPEC.md` §§ 5.5, 6, 10; `src/canvas/CanvasEngine.ts`; `src/store/canvasStore.ts`
- **Goal:** Finish the v1 polish and verify performance budgets: add the `Ctrl+K` jump-to-item search palette, collapsible corner minimap, and run a 1,000-item synthetic stress benchmark fixing any real frame-time hotspots discovered.
- **Owns / Creates:**
  - `src/components/SearchPalette.tsx` (`Ctrl+K` modal searching text elements, sticky note content, link titles/URLs/platforms/subreddits/handles, PDF filenames/titles, file names; keyboard arrow selection; Enter pans/zooms smoothly via `CanvasEngine.focusElement` and flashes a brief highlight ring)
  - `src/canvas/Minimap.tsx` (collapsible corner `<canvas>` minimap showing element bounds + viewport rectangle; click or drag to jump camera; persists `preferences.showMinimap`)
  - Update `src/components/TopBar.tsx` and `src/App.tsx` (wire Search trigger button + `Ctrl+K` shortcut + Minimap toggle)
  - `tests/perf.seed.ts` (dev helper script/function to generate a synthetic 1,000+ mixed-element `canvas.json` for manual/automated profiling—never auto-loaded)
  - Any targeted hot-path optimizations strictly justified by profiling (record measured numbers in `state.md`)
- **Acceptance Criteria:**
  - [ ] `Ctrl+K` opens the search palette, filters instantly across text, notes, links (including platform/subreddit/handle), PDFs, and files, and jumps smoothly to the selected element with a brief visual highlight.
  - [ ] Collapsible minimap accurately tracks viewport & elements and supports click/drag navigation; toggle persists in `canvas.json`.
  - [ ] Stress-tested with a 1,000+ mixed-element canvas; frame times during pan/zoom are measured and recorded in `state.md` (target `< 16.6ms`/frame / 60fps).
  - [ ] All unit tests (`npm test`), `npm run typecheck`, and `npm run build` pass cleanly.
  - [ ] All acceptance criteria in `SPEC.md` § 10 are checked off or any remaining gap is explicitly noted in `state.md`.
