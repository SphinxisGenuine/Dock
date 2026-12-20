import { assetUrl, thumbUrl } from "../lib/api";

export type ImageTier = "sm" | "md" | "cover" | "orig";

interface CacheEntry {
  img: HTMLImageElement;
  status: "loading" | "ready" | "error";
}

/**
 * O(1) LRU image mip cache using JS Map insertion order.
 */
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

  private request(assetId: string, tier: ImageTier): void {
    const key = `${assetId}:${tier}`;
    if (this.entries.has(key)) return;

    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        oldest.img.onload = null;
        oldest.img.onerror = null;
        oldest.img.src = "";
      }
    }

    const img = new Image();
    img.decoding = "async";
    const entry: CacheEntry = { img, status: "loading" };
    this.entries.set(key, entry);

    img.onload = () => {
      entry.status = "ready";
      if (this.entries.has(key)) this.touch(key, entry);
      this.onLoadCallback?.();
    };
    img.onerror = () => {
      entry.status = "error";
    };

    img.src = tier === "orig" ? assetUrl(assetId) : thumbUrl(assetId, tier);
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.img.onload = null;
      entry.img.onerror = null;
      entry.img.src = "";
    }
    this.entries.clear();
  }
}
