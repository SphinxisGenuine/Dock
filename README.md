# PARKING

A local-first infinite canvas in the browser for collecting links, notes, images, sketches, and PDFs—backed directly by a plain folder on your PC.

- Spec: [SPEC.md](./SPEC.md)
- Implementation Plan: [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md)
- Agent Ledger (read first): [state.md](./state.md)

## Commands

```bash
npm install        # install dependencies
npm run dev        # run local server (127.0.0.1:4310) + Vite dev app
npm run typecheck  # strict TS checks for frontend & server
npm test           # run Vitest suite
npm run build      # build frontend (dist/) and server (dist-server/)
npm start          # start production server on 127.0.0.1:4310
```

## Directory Structure

```text
shared/          # Zero-dependency schema & API DTO contracts
server/          # Local Hono companion server (127.0.0.1 only)
src/
  canvas/        # Hybrid HTML5 Canvas engine, spatial index, ingestion
  components/    # Thin UI overlays & shell dialogs
  pdf/           # Book-style PDF reader & floating panel
  store/         # Zustand state, Undo/Redo, auto-save
  lib/           # API client, geometry, URL parser, helpers
tests/           # Vitest unit & integration tests
```
