<p align="center"><img src="./asset/logo-banner.svg" alt="Dock" width="360" /></p>

# Dock

**A fast, local-first infinite canvas for collecting links, notes, images, sketches, Markdown files, and full PDFs—backed directly by a plain folder on your PC.**

- Spec: [SPEC.md](./SPEC.md)
- Implementation Plan: [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md)
- Agent Ledger: [state.md](./state.md)

---

## The Story Behind Dock

I kept running into the same problem: the things I want to keep — a text snippet, a video, a website, a blog post, a playlist, a PDF, a README — end up scattered across a dozen tabs and apps. I wanted **one place** for all of it.

I also love the infinite canvas feel of Excalidraw, so Dock became a **board that scrolls forever**: a place to dock things, and also a whiteboard and scratch pad for sketching architecture designs. I wanted to read my books in the same place, so it has a **built-in, optimized PDF reader** and renders **Markdown files** too.

It started as a website. But nobody keeps a website open for an app like this, so I made it a real desktop app:

- **Zero bloat.** The backend was rewritten in **Rust** for speed and wrapped as a native **Windows app** (Tauri, using the system WebView instead of a bundled browser).
- **Always one shortcut away.** Like Raycast, Dock runs quietly in the background. Press the global shortcut, paste, and it lands on your canvas.
- **Quick notepad.** A small notepad pops up on demand. Type or paste into it and it's saved to the canvas.
- **No vendor lock-in.** Every canvas is just a **folder** on disk, so you can move, back up, or version it however you like.

I built Dock in **three days**: thinking through the problem and the solution, shaping the user experience, fixing UI/UX bugs and the overall feel, optimizing performance, and designing the brand and logo. I had a lot of fun building it.

---

## Why Dock?

Most whiteboards and note apps lock your thinking inside cloud accounts, proprietary databases, or sluggish web views. **Dock** is designed as a personal, zero-friction **place to dock** your research and ideas that stays completely yours:

- **One Folder = One Infinite Canvas:** Every board lives in a plain folder on your PC (`canvas.json` + `assets/`). No accounts, no cloud sync required, no hidden database—easy to back up, move, or version-control.
- **Built for Speed at Scale:** Uses a hybrid **HTML5 2D Canvas + virtualized DOM overlay** with an `rbush` R-tree spatial index and cached WebP thumbnail mips so panning and zooming stays smooth even with hundreds of mixed items.
- **Frictionless Capture:** Drag-and-drop or paste (`Ctrl+V`) URLs, images, PDFs, Markdown/README files, or any file straight onto the board. Mid-drag from another app, press `Alt+Q` to summon the board and drop onto it.
- **Copy Out, Paste Back:** `Ctrl+C` / `Ctrl+X` on selected items copies them: a picture goes on the clipboard as an image, links as their URLs, text and notes as text; pasting into Dock recreates the items themselves.
- **Expressive Lightweight Thinking:** Add text, Markdown sticky notes, clean or Excalidraw-style sketchy shapes (`roughjs`), smart-bound arrows/connectors, and tapered freehand ink (`perfect-freehand`).
- **Smart, Privacy-Safe Link Cards:** Recognizes YouTube, Reddit, X, GitHub (repos, issues, PRs, profiles), and generic web links—caching thumbnails locally with strict SSRF protection and graceful offline fallback.
- **Book-Style PDF Reader:** Click any PDF on the canvas to read it inside a clean book UI—either as an **in-app tab** or **popped out into a floating resizable panel** over your board, with spread/single-page modes, themes (`light` / `sepia` / `dark`), and per-book reading progress saved automatically.

---

## Technical Architecture

Dock runs as a **native Windows desktop app (Tauri v2 + Rust)** and can also be run as a local browser app.

### Desktop Shell & Rust Backend (`src-tauri/`)
- **Window & Native Integration:** Tauri v2 renders the React UI in Windows' built-in **Edge WebView2** (no bundled Chromium) and includes native Windows folder browsing (`tauri-plugin-dialog`).
- **Embedded Local Server (`axum` + `tokio`):** Bound strictly to `127.0.0.1` (default port `4310`, falling back to an ephemeral port in release builds if `4310` is busy) with Host, Origin/CSRF, and payload-size enforcement.
- **Crash-Safe Workspace Persistence (`workspace.rs`):** Serialized per-file write locks and atomic writes (`temp file -> sync_all -> rename`, retried if Windows briefly locks the file) so `canvas.json` and `~/.parking/config.json` are never half-written. The previous version is kept as `canvas.json.bak`; a damaged `canvas.json` is set aside as `canvas.json.corrupt-<time>` and restored from the backup on load. Saves carry the folder they belong to and are refused if another folder is open, so one board can never overwrite another. In the app, every change is saved within ~0.4 s, failed saves retry with backoff until they land, and switching folders or quitting waits for (or warns about) unsaved changes.
- **Asset Store & Streaming (`assets.rs`):** Path-traversal and `canonicalize` symlink containment, EXIF-aware WebP thumbnail generation (`sm` 320px, `md` 1024px, `cover` 640px via the `image` crate), HTTP `Range` (`206 Partial Content`) streaming for large PDFs, and `sandbox` CSP + `attachment` headers for SVGs and generic downloads.
- **SSRF-Safe Link Previews (`link_preview.rs`):** DNS pre-resolution blocking private/loopback/link-local/ULA/NAT64/6to4 ranges, IP-pinned `reqwest` requests, and manual redirect verification.

### Frontend (`src/`)
- **UI & State:** React 18, TypeScript, Vite, Zustand (with Undo/Redo history and debounced auto-save).
- **Canvas Engine:** Hybrid HTML5 2D Canvas (`CanvasEngine`), `rbush` spatial indexing, `roughjs` sketchy rendering, `perfect-freehand` strokes, and virtualized DOM overlays for rich cards and inline editing.
- **PDF Engine:** `pdfjs-dist` with locally bundled worker (zero external CDN calls) and HTTP Range streaming.

*(A Node.js/Hono mirror of the server also remains in `server/` for browser-only dev mode and Vitest suite runs.)*

---

## On-Disk Storage Layout

```text
<your-canvas-folder>/
├── canvas.json              # Canvas elements, camera, preferences, PDF reading state
├── canvas.json.bak          # The previous version, kept before every save
└── assets/
    ├── <assetId>.<ext>      # Original pasted/dropped images, PDFs, Markdown, files
    └── .cache/              # Regenerable WebP thumbnails & PDF cover images
        ├── <assetId>-sm.webp
        ├── <assetId>-md.webp
        └── <pdfId>-cover.webp
```

App-level preferences (recent folders and last opened folder) are stored in `~/.parking/config.json` (overridable via `PARKING_CONFIG`; the `.parking` name is kept so existing setups keep working). If `assets/.cache/` is deleted, thumbnails are transparently regenerated on demand.

---

## Prerequisites

- **Node.js** `20+` and **npm**
- For the **Tauri Windows desktop app / Rust backend**:
  - **Rust** (`rustup` / `rustc` / `cargo` targeting `x86_64-pc-windows-msvc`)
  - **Visual Studio C++ Build Tools** (*Desktop development with C++* workload)
  - **Microsoft Edge WebView2** (pre-installed on Windows 10/11)

---

## How to Run & Build

### 1. Install dependencies
```powershell
npm install
```

### 2. Run the Windows Desktop App (Live Dev Mode)
Starts Vite with instant Hot Module Replacement + the Rust Tauri desktop window—no rebuilding or reinstalling needed while editing UI code:
```powershell
npm run tauri:dev
```

### 3. Build the Windows Installer (`.exe` / `.msi`)
Compiles the frontend and Rust release binary and packages Windows installers:
```powershell
npm run tauri:build
```
Installers are generated in:
- `src-tauri\target\release\bundle\nsis\Dock_0.1.0_x64-setup.exe` *(NSIS installer)*
- `src-tauri\target\release\bundle\msi\Dock_0.1.0_x64_en-US.msi` *(MSI installer)*

### 4. Standalone Server / Browser Mode (Optional)
```powershell
npm run rust:server   # run standalone Rust HTTP server on 127.0.0.1:4310 (serves dist/)
npm run dev           # run Node/Hono dev server + Vite dev app in browser
npm run build         # build frontend (dist/) and Node server (dist-server/)
npm start             # start Node production server on 127.0.0.1:4310
```

Both the desktop app and standalone server accept optional flags:
```powershell
--dir "C:\path\to\YourBoard" --port 4310
```

### 5. Run Tests & Typechecks
```powershell
npm run rust:test     # Rust backend integration tests (cargo test)
npm test              # Frontend + Node Vitest suite
npm run typecheck     # Strict TypeScript checks
```

---

## Directory Structure

```text
shared/          # Zero-dependency TypeScript schema & API DTO contracts
src-tauri/       # Tauri v2 desktop app & Rust Axum backend
  src/           # workspace, assets, link_preview, server, Tauri lib/main, CLI bin
  tests/         # Rust integration tests
server/          # Node.js/Hono companion server (used by browser mode & Vitest)
src/
  canvas/        # Hybrid HTML5 Canvas engine, spatial index, ingestion
  components/    # Thin UI overlays & shell dialogs
  pdf/           # Book-style PDF reader & floating panel
  store/         # Zustand state, Undo/Redo, auto-save
  lib/           # API client, geometry, URL parser, helpers
tests/           # Vitest unit & integration tests
```
