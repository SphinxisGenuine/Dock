# PARKING — Agent State & Ledger (`state.md`)

> **STOP — READ THIS FILE FIRST** before touching any code.  
> This is the single source of truth for project progress across chat sessions and agents.

---

## 1. Fresh-Agent Startup Protocol

1. **Read this file (`state.md`)** completely to see what is `DONE`, `IN_PROGRESS`, and `READY`.
2. **Pick one ticket** from the ledger below whose status is `TODO` and whose **all blockers are `DONE`**. Never mix backend and frontend in the same ticket.
3. **Read the required files** listed in that ticket's entry inside [IMPLEMENTATION_PLAN.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/IMPLEMENTATION_PLAN.md) and the referenced sections of [SPEC.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/SPEC.md).
4. **Claim the ticket** by updating its row in Section 3 to `IN_PROGRESS` (and note your session/agent label) before editing code.
5. **Respect deep module boundaries** (Section 4). Extend the designated deep module instead of spawning shallow helper files.
6. **Verify thoroughly** against every acceptance criterion in the ticket (`npm run typecheck`, `npm test`, `npm run build`, plus any ticket-specific checks).
7. **Update this ledger before finishing your turn:**
   - Set the ticket status to `DONE` (or `BLOCKED` with exact reason if stuck).
   - Update **Current Snapshot** (Section 2) so the next agent knows immediately what is newly unblocked.
   - Append a concise entry to **Session Handoff Log** (Section 6) with files changed, verification results, and any gotchas/notes.
8. **Commit after every completed ticket:** Stage all ticket changes (including the `state.md` update) and create a short, clear git commit (e.g. `feat(T-01): add workspace manager and atomic canvas saves`).

---

## 2. Current Snapshot

- **Project phase:** All v1 + post-v1 tickets complete (`T-00` through `T-21` done & committed).
- **Completed tickets:** `22 / 22`
- **In progress:** None
- **Next ready ticket(s):** None — ready for live browser verification.
- **Known blockers / risks:** None yet.
- **Key documents:**
  - [SPEC.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/SPEC.md) — Product & technical specification
  - [IMPLEMENTATION_PLAN.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/IMPLEMENTATION_PLAN.md) — Detailed vertical-slice tickets & acceptance criteria

---

## 3. Ticket Ledger

Status values: `TODO` | `IN_PROGRESS` | `BLOCKED` | `DONE`

| ID | Type | Title | Blockers | Status | Agent / Session | Verified | Spec Refs |
|---|---|---|---|---|---|---|---|
| `T-00` | `[SCAFFOLD]` | Project scaffolding, structure, `shared/canvas.ts`, harness | None | `DONE` | Agent Session 1 | `typecheck`, `test` (1/1), `build`, `/api/health` | `SPEC.md` §§ 2, 3, 4, 7, 8 |
| `T-01` | `[BACKEND]` | Workspace manager, recent folders & atomic `canvas.json` | `T-00` | `DONE` | Agent Session 1 | `typecheck`, `test` (6/6), `build` | `SPEC.md` §§ 3, 4, 7 |
| `T-02` | `[BACKEND]` | Asset storage, HTTP Range streaming, WebP thumbs & PDF covers | `T-01` | `DONE` | Agent Session 1 | `typecheck`, `test` (10/10), `build` | `SPEC.md` §§ 3, 6, 7 |
| `T-03` | `[BACKEND]` | SSRF-safe link preview & local thumbnail caching | `T-02` | `DONE` | Agent Session 1 | `typecheck`, `test` (15/15), `build` | `SPEC.md` §§ 5.2, 7 |
| `T-04` | `[FRONTEND]` | App shell, API client, store, auto-save, theme & folder dialog | `T-01` | `DONE` | Agent Session 1 | `typecheck`, `test` (18/18), `build` | `SPEC.md` §§ 2, 3, 4, 5.5, 7 |
| `T-05` | `[FRONTEND]` | Hybrid Canvas engine, pan/zoom, spatial index & Undo/Redo | `T-04` | `DONE` | Agent Session 1 | `typecheck`, `test` (22/22), `build` | `SPEC.md` §§ 2, 4, 5.3, 5.5, 6 |
| `T-06` | `[FRONTEND]` | Drawing & writing: shapes, sketchy cache, pen, eraser, text, notes | `T-05` | `DONE` | Agent Session 1 | `typecheck`, `test` (23/23), `build` | `SPEC.md` §§ 4, 5.3, 6 |
| `T-07` | `[FRONTEND]` | Universal paste/drop (images, files, text) & cached mip rendering | `T-02`, `T-05` | `DONE` | Agent Session 1 | `typecheck`, `test` (26/26), `build` | `SPEC.md` §§ 5.1, 6, 7 |
| `T-08` | `[FRONTEND]` | Smart link cards (YouTube, Reddit, X, generic) & offline fallback | `T-03`, `T-07` | `DONE` | Agent Session 1 | `typecheck`, `test` (30/30), `build` | `SPEC.md` §§ 5.1, 5.2, 6, 7 |
| `T-09` | `[FRONTEND]` | PDF cards, cover gen & book reader (tab + floating panel) | `T-02`, `T-05`, `T-07` | `DONE` | Agent Session 1 | `typecheck`, `test` (30/30), `build` | `SPEC.md` §§ 4, 5.1, 5.4, 6, 7 |
| `T-10` | `[FRONTEND]` | `Ctrl+K` search palette, minimap & 1,000-item perf pass | `T-06`, `T-08`, `T-09` | `DONE` | Agent Session 1 | `typecheck`, `test` (31/31), `build`, live server probe | `SPEC.md` §§ 5.5, 6, 10 |
| `T-11` | `[BACKEND]` | High-priority security hardening (CSRF/Host/Origin + pinned-IP SSRF + IPv6 + body timeout + SVG block) | `T-03` | `DONE` | Agent Session 1 | `typecheck`, `test` (32/32), `build:server` | `SPEC.md` § 7 |
| `T-12` | `[FRONTEND]` | High-priority perf fixes (diff undo/redo, decoupled camera, minimap offscreen cache, dot-grid pattern, stroke `Path2D` cache) | `T-10` | `DONE` | Agent Session 1 | `typecheck`, `test` (34/34), `build` | `SPEC.md` § 6 |
| `T-13` | `[BACKEND]` | Med+low fixes (SVG sandbox CSP, attachment disposition, `realpath` checks, `assetFileCache`, body limits, `fsync`, 40MP cap, slim save response, `dist/` relative path + immutable cache, URL validation, safe entities) | `T-11` | `DONE` | Agent Session 1 | `tsc:server`, BE tests (16/16), `build:server` | `SPEC.md` §§ 6, 7 |
| `T-14` | `[FRONTEND]` | Med+low fixes ($O(k\log k)$ z-order culling, `Map` LRU `ImageCache`, memoized overlays + Markdown, `LinkCardOverlay` hover fix, `PdfReader` resize debounce + `page.cleanup` + parallel TOC + floating key scoping, safe URL guards, sequential PDF drop, cache reset on folder switch) | `T-12`, `T-13` | `DONE` | Agent Session 1 | `typecheck`, `test` (35/35), `build` | `SPEC.md` §§ 5.2, 5.4, 6 |
| `T-15` | `[FRONTEND]` | Curved arrows, side anchor binding, connector resize bugfix & layer up/down controls | `T-14` | `DONE` | Agent Session 1 | `typecheck`, `test` (38/38), `build` | `SPEC.md` §§ 4, 5.3 |
| `T-16` | `[BACKEND]` | Fix Node 20/22 `pinnedHttpGet` `{ all: true }` lookup bug breaking YouTube/link thumbnails | `T-11` | `DONE` | Agent Session 1 | `typecheck`, `linkPreview.test` (6/6), `build:server` | `SPEC.md` § 5.2 |
| `T-17` | `[FRONTEND]` | Fix blurry PDF text on zoom (HiDPI `transform`, 2x–3x oversampling, integer CSS px, `Ctrl`+wheel vector zoom, `--scale-factor`) | `T-09` | `DONE` | Agent Session 1 | `typecheck`, `build:web` | `SPEC.md` § 5.4 |
| `T-18` | `[FRONTEND]` | Text formatting: font size controls + corner-handle scaling, `Sans`/`Serif`/`Hand`/`Mono` fonts, Bold/Italic/Underline (`Ctrl+B/I/U`) | `T-06` | `DONE` | Agent Session 1 | `typecheck`, `test` (39/39), `build:web` | `SPEC.md` § 5.3 |
| `T-19` | `[FRONTEND]` | Double-buffered offscreen PDF rendering to eliminate white flash/glitter during zoom | `T-17` | `DONE` | Agent Session 1 | `typecheck`, `build:web` | `SPEC.md` § 5.4 |
| `T-20` | `[BACKEND]` | In-place README/Markdown save (`PUT /api/assets/:id`, `no-cache`), GitHub URL parsing & rich X post previews (syndication text + media thumbnail + oEmbed fallback) | `T-16` | `DONE` | Agent Session 1 | `tsc:server`, BE tests (18/18), `build:server` | `SPEC.md` §§ 5.2, 7 |
| `T-21` | `[FRONTEND]` | Fix PDF book-spread edge clipping, add GitHub-flavored README viewer (read-only default + Edit/Save + tab/floating panel) & distinct README canvas cards, add GitHub & rich X link cards | `T-20` | `DONE` | Agent Session 1 | `typecheck`, `test` (41/41), `build` | `SPEC.md` §§ 5.2, 5.4 |

> **Parallelism note:** Once `T-01` is `DONE`, `T-02` (`[BACKEND]`) and `T-04` (`[FRONTEND]`) can run in parallel. Once `T-02` & `T-05` are `DONE`, `T-03`, `T-06`, and `T-07` can run in parallel. Once `T-03` & `T-07` are `DONE`, `T-08` and `T-09` can run in parallel.

---

## 4. Module Ownership & Interface Guardrails

Do not duplicate these responsibilities or widen interfaces unnecessarily.

| Layer | File | Core Responsibility |
|---|---|---|
| Shared | `shared/canvas.ts` | Single source of truth for schema types & API DTOs (zero runtime deps) |
| Backend | `server/workspace.ts` | Config (`~/.parking/config.json`), recent folders, path validation, atomic `canvas.json` R/W |
| Backend | `server/assets.ts` | Asset ID validation, uploads, Range streaming, `sharp` WebP thumbs, PDF cover storage, delete |
| Backend | `server/linkPreview.ts` | Platform parsing + SSRF-safe metadata fetch + local caching via `assets.ts` |
| Backend | `server/index.ts` | Thin Hono HTTP router + `--dir`/`--port` flags + `127.0.0.1` bind + static serving |
| Frontend | `src/lib/api.ts` | Typed HTTP client for `/api/*` |
| Frontend | `src/store/canvasStore.ts` | Document state, camera, selection, Undo/Redo, debounced auto-save, PDF reading state |
| Frontend | `src/canvas/CanvasEngine.ts` | DPR `<canvas>` renderer, `rbush` index, `roughjs` cache, image mips, pointer/wheel/key FSM |
| Frontend | `src/canvas/ingestion.ts` | Universal paste/drop handler, placement cascade, upload/preview wiring |
| Frontend | `src/pdf/PdfReader.tsx` | `pdfjs-dist` local book reader (single/spread, cover offset, themes, text layer, TOC, persistence) |

---

## 5. Locked Architectural Decisions (Do Not Re-Litigate)

- **Local-only browser app + tiny Node server** (Hono) bound strictly to `127.0.0.1`.
- **Single infinite canvas per PC folder:** `canvas.json` + `assets/` + `assets/.cache/`. Folder switching via CLI `--dir` or in-app dialog with recent folders.
- **Hybrid rendering:** HTML5 2D `<canvas>` + virtualized DOM overlay only for visible interactive elements.
- **Visual style:** Clean Light/Dark toggle, subtle dot grid, optional Excalidraw-style sketchy stroke toggle.
- **PDF reader:** Opens in an **in-app tab** by default with a one-click toggle to **pop out into a floating resizable panel** over the canvas. Bundled `pdfjs-dist` worker (zero CDN calls).
- **Link cards:** Server fetches best-effort metadata & caches thumbnails locally; graceful offline fallback with URL-parsed YouTube/Reddit/X indicators. No heavy inline iframes on the canvas.
- **Environment note:** User OS is Windows (PowerShell 5.1). Keep paths OS-agnostic using Node `path` helpers (`path.join`, `path.resolve`, `path.normalize`) and avoid POSIX-only shell assumptions in `package.json` scripts.

---

## 6. Session Handoff Log

*(Append newest entry at the bottom after completing or pausing a ticket.)*

### 2026-12-20 — Planning & Ledger Initialization
- **Completed:** Created [SPEC.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/SPEC.md), [IMPLEMENTATION_PLAN.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/IMPLEMENTATION_PLAN.md), and [state.md](file:///C:/Users/Visuruthik/PROGRAMMING/PARKING/state.md).
- **Repo state:** Empty except `.git` and the 3 markdown docs above (committed in `764a0e6`).

### 2026-12-20 — `T-00` `[SCAFFOLD]` Completed
- **Changes:** Added `package.json`, `tsconfig.json`, `tsconfig.server.json`, `vite.config.ts`, `index.html`, `.gitignore`, `README.md`, `shared/canvas.ts`, `server/index.ts`, `src/main.tsx`, `src/App.tsx`, `tests/smoke.test.ts`. Installed all dependencies (`package-lock.json`). Added per-ticket git commit rule to `state.md` and `IMPLEMENTATION_PLAN.md`.
- **Verification:** `npm run typecheck` (passed), `npm test` (1/1 passed), `npm run build` (`dist/` 610ms + `dist-server/index.js` 12ms), `GET http://127.0.0.1:4310/api/health` → `{"ok":true}`.
- **Notes:** Node `v22.18.0`, npm `10.9.3`. Server builds with `esbuild` (`--packages=external`) so extensionless TS imports work cleanly in both `server/` and `shared/`.
- **Next ready ticket:** `T-01` `[BACKEND]`.

### 2026-12-20 — `T-01` `[BACKEND]` Completed
- **Changes:** Added deep `server/workspace.ts` (`WorkspaceManager` with `~/.parking/config.json`, recent folders tracking/reordering, folder validation/init, atomic temp→fsync→rename writes with per-file serialization, schema validation). Updated `server/index.ts` with `--dir`/`--port` CLI flags and `/api/canvas`, `/api/folders/recent`, `/api/folders/open`. Added `tests/workspace.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (6/6 passed), `npm run build` (`dist/` 589ms + `dist-server/index.js` 13ms).

### 2026-12-20 — `T-02` `[BACKEND]` Completed
- **Changes:** Added deep `server/assets.ts` (`AssetStore` with strict asset ID validation, path containment, atomic writes, `sharp` WebP thumbnail generation `sm`/`md` with lazy regen after cache wipe, HTTP Range `206` streaming, `saveCover`, `deleteAsset`). Wired `/api/assets*` routes in `server/index.ts`. Added `tests/assets.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (10/10 passed), `npm run build` (`dist/` 568ms + `dist-server/index.js` 17ms).
- **Next ready tickets:** `T-03` `[BACKEND]` and `T-04` `[FRONTEND]`.

### 2026-12-20 — `T-03` `[BACKEND]` Completed
- **Changes:** Added deep `server/linkPreview.ts` (`LinkPreviewService` + `parseLinkUrl` + `isPrivateOrReservedIp` with strict SSRF protection, scheme/DNS/redirect/size/timeout guards, YouTube oEmbed + cached thumbnail, X oEmbed, generic OG/favicon extraction + caching, graceful `metaStatus: "fallback"` offline handling). Wired `POST /api/links/preview` in `server/index.ts`. Added `tests/linkPreview.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (15/15 passed), `npm run build` (`dist/` 689ms + `dist-server/index.js` 41ms).
- **Next ready ticket:** `T-04` `[FRONTEND]` (all backend tickets complete).

### 2026-12-20 — `T-04` `[FRONTEND]` Completed
- **Changes:** Added `src/lib/api.ts`, `src/store/canvasStore.ts` (Zustand, coalesced Undo/Redo, debounced `400ms` auto-save, `flushSave`, theme persistence, PDF reading state), `src/styles/theme.css`, `src/components/TopBar.tsx`, `src/components/FolderDialog.tsx`, updated `src/App.tsx` and `src/main.tsx`. Added `tests/canvasStore.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (18/18 passed), `npm run build` (`dist/` 5.88s + `dist-server/index.js` 53ms).
- **Next ready ticket:** `T-05` `[FRONTEND]`.

### 2026-12-20 — `T-05` `[FRONTEND]` Completed
- **Changes:** Added `src/lib/geometry.ts` (transforms, bounds, cursor-anchored zoom, hit tests, aspect-locked resize), `src/canvas/spatialIndex.ts` (`rbush` wrapper with fast sync/upsert/remove/query), deep `src/canvas/CanvasEngine.ts` (RAF-coalesced DPR canvas, fading dot grid, marquee/move/resize/pan/zoom/keyboard shortcuts, focus highlight ring), `src/canvas/CanvasViewport.tsx` (virtualized DOM overlay slot). Mounted in `src/App.tsx`. Added `tests/spatialIndex.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (22/22 passed), `npm run build` (`dist/` 6.63s + `dist-server/index.js` 25ms).
- **Next ready tickets:** `T-06`, `T-07` (`[FRONTEND]`).

### 2026-12-20 — `T-06` `[FRONTEND]` Completed
- **Changes:** Added `src/canvas/roughCache.ts`, `src/lib/markdown.tsx` (zero-raw-HTML React Markdown renderer), `src/components/Toolbar.tsx`, `src/components/TextEditorOverlay.tsx`, `src/components/NoteCardOverlay.tsx`, and extended `src/canvas/CanvasEngine.ts` with all 11 tools, `roughjs` sketchy/clean shapes & arrows, `perfect-freehand` strokes, drag-to-erase preview, and double-click text/note editing. Added `tests/roughCache.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (23/23 passed), `npm run build` (`dist/` 4.06s + `dist-server/index.js` 18ms).
- **Next ready ticket:** `T-07` `[FRONTEND]`.

### 2026-12-20 — `T-07` `[FRONTEND]` Completed
- **Changes:** Added `src/canvas/imageCache.ts` (LRU multi-tier `sm`/`md`/`orig` mip cache), `src/canvas/ingestion.ts` (paste/drop images, files, short text vs Markdown notes, URL/PDF registration hooks), `src/components/FileCardOverlay.tsx`, drop-zone highlight & paste binding in `src/canvas/CanvasViewport.tsx`, and mipmap image drawing in `src/canvas/CanvasEngine.ts`. Added `tests/ingestion.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (26/26 passed), `npm run build` (`dist/` 3.87s + `dist-server/index.js` 15ms).
- **Next ready tickets:** `T-08`, `T-09` (`[FRONTEND]`).

### 2026-12-20 — `T-08` `[FRONTEND]` Completed
- **Changes:** Added `src/lib/urlParser.ts`, `src/components/PlatformIcons.tsx`, `src/components/LinkCardOverlay.tsx` (YouTube cached 16:9 thumbnail + badge, Reddit `r/subreddit` badge, X `@handle` badge, generic favicon/OG preview, offline retry & copy/open hover actions). Wired `ingestUrls` + `retryLinkPreview` into `src/canvas/ingestion.ts` and mounted overlay in `src/App.tsx`. Added `tests/urlParser.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (30/30 passed), `npm run build` (`dist/` 4.36s + `dist-server/index.js` 14ms).
- **Next ready ticket:** `T-09` `[FRONTEND]`.

### 2026-12-20 — `T-09` `[FRONTEND]` Completed
- **Changes:** Added `src/vite-env.d.ts`, `src/pdf/pdfWorker.ts` (bundled `pdfjs-dist` worker, zero CDN), `src/pdf/pdfCover.ts`, `src/store/tabsStore.ts`, `src/components/PdfCardOverlay.tsx`, `src/pdf/PdfReader.tsx` (single/spread with cover offset, Light/Sepia/Dark themes, selectable text layer, collapsible TOC sidebar, keyboard nav, render cancellation, persisted reading state), `src/pdf/FloatingPdfPanel.tsx` (draggable, resizable, dock left/right/float/expand), registered PDF ingestion in `src/canvas/ingestion.ts`, and wired tab/floating host in `src/App.tsx`.
- **Verification:** `npm run typecheck` (passed), `npm test` (30/30 passed), `npm run build` (`dist/` 8.27s incl. local `pdf.worker.min.mjs` + `dist-server/index.js` 21ms).
- **Next ready ticket:** `T-10` `[FRONTEND]`.

### 2026-12-20 — `T-10` `[FRONTEND]` Completed (All v1 Tickets Done)
- **Changes:** Added `src/components/SearchPalette.tsx` (`Ctrl+K` jump-to-item palette across text, notes, links/platforms/subreddits/handles, PDFs, and files), `src/canvas/Minimap.tsx` (collapsible corner navigation minimap), `tests/perf.seed.ts` & `tests/perf.test.ts` (1,200-item mixed-canvas benchmark). Added production static `dist/` serving fallback in `server/index.ts` and optional `PARKING_CONFIG` env override in `server/workspace.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (10/10 files, 31/31 tests passed; `perf.test.ts` 1,200-item sync + 60 viewport queries + search index completed in 31ms), `npm run build` (`dist/` 8.35s + `dist-server/index.js` 23ms), live server probe (`GET /` 200, `/api/health` `{ok:true}`, `/api/canvas` initialized `schemaVersion: 1`).
### 2026-12-20 — `T-11` `[BACKEND]` Completed (High-Priority Security Hardening)
- **Changes:** Added `Host`, `Origin`, `Sec-Fetch-Site`, and `Content-Type: application/json` guards in `server/index.ts` (blocks DNS-rebinding & simple-request CSRF). Hardened `server/linkPreview.ts` with full IPv6 expansion (blocks hex `::ffff:7f00:1`, `::127.0.0.1`, NAT64 `64:ff9b::`, 6to4 `2002::`, and remaining reserved IPv4 ranges), pinned-IP `http`/`https` requests eliminating DNS-rebinding TOCTOU, timeout held through full body read, and remote SVG rejection. Added regression tests in `tests/linkPreview.test.ts` and `tests/workspace.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (10/10 files, 32/32 passed), `npm run build:server` (`dist-server/index.js` 48.6kb).
- **Next ticket:** `T-12` `[FRONTEND]` (high-priority performance fixes).

### 2026-12-20 — `T-12` `[FRONTEND]` Completed (High-Priority Performance Fixes)
- **Changes:** Replaced full-map Undo/Redo snapshots with diff-based `HistoryEntry` (only touched element IDs + optional `zOrder` diff) in `src/store/canvasStore.ts`. Decoupled `camera` from `document` with `1500ms` camera save debounce and imperative `CanvasViewport` transform subscription (zero React overlay re-renders on pan/zoom). Rewrote `src/canvas/Minimap.tsx` with single-size backing canvas + cached offscreen elements bitmap. Replaced `CanvasEngine.drawDotGrid` nested `fillRect` loop with cached `CanvasPattern` tile and added memoized `Path2D` cache for `perfect-freehand` strokes. Added 2 regression tests in `tests/canvasStore.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (10/10 files, 34/34 passed), `npm run build` (`dist/` 9.94s + `dist-server/index.js` 48.6kb).

### 2026-12-20 — `T-13` `[BACKEND]` Completed (Medium + Low Security & Perf Fixes)
- **Changes:** Added `SaveCanvasResponse` (`{ ok, label, updatedAt }`) in `shared/canvas.ts` & `server/workspace.ts`, plus per-element & `link.url` `http:`/`https:` validation and `zOrder` deduping. Hardened `server/assets.ts` with `Content-Security-Policy: sandbox`, `Content-Disposition: attachment` for non-inline assets (incl. `.svg`), `fs.realpath` containment checks, `fsync` in `atomicWriteBinary`, `sharp` `limitInputPixels: 40_000_000`, and in-memory `fileIndex` eliminating repeated `readdir()` scans. Updated `server/index.ts` with `413` body limits (25MB canvas, 250MB asset, 5MB cover), module-relative `distDir`, `realpath` static check, and `immutable` cache headers for `/assets/*`. Clamped HTML numeric entity decoding in `server/linkPreview.ts`. Added SVG sandbox, slim PUT, and `javascript:` URL rejection tests.
- **Verification:** `tsc -p tsconfig.server.json --noEmit` (passed), BE tests (3/3 files, 16/16 passed), `npm run build:server` (`dist-server/index.js` 53.7kb).
- **Next ticket:** `T-14` `[FRONTEND]`.

### 2026-12-20 — `T-14` `[FRONTEND]` Completed (Medium + Low Perf, Security & UX Fixes)
- **Changes:** Updated `src/lib/api.ts` for slim `SaveCanvasResponse`. Added `isSafeExternalUrl` in `src/lib/urlParser.ts` and guarded `LinkCardOverlay` + `App.tsx` `window.open`. Upgraded `src/canvas/imageCache.ts` to $O(1)$ `Map`-order LRU clearing `img.src` on eviction. Updated `src/canvas/CanvasEngine.ts` with `zIndexMap` ($O(k\log k)$ visible sort), `clearCaches()` on folder switch, and canvas-driven `hoveredId` so `LinkCardOverlay` hover actions trigger reliably. Wrapped all 4 card overlays in `React.memo` and memoized Markdown in `NoteCardOverlay`. Updated `src/pdf/PdfReader.tsx` with `120ms` debounced `ResizeObserver`, `page.cleanup()`, parallel TOC resolution, and focus/hover-scoped floating keyboard shortcuts. Sequenced PDF upload before cover extraction in `src/canvas/ingestion.ts`. Updated tests (`tests/urlParser.test.ts`, `tests/canvasStore.test.ts`).
- **Verification:** `npm run typecheck` (passed), `npm test` (10/10 files, 35/35 passed), `npm run build` (`dist/` 11.09s + `dist-server/index.js` 53.7kb).

### 2026-12-20 — `T-15` `[FRONTEND]` Completed (Curved Arrows, Anchor Binding & Layer Controls)
- **Changes:** Extended `ConnectorElement` in `shared/canvas.ts` with `curveOffset`, `startBinding`, and `endBinding`. Added `getConnectorGeometry`, `getAnchorPoints`, `findNearestAnchor`, `hitTestConnectorHandle`, `hitTestAnchorPoint`, `computeCurveOffsetFromPoint`, and `syncBoundConnectors` in `src/lib/geometry.ts` (fixed bounds & quadratic Bezier hit-testing). Upgraded `src/canvas/roughCache.ts` with `generator.curve` for sketchy curved arrows. Fixed connector resize/jump/disappear bug in `src/canvas/CanvasEngine.ts` (connectors now use dedicated start/curve/end circular handles instead of box `resizeRect`, fixed stale `document.camera` cursor zoom ref), added 4 circular side anchor dots on selected boxes/cards that drag out bound arrows and snap to targets, and auto-sync bound arrows when boxes move/resize. Added `bringForward`/`sendBackward` to `src/store/canvasStore.ts`, exposed all 4 layer buttons in `src/components/Toolbar.tsx` for any selection, added CSS `zIndex` ordering on DOM card overlays, and rendered card-bound arrows in a top `<svg>` layer in `src/App.tsx`. Added `tests/connectors.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (11/11 files, 38/38 passed), `npm run build` (`dist/` 18.6s + `dist-server/index.js` 53.7kb).

### 2026-12-20 — `T-16` `[BACKEND]` Completed (Fix YouTube / Link Preview Fetching on Node 22)
- **Changes:** Fixed `pinnedHttpGet` in `server/linkPreview.ts` to handle Node 20/22 Happy Eyeballs `opts.all === true` lookup callbacks (returns array of validated records sorted IPv4-first instead of a single string, which previously threw `ERR_INVALID_IP_ADDRESS` and silently degraded every preview to `fallback`). Added real in-process `http.createServer` regression test in `tests/linkPreview.test.ts`.
- **Verification:** `npm run typecheck` (passed), `tests/linkPreview.test.ts` (6/6 passed), `npm run build:server` (`dist-server/index.js` 53.9kb).

### 2026-12-20 — `T-17` `[FRONTEND]` Completed (Crisp PDF Text on Zoom)
- **Changes:** Updated `src/pdf/PdfReader.tsx` to intercept `Ctrl`/`Meta`+wheel inside the PDF stage for true vector re-render zoom (up to `4x`), use `pdf.js` v4's official `transform` param instead of manual `ctx.setTransform`, oversample at `min(3, max(dpr, 2))` capped at `4096px` max edge with integer CSS dimensions, and set `--scale-factor` on the `TextLayer` container.
- **Verification:** `npm run typecheck` (passed), `npm run build:web` (`dist/` built cleanly).

### 2026-12-20 — `T-18` `[FRONTEND]` Completed (Text Size, Font, Bold/Italic/Underline)
- **Changes:** Extended `TextElement` in `shared/canvas.ts` with `serif` font option and optional `bold`, `italic`, `underline`. Added text defaults to `StyleState` in `src/store/canvasStore.ts`. Added font size stepper/input (`8..160`), font dropdown (`Sans`/`Serif`/`Hand`/`Mono`), and **Bold/Italic/Underline** controls in `src/components/Toolbar.tsx` (keeps editor focus alive via `onMouseDown` preventDefault + `relatedTarget` check in `TextEditorOverlay.tsx`, plus `Ctrl+B/I/U`). Updated `src/canvas/CanvasEngine.ts` to draw styled/underlined text and proportionally scale `fontSize` when dragging text corner handles.
- **Verification:** `npm run typecheck` (passed), `npm test` (11/11 files, 39/39 passed), `npm run build:web` (passed).

### 2026-12-20 — `T-19` `[FRONTEND]` Completed (Flicker-Free Smooth PDF Zoom)
- **Changes:** Switched `PdfPageCanvas` in `src/pdf/PdfReader.tsx` to double-buffered offscreen rendering + `90ms` debounced crisp vector re-render with instant CSS preview scaling on zoom and atomic single-frame `drawImage` swap + offscreen `TextLayer` replacement. Eliminates blank/white flashing on zoom.
- **Verification:** `npm run typecheck` (passed), `npm run build:web` (passed).

### 2026-12-20 — `T-20` `[BACKEND]` Completed (README Edit Save, GitHub Links & Rich X Previews)
- **Changes:** Extended `LinkPlatform` with `"github"` and `LinkPlatformMeta` in `shared/canvas.ts`. Added `updateTextAsset()` and `PUT /api/assets/:id` (`no-cache` on editable text/markdown assets, `10MB` limit) in `server/assets.ts` and `server/index.ts`. Added GitHub repo/issue/PR/profile parsing and rich X post previews (syndication JSON text + media/avatar caching, falling back to cleaned oEmbed body) in `server/linkPreview.ts`. Added tests in `tests/linkPreview.test.ts` and `tests/assets.test.ts`.
- **Verification:** `tsc -p tsconfig.server.json --noEmit` (passed), BE tests (3/3 files, 18/18 passed), `npm run build:server` (`dist-server/index.js` 59.3kb).

### 2026-12-20 — `T-21` `[FRONTEND]` Completed (PDF Spread Edge Fix, README Book Reader, GitHub & X Cards)
- **Changes:** Fixed PDF book-spread horizontal edge clipping in `src/pdf/PdfReader.tsx` (`justifyContent: "flex-start"`, `margin: "0 auto"`, removed `overflow: "hidden"`). Added `api.updateTextAsset` in `src/lib/api.ts`. Upgraded `src/lib/markdown.tsx` to safe zero-HTML GitHub-Flavored Markdown (headings w/ dividers, GFM tables, task lists, strikethrough, fenced code blocks w/ lang labels, `isSafeExternalUrl`-guarded links/images). Added `src/components/MarkdownReader.tsx` (book-style reader defaulting to read-only, with `Edit` / `Save` (`Ctrl+S`) / `Read` mode toggle, Light/Sepia/Dark themes, font zoom, tab/floating panel integration via `src/store/tabsStore.ts` & `src/pdf/FloatingPdfPanel.tsx`). Added `isMarkdownFile` differentiation in `src/canvas/ingestion.ts`, `src/components/FileCardOverlay.tsx`, `src/components/TopBar.tsx`, and `src/App.tsx`. Added `GitHubIcon` + GitHub URL parser (`src/lib/urlParser.ts`, `src/components/PlatformIcons.tsx`) and rich X/GitHub cards in `src/components/LinkCardOverlay.tsx`. Added GitHub parser tests in `tests/urlParser.test.ts`.
- **Verification:** `npm run typecheck` (passed), `npm test` (11/11 files, 41/41 passed), `npm run build` (`dist/` 7.41s + `dist-server/index.js` 59.3kb).
