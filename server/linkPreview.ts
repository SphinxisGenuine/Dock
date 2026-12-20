import { promises as dns } from "node:dns";
import net from "node:net";
import type {
  LinkPlatform,
  LinkPlatformMeta,
  LinkPreviewResponse,
} from "../shared/canvas";
import type { AssetStore } from "./assets";
import { WorkspaceError } from "./workspace";

const FETCH_TIMEOUT_MS = 6000;
const MAX_REDIRECTS = 5;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const USER_AGENT = "PARKING/0.1 (local-first canvas link preview)";

export interface LinkPreviewDeps {
  fetchFn?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface ParsedUrlInfo {
  normalizedUrl: string;
  hostname: string;
  platform: LinkPlatform;
  subtitle?: string;
  platformMeta?: LinkPlatformMeta;
}

function stripWww(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, "");
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();

  // Unwrap IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (v4Mapped) {
    return isPrivateOrReservedIp(v4Mapped[1]!);
  }

  const version = net.isIP(normalized);
  if (version === 4) {
    const parts = normalized.split(".").map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (version === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // ULA
    if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) {
      return true; // Link-local fe80::/10
    }
    if (normalized.startsWith("ff")) return true; // Multicast
    return false;
  }

  return true;
}

export function parseLinkUrl(rawUrl: string): ParsedUrlInfo {
  if (typeof rawUrl !== "string") {
    throw new WorkspaceError("URL must be a string", 400, "INVALID_URL");
  }
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WorkspaceError("Invalid URL", 400, "INVALID_URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new WorkspaceError("Only http and https URLs are allowed", 400, "UNSUPPORTED_SCHEME");
  }

  const host = stripWww(parsed.hostname);
  const pathParts = parsed.pathname.split("/").filter(Boolean);

  // YouTube
  if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
    let videoId: string | undefined;
    if (parsed.pathname === "/watch") {
      videoId = parsed.searchParams.get("v") ?? undefined;
    } else if (pathParts[0] === "shorts" || pathParts[0] === "live" || pathParts[0] === "embed") {
      videoId = pathParts[1];
    }
    return {
      normalizedUrl: parsed.href,
      hostname: host,
      platform: "youtube",
      subtitle: "YouTube",
      platformMeta: videoId ? { videoId } : undefined,
    };
  }
  if (host === "youtu.be") {
    const videoId = pathParts[0];
    return {
      normalizedUrl: parsed.href,
      hostname: host,
      platform: "youtube",
      subtitle: "YouTube",
      platformMeta: videoId ? { videoId } : undefined,
    };
  }

  // Reddit
  if (host === "reddit.com" || host === "old.reddit.com" || host === "new.reddit.com" || host === "np.reddit.com") {
    let subreddit: string | undefined;
    let postId: string | undefined;
    if (pathParts[0]?.toLowerCase() === "r" && pathParts[1]) {
      subreddit = pathParts[1];
      if (pathParts[2]?.toLowerCase() === "comments" && pathParts[3]) {
        postId = pathParts[3];
      }
    }
    return {
      normalizedUrl: parsed.href,
      hostname: host,
      platform: "reddit",
      subtitle: subreddit ? `r/${subreddit}` : "Reddit",
      platformMeta: subreddit || postId ? { subreddit, postId } : undefined,
    };
  }
  if (host === "redd.it") {
    return {
      normalizedUrl: parsed.href,
      hostname: host,
      platform: "reddit",
      subtitle: "Reddit",
      platformMeta: pathParts[0] ? { postId: pathParts[0] } : undefined,
    };
  }

  // X / Twitter
  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com" || host === "mobile.x.com") {
    const reserved = new Set(["i", "home", "explore", "search", "notifications", "messages", "settings", "intent", "share"]);
    const first = pathParts[0];
    const handle = first && !reserved.has(first.toLowerCase()) ? first.replace(/^@/, "") : undefined;
    const statusIdx = pathParts.findIndex((p) => p.toLowerCase() === "status");
    const postId = statusIdx >= 0 ? pathParts[statusIdx + 1] : undefined;
    return {
      normalizedUrl: parsed.href,
      hostname: host,
      platform: "x",
      subtitle: handle ? `@${handle}` : "X",
      platformMeta: handle || postId ? { handle, postId } : undefined,
    };
  }

  return {
    normalizedUrl: parsed.href,
    hostname: host,
    platform: "generic",
    subtitle: host,
  };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .trim();
}

function extractMetaTag(html: string, key: string): string | undefined {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, "i"),
  ];
  for (const re of patterns) {
    const match = re.exec(html);
    if (match?.[1]) return decodeHtmlEntities(match[1]);
  }
  return undefined;
}

function extractTitleTag(html: string): string | undefined {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match?.[1] ? decodeHtmlEntities(match[1].replace(/\s+/g, " ")) : undefined;
}

function extractFaviconHref(html: string, baseUrl: string): string | undefined {
  const re = /<link[^>]+rel=["'][^"']*(?:icon|apple-touch-icon)[^"']*["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const hrefMatch = /href=["']([^"']+)["']/i.exec(match[0]);
    if (hrefMatch?.[1]) {
      try {
        return new URL(decodeHtmlEntities(hrefMatch[1]), baseUrl).href;
      } catch {
        continue;
      }
    }
  }
  try {
    return new URL("/favicon.ico", baseUrl).href;
  } catch {
    return undefined;
  }
}

async function readBodyCapped(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("Response exceeded size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

export class LinkPreviewService {
  private readonly fetchFn: typeof fetch;
  private readonly lookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>>;

  constructor(
    private readonly assets: AssetStore,
    deps: LinkPreviewDeps = {}
  ) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.lookupFn =
      deps.lookupFn ?? ((hostname: string) => dns.lookup(hostname, { all: true }));
  }

  private async assertSafeUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new WorkspaceError("Invalid URL", 400, "INVALID_URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new WorkspaceError("Unsupported URL scheme", 400, "UNSUPPORTED_SCHEME");
    }

    const hostname = parsed.hostname.toLowerCase();
    if (hostname === "localhost" || hostname.endsWith(".localhost")) {
      throw new WorkspaceError("Blocked local hostname", 400, "SSRF_BLOCKED");
    }

    const cleanHost = hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(cleanHost)) {
      if (isPrivateOrReservedIp(cleanHost)) {
        throw new WorkspaceError("Blocked private or loopback IP", 400, "SSRF_BLOCKED");
      }
      return parsed;
    }

    let records: Array<{ address: string; family: number }>;
    try {
      records = await this.lookupFn(cleanHost);
    } catch {
      throw new Error("DNS resolution failed");
    }

    if (records.length === 0) {
      throw new Error("DNS resolution returned no addresses");
    }
    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new WorkspaceError("Blocked private or loopback IP", 400, "SSRF_BLOCKED");
      }
    }

    return parsed;
  }

  private async safeFetch(rawUrl: string, accept: string): Promise<Response> {
    let currentUrl = rawUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      await this.assertSafeUrl(currentUrl);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      let res: Response;
      try {
        res = await this.fetchFn(currentUrl, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            "User-Agent": USER_AGENT,
            Accept: accept,
          },
        });
      } finally {
        clearTimeout(timer);
      }

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location || hop === MAX_REDIRECTS) {
          throw new Error("Too many redirects");
        }
        currentUrl = new URL(location, currentUrl).href;
        continue;
      }

      return res;
    }
    throw new Error("Redirect limit exceeded");
  }

  private async fetchAndCacheImage(imageUrl: string, hintName: string): Promise<string | undefined> {
    try {
      const res = await this.safeFetch(imageUrl, "image/*,*/*;q=0.8");
      if (!res.ok) return undefined;
      const contentType = res.headers.get("content-type") ?? "image/jpeg";
      if (!contentType.toLowerCase().startsWith("image/")) return undefined;
      const data = await readBodyCapped(res, MAX_IMAGE_BYTES);
      if (data.byteLength === 0) return undefined;
      const meta = await this.assets.saveAsset({
        data,
        originalName: hintName,
        mimeType: contentType,
      });
      return meta.id;
    } catch {
      return undefined;
    }
  }

  private async previewYouTube(parsed: ParsedUrlInfo): Promise<LinkPreviewResponse> {
    const base: LinkPreviewResponse = {
      url: parsed.normalizedUrl,
      platform: "youtube",
      subtitle: parsed.subtitle,
      platformMeta: parsed.platformMeta,
      metaStatus: "fallback",
    };

    const videoId = parsed.platformMeta?.videoId;
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.normalizedUrl)}&format=json`;
    let title: string | undefined;
    let author: string | undefined;
    let remoteThumb: string | undefined;

    try {
      const res = await this.safeFetch(oembedUrl, "application/json");
      if (res.ok) {
        const raw = await readBodyCapped(res, MAX_TEXT_BYTES);
        const data = JSON.parse(raw.toString("utf8")) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        title = data.title?.trim() || undefined;
        author = data.author_name?.trim() || undefined;
        remoteThumb = data.thumbnail_url;
      }
    } catch {
      // Fall through to thumbnail attempt & graceful fallback
    }

    const thumbCandidates = [
      remoteThumb,
      videoId ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg` : undefined,
    ].filter((u): u is string => Boolean(u));

    let thumbnailAssetId: string | undefined;
    for (const candidate of thumbCandidates) {
      thumbnailAssetId = await this.fetchAndCacheImage(candidate, `yt-${videoId ?? "thumb"}.jpg`);
      if (thumbnailAssetId) break;
    }

    if (title || thumbnailAssetId) {
      return {
        ...base,
        title,
        subtitle: author ?? "YouTube",
        thumbnailAssetId,
        metaStatus: "ready",
      };
    }
    return base;
  }

  private async previewX(parsed: ParsedUrlInfo): Promise<LinkPreviewResponse> {
    const base: LinkPreviewResponse = {
      url: parsed.normalizedUrl,
      platform: "x",
      subtitle: parsed.subtitle,
      platformMeta: parsed.platformMeta,
      metaStatus: "fallback",
    };

    try {
      const oembedUrl = `https://publish.twitter.com/oembed?omit_script=true&url=${encodeURIComponent(parsed.normalizedUrl)}`;
      const res = await this.safeFetch(oembedUrl, "application/json");
      if (!res.ok) return base;
      const raw = await readBodyCapped(res, MAX_TEXT_BYTES);
      const data = JSON.parse(raw.toString("utf8")) as {
        author_name?: string;
        html?: string;
      };
      const snippet = data.html
        ? decodeHtmlEntities(data.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "))
        : undefined;
      return {
        ...base,
        title: data.author_name ? `${data.author_name} on X` : undefined,
        description: snippet?.slice(0, 280),
        metaStatus: data.author_name || snippet ? "ready" : "fallback",
      };
    } catch {
      return base;
    }
  }

  private async previewHtmlPage(parsed: ParsedUrlInfo): Promise<LinkPreviewResponse> {
    const base: LinkPreviewResponse = {
      url: parsed.normalizedUrl,
      platform: parsed.platform,
      subtitle: parsed.subtitle,
      platformMeta: parsed.platformMeta,
      metaStatus: "fallback",
    };

    try {
      const res = await this.safeFetch(parsed.normalizedUrl, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5");
      if (!res.ok) return base;
      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().includes("html") && !contentType.toLowerCase().includes("xml")) {
        return base;
      }
      const raw = await readBodyCapped(res, MAX_TEXT_BYTES);
      const html = raw.toString("utf8");

      const title =
        extractMetaTag(html, "og:title") ??
        extractMetaTag(html, "twitter:title") ??
        extractTitleTag(html);
      const description =
        extractMetaTag(html, "og:description") ??
        extractMetaTag(html, "description") ??
        extractMetaTag(html, "twitter:description");
      const ogImageRaw =
        extractMetaTag(html, "og:image") ?? extractMetaTag(html, "twitter:image");

      let ogImageUrl: string | undefined;
      if (ogImageRaw) {
        try {
          ogImageUrl = new URL(ogImageRaw, parsed.normalizedUrl).href;
        } catch {
          ogImageUrl = undefined;
        }
      }

      const faviconUrl = extractFaviconHref(html, parsed.normalizedUrl);

      const [thumbnailAssetId, faviconAssetId] = await Promise.all([
        ogImageUrl ? this.fetchAndCacheImage(ogImageUrl, "og-thumb.jpg") : Promise.resolve(undefined),
        faviconUrl && parsed.platform === "generic"
          ? this.fetchAndCacheImage(faviconUrl, "favicon.png")
          : Promise.resolve(undefined),
      ]);

      return {
        ...base,
        title: title?.slice(0, 200),
        description: description?.slice(0, 320),
        thumbnailAssetId,
        faviconAssetId,
        metaStatus: title || description || thumbnailAssetId ? "ready" : "fallback",
      };
    } catch {
      return base;
    }
  }

  async previewLink(rawUrl: string): Promise<LinkPreviewResponse> {
    const parsed = parseLinkUrl(rawUrl);

    // Block SSRF targets on the user-supplied URL itself immediately
    try {
      await this.assertSafeUrl(parsed.normalizedUrl);
    } catch (err) {
      if (err instanceof WorkspaceError && err.code === "SSRF_BLOCKED") {
        throw err;
      }
      // DNS lookup failure offline -> graceful fallback
      return {
        url: parsed.normalizedUrl,
        platform: parsed.platform,
        subtitle: parsed.subtitle,
        platformMeta: parsed.platformMeta,
        metaStatus: "fallback",
      };
    }

    if (parsed.platform === "youtube") {
      return this.previewYouTube(parsed);
    }
    if (parsed.platform === "x") {
      return this.previewX(parsed);
    }
    return this.previewHtmlPage(parsed);
  }
}
