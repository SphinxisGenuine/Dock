import { assetUrl, thumbUrl } from "../lib/api";

export type ImageTier = "sm" | "md" | "cover" | "orig";

interface CacheEntry {
  img: HTMLImageElement;
  status: "loading" | "ready" | "error";
  lastUsed: number;
}

export class ImageCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly maxEntries: number;
  private onLoadCallback: (() => void) | null = null;

  constructor(maxEntries = 300) {
    this.maxEntries = maxEntries;
  }

  setOnLoad(cb: () => void): void {
    this.onLoadCallback = cb;
  }

  pickTier(renderedScreenWidth: number): "sm" | "md" | "orig" {
    if (renderedScreenWidth < 260) return "sm";
    if (renderedScreenWidth < 900) return "md";
    return "orig";
  }

  getBestImage(assetId: string, desiredTier: ImageTier): HTMLImageElement | null {
    // Request desired tier (no-op if already tracked)
    this.request(assetId, desiredTier);

    // Return exact match if ready
    const exact = this.entries.get(`${assetId}:${desiredTier}`);
    if (exact?.status === "ready") {
      exact.lastUsed = Date.now();
      return exact.img;
    }

    // Fallback to any already-ready tier so zoom never flashes blank
    const fallbackOrder: ImageTier[] =
      desiredTier === "cover"
        ? ["cover", "md", "sm"]
        : ["md", "orig", "sm"];
    for (const tier of fallbackOrder) {
      const entry = this.entries.get(`${assetId}:${tier}`);
      if (entry?.status === "ready") {
        entry.lastUsed = Date.now();
        return entry.img;
      }
    }

    return null;
  }

  private request(assetId: string, tier: ImageTier): void {
    const key = `${assetId}:${tier}`;
    if (this.entries.has(key)) return;

    this.evictIfNeeded();

    const img = new Image();
    img.decoding = "async";
    const entry: CacheEntry = { img, status: "loading", lastUsed: Date.now() };
    this.entries.set(key, entry);

    img.onload = () => {
      entry.status = "ready";
      entry.lastUsed = Date.now();
      this.onLoadCallback?.();
    };
    img.onerror = () => {
      entry.status = "error";
    };

    img.src = tier === "orig" ? assetUrl(assetId) : thumbUrl(assetId, tier);
  }

  private evictIfNeeded(): void {
    if (this.entries.size < this.maxEntries) return;
    let oldestKey: string | null = null;
    let oldestTime = Infinity;
    for (const [k, v] of this.entries) {
      if (v.lastUsed < oldestTime) {
        oldestTime = v.lastUsed;
        oldestKey = k;
      }
    }
    if (oldestKey) this.entries.delete(oldestKey);
  }

  clear(): void {
    this.entries.clear();
  }
}
