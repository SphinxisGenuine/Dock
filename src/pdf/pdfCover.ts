import { api } from "../lib/api";
import { loadPdfJs } from "./pdfWorker";

export interface ExtractedPdfInfo {
  pageCount: number;
  title?: string;
  coverBlob?: Blob;
}

export async function extractPdfCover(file: File): Promise<ExtractedPdfInfo> {
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data });
  const pdf = await loadingTask.promise;

  try {
    const pageCount = pdf.numPages;
    let title: string | undefined;
    try {
      const meta = await pdf.getMetadata();
      const rawTitle = (meta.info as { Title?: unknown } | undefined)?.Title;
      if (typeof rawTitle === "string" && rawTitle.trim().length > 0) {
        title = rawTitle.trim();
      }
    } catch {
      // Optional metadata
    }

    let coverBlob: Blob | undefined;
    try {
      const page = await pdf.getPage(1);
      const baseVp = page.getViewport({ scale: 1 });
      const targetWidth = 420;
      const scale = targetWidth / Math.max(1, baseVp.width);
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport }).promise;
        coverBlob = await new Promise<Blob | undefined>((resolve) => {
          canvas.toBlob((blob) => resolve(blob ?? undefined), "image/webp", 0.84);
        });
      }
      page.cleanup();
    } catch {
      // Keep card even if cover render fails
    }

    return { pageCount, title, coverBlob };
  } finally {
    await pdf.destroy();
  }
}

export async function uploadPdfCover(assetId: string, coverBlob?: Blob): Promise<void> {
  if (!coverBlob) return;
  try {
    await api.uploadCover(assetId, coverBlob);
  } catch {
    // Non-fatal
  }
}
