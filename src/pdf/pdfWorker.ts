import type * as PdfJsModule from "pdfjs-dist";

export type PdfJs = typeof PdfJsModule;

let pdfJsPromise: Promise<PdfJs> | null = null;
let pdfJsModule: PdfJs | null = null;

/**
 * Lazily loads pdf.js (~400 KB) on first use so the canvas never pays for it
 * until a PDF is opened or ingested. Subsequent calls resolve from cache.
 */
export function loadPdfJs(): Promise<PdfJs> {
  if (!pdfJsPromise) {
    pdfJsPromise = Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ])
      .then(([pdfjs, worker]) => {
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        pdfJsModule = pdfjs;
        return pdfjs;
      })
      .catch((err) => {
        pdfJsPromise = null; // allow retry after a transient chunk-load failure
        throw err;
      });
  }
  return pdfJsPromise;
}

/** Synchronous accessor, valid only after loadPdfJs() has resolved. */
export function getLoadedPdfJs(): PdfJs | null {
  return pdfJsModule;
}
