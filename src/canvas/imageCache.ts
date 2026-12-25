import { assetUrl, thumbUrl } from "../lib/api";

export type ImageTier = "sm" | "md" | "cover" | "orig";

interface CacheEntry {
  img: HTMLImageElement;
  status: "loading" | "ready" | "error";
  /** Estimated decoded size (RGBA) once loaded. */
  bytes: number;
}

/** Decoded-bitmap budget. Count alone is unsafe: 300 full-resolution originals can be several GB. */
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;

/**
 * O(1) LRU image mip cache using JS Map insertion order, bounded by entry count and decoded bytes.
 */
export class ImageCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private totalBytes = 0;
  private onLoadCallback: (() => void) | null = null;

  constructor(maxEntries = 300, maxBytes = DEFAULT_MAX_BYTES) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
  }

  setOnLoad(cb: () => void): void {
    this.onLoadCallback = cb;
  }

  pickTier(renderedScreenWidth: number): "sm" | "md" | "orig" {
    if (renderedScreenWidth < 260) return "sm";
    if (renderedScreenWidth < 900) return "md";
    return "orig";
  }

  private touch(key: string, entry: CacheEntry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  getBestImage(assetId: string, desiredTier: ImageTier): HTMLImageElement | null {
    this.request(assetId, desiredTier);

    const exactKey = `${assetId}:${desiredTier}`;
    const exact = this.entries.get(exactKey);
    if (exact?.status === "ready") {
      this.touch(exactKey, exact);
      return exact.img;
    }

    const fallbackOrder: ImageTier[] =
      desiredTier === "cover" ? ["cover", "md", "sm"] : ["md", "orig", "sm"];
    for (const tier of fallbackOrder) {
      const key = `${assetId}:${tier}`;
      const entry = this.entries.get(key);
      if (entry?.status === "ready") {
        this.touch(key, entry);
        return entry.img;
      }
    }

    return null;
  }

  /** Load (or reuse) an image tier and resolve once it is ready; null on error or timeout. */
  load(assetId: string, tier: ImageTier, timeoutMs = 4000): Promise<HTMLImageElement | null> {
    this.request(assetId, tier);
    const entry = this.entries.get(`${assetId}:${tier}`);
    if (!entry) return Promise.resolve(null);
    if (entry.status === "ready") return Promise.resolve(entry.img);
    if (entry.status === "error") return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs);
      entry.img
        .decode()
        .then(() => resolve(entry.img))
        .catch(() => resolve(null))
        .finally(() => clearTimeout(timer));
    });
  }

  private request(assetId: string, tier: ImageTier): void {
    const key = `${assetId}:${tier}`;
    if (this.entries.has(key)) return;

    while (this.entries.size >= this.maxEntries) {
      if (!this.evictOldest()) break;
    }

    const img = new Image();
    img.decoding = "async";
    const entry: CacheEntry = { img, status: "loading", bytes: 0 };
    this.entries.set(key, entry);

    img.onload = () => {
      if (this.entries.get(key) !== entry) return;
      entry.status = "ready";
      entry.bytes = Math.max(1, img.naturalWidth * img.naturalHeight * 4);
      this.totalBytes += entry.bytes;
      this.touch(key, entry);
      // Evict least-recently-used bitmaps over budget, never the one that just arrived
      while (this.totalBytes > this.maxBytes && this.entries.size > 1) {
        if (!this.evictOldest(key)) break;
      }
      this.onLoadCallback?.();
    };
    img.onerror = () => {
      entry.status = "error";
    };

    img.src = tier === "orig" ? assetUrl(assetId) : thumbUrl(assetId, tier);
  }

  private evictOldest(protectKey?: string): boolean {
    for (const [key, entry] of this.entries) {
      if (key === protectKey) continue;
      this.entries.delete(key);
      this.totalBytes -= entry.bytes;
      entry.img.onload = null;
      entry.img.onerror = null;
      entry.img.src = "";
      return true;
    }
    return false;
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.img.onload = null;
      entry.img.onerror = null;
      entry.img.src = "";
    }
    this.entries.clear();
    this.totalBytes = 0;
  }
}
