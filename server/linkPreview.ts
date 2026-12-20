import { promises as dns } from "node:dns";
import http from "node:http";
import https from "node:https";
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

function expandIpv6(ip: string): number[] | null {
  const normalized = ip.trim().toLowerCase().split("%")[0] ?? "";
  // Handle trailing dotted IPv4 inside IPv6 (e.g. ::ffff:127.0.0.1 or 64:ff9b::127.0.0.1)
  const v4TailMatch = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  let work = normalized;
  if (v4TailMatch) {
    const octets = v4TailMatch[2]!.split(".").map((n) => Number.parseInt(n, 10));
    if (octets.length !== 4 || octets.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    work = `${v4TailMatch[1]}${hi}:${lo}`;
  }

  const halves = work.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (const t of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(t)) return null;
      out.push(Number.parseInt(t, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseGroups(halves[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(halves[0]!);
  const right = parseGroups(halves[1]!);
  if (!left || !right || left.length + right.length > 8) return null;
  const missing = 8 - (left.length + right.length);
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateIpv4Octets(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 & TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const version = net.isIP(normalized);

  if (version === 4) {
    const parts = normalized.split(".").map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
      return true;
    }
    return isPrivateIpv4Octets(parts[0]!, parts[1]!, parts[2]!);
  }

  if (version === 6) {
    const groups = expandIpv6(normalized);
    if (!groups) return true;
    const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    // Unspecified :: or loopback ::1
    const allZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
    if (allZeroPrefix && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;
    // IPv4-compatible IPv6 ::a.b.c.d
    if (allZeroPrefix && g5 === 0) {
      return isPrivateIpv4Octets((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff);
    }
    // IPv4-mapped IPv6 ::ffff:a.b.c.d (both dotted and hex form ::ffff:7f00:1)
    if (allZeroPrefix && g5 === 0xffff) {
      return isPrivateIpv4Octets((g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff);
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return true;
    }
    // 6to4 2002::/16 (embeds IPv4 in g1..g2)
    if (g0 === 0x2002) {
      return isPrivateIpv4Octets((g1 >> 8) & 0xff, g1 & 0xff, (g2 >> 8) & 0xff);
    }
    // ULA fc00::/7
    if ((g0 & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // Multicast ff00::/8
    if ((g0 & 0xff00) === 0xff00) return true;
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

  // GitHub
  if (host === "github.com" || host === "gist.github.com") {
    const reserved = new Set([
      "features",
      "marketplace",
      "explore",
      "topics",
      "trending",
      "collections",
      "sponsors",
      "settings",
      "notifications",
      "login",
      "signup",
      "orgs",
    ]);
    const owner = pathParts[0] && !reserved.has(pathParts[0].toLowerCase()) ? pathParts[0] : undefined;
    const repo = owner && pathParts[1] ? pathParts[1].replace(/\.git$/i, "") : undefined;
    const section = pathParts[2]?.toLowerCase();
    const num = pathParts[3];

    if (owner && repo && (section === "issues" || section === "pull") && num) {
      const kind = section === "issues" ? "issue" : "pr";
      return {
        normalizedUrl: parsed.href,
        hostname: host,
        platform: "github",
        subtitle: `${owner}/${repo} #${num}`,
        platformMeta: { owner, repo, kind, number: num },
      };
    }
    if (owner && repo) {
      return {
        normalizedUrl: parsed.href,
        hostname: host,
        platform: "github",
        subtitle: `${owner}/${repo}`,
        platformMeta: { owner, repo, kind: "repo" },
      };
    }
    if (owner) {
      return {
        normalizedUrl: parsed.href,
        hostname: host,
        platform: "github",
        subtitle: `@${owner}`,
        platformMeta: { owner, kind: "profile" },
      };
    }
    return {
      normalizedUrl: parsed.href,
      hostname: host,
      platform: "github",
      subtitle: "GitHub",
      platformMeta: { kind: "page" },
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
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : _;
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
  private readonly customFetchFn?: typeof fetch;
  private readonly lookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>>;

  constructor(
    private readonly assets: AssetStore,
    deps: LinkPreviewDeps = {}
  ) {
    this.customFetchFn = deps.fetchFn;
    this.lookupFn =
      deps.lookupFn ?? ((hostname: string) => dns.lookup(hostname, { all: true }));
  }

  private async resolveAndAssertSafe(
    rawUrl: string
  ): Promise<{ parsed: URL; pinnedRecords: Array<{ address: string; family: 4 | 6 }> }> {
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
    const ipVersion = net.isIP(cleanHost);
    if (ipVersion === 4 || ipVersion === 6) {
      if (isPrivateOrReservedIp(cleanHost)) {
        throw new WorkspaceError("Blocked private or loopback IP", 400, "SSRF_BLOCKED");
      }
      return { parsed, pinnedRecords: [{ address: cleanHost, family: ipVersion }] };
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

    // Prefer IPv4 first for networks without IPv6 routing, while keeping all validated records for Happy Eyeballs
    const pinnedRecords = records
      .map((r): { address: string; family: 4 | 6 } => ({
        address: r.address,
        family: r.family === 6 || net.isIP(r.address) === 6 ? 6 : 4,
      }))
      .sort((a, b) => a.family - b.family);
    return { parsed, pinnedRecords };
  }

  private pinnedHttpGet(
    url: URL,
    pinnedRecords: Array<{ address: string; family: 4 | 6 }>,
    accept: string,
    maxBytes: number
  ): Promise<{
    status: number;
    headers: Headers;
    body: Buffer;
  }> {
    return new Promise((resolve, reject) => {
      const mod = url.protocol === "https:" ? https : http;
      const first = pinnedRecords[0]!;
      const req = mod.request(
        {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || undefined,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          servername: url.protocol === "https:" ? url.hostname : undefined,
          headers: {
            "User-Agent": USER_AGENT,
            Accept: accept,
            Host: url.host,
          },
          // Pin pre-validated IPs to prevent DNS rebinding TOCTOU; support Node 20/22 { all: true } Happy Eyeballs!
          lookup: (_host, opts, cb) => {
            if (opts && typeof opts === "object" && opts.all) {
              (cb as unknown as (err: null, addresses: Array<{ address: string; family: number }>) => void)(
                null,
                pinnedRecords
              );
            } else {
              cb(null, first.address, first.family);
            }
          },
        },
        (res) => {
          const status = res.statusCode ?? 500;
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === "string") headers.set(k, v);
            else if (Array.isArray(v)) headers.set(k, v.join(", "));
          }
          if (status >= 300 && status < 400) {
            res.resume();
            clearTimeout(timer);
            resolve({ status, headers, body: Buffer.alloc(0) });
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          res.on("data", (chunk: Buffer) => {
            total += chunk.byteLength;
            if (total > maxBytes) {
              clearTimeout(timer);
              res.destroy();
              req.destroy();
              reject(new Error("Response exceeded size limit"));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            clearTimeout(timer);
            resolve({ status, headers, body: Buffer.concat(chunks, total) });
          });
          res.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
        }
      );

      const timer = setTimeout(() => {
        req.destroy(new Error("Request timeout"));
      }, FETCH_TIMEOUT_MS);

      req.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      req.end();
    });
  }

  private async safeFetchBytes(
    rawUrl: string,
    accept: string,
    maxBytes: number
  ): Promise<{ ok: boolean; status: number; headers: Headers; body: Buffer }> {
    let currentUrl = rawUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const { parsed, pinnedRecords } = await this.resolveAndAssertSafe(currentUrl);

      if (this.customFetchFn) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
        try {
          const res = await this.customFetchFn(currentUrl, {
            method: "GET",
            redirect: "manual",
            signal: controller.signal,
            headers: { "User-Agent": USER_AGENT, Accept: accept },
          });
          if (res.status >= 300 && res.status < 400) {
            const location = res.headers.get("location");
            if (!location || hop === MAX_REDIRECTS) {
              throw new Error("Too many redirects");
            }
            currentUrl = new URL(location, currentUrl).href;
            continue;
          }
          const body = await readBodyCapped(res, maxBytes);
          return { ok: res.ok, status: res.status, headers: res.headers, body };
        } finally {
          clearTimeout(timer);
        }
      }

      const res = await this.pinnedHttpGet(parsed, pinnedRecords, accept, maxBytes);
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location || hop === MAX_REDIRECTS) {
          throw new Error("Too many redirects");
        }
        currentUrl = new URL(location, currentUrl).href;
        continue;
      }
      return { ok: res.status >= 200 && res.status < 300, ...res };
    }
    throw new Error("Redirect limit exceeded");
  }

  private async fetchAndCacheImage(imageUrl: string, hintName: string): Promise<string | undefined> {
    try {
      const res = await this.safeFetchBytes(imageUrl, "image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5", MAX_IMAGE_BYTES);
      if (!res.ok) return undefined;
      const contentType = (res.headers.get("content-type") ?? "image/jpeg").toLowerCase();
      // Reject SVGs from remote sites to prevent stored XSS when served locally
      if (!contentType.startsWith("image/") || contentType.includes("svg")) return undefined;
      if (res.body.byteLength === 0) return undefined;
      const meta = await this.assets.saveAsset({
        data: res.body,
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
      const res = await this.safeFetchBytes(oembedUrl, "application/json", MAX_TEXT_BYTES);
      if (res.ok) {
        const data = JSON.parse(res.body.toString("utf8")) as {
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

    const postId = parsed.platformMeta?.postId;

    // Try syndication JSON first so we can render tweet text + media thumbnail/avatar locally!
    if (postId && /^\d+$/.test(postId)) {
      try {
        const synUrl = `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(postId)}&lang=en&token=a`;
        const res = await this.safeFetchBytes(synUrl, "application/json", MAX_TEXT_BYTES);
        if (res.ok) {
          const data = JSON.parse(res.body.toString("utf8")) as {
            text?: string;
            user?: { name?: string; screen_name?: string; profile_image_url_https?: string };
            mediaDetails?: Array<{ media_url_https?: string }>;
            photos?: Array<{ url?: string }>;
          };
          const handle = data.user?.screen_name ?? parsed.platformMeta?.handle;
          const authorName = data.user?.name?.trim();
          const tweetText = data.text?.trim();
          const mediaUrl =
            data.mediaDetails?.[0]?.media_url_https ??
            data.photos?.[0]?.url ??
            undefined;
          const avatarUrl = data.user?.profile_image_url_https;

          const [thumbnailAssetId, faviconAssetId] = await Promise.all([
            mediaUrl ? this.fetchAndCacheImage(mediaUrl, `x-${postId}.jpg`) : Promise.resolve(undefined),
            avatarUrl ? this.fetchAndCacheImage(avatarUrl, `x-avatar-${handle ?? postId}.jpg`) : Promise.resolve(undefined),
          ]);

          if (tweetText || authorName || thumbnailAssetId) {
            return {
              ...base,
              title: authorName ? `${authorName}${handle ? ` (@${handle})` : ""}` : base.subtitle,
              subtitle: handle ? `@${handle}` : base.subtitle,
              description: tweetText?.slice(0, 420),
              thumbnailAssetId,
              faviconAssetId,
              platformMeta: { ...parsed.platformMeta, handle },
              metaStatus: "ready",
            };
          }
        }
      } catch {
        // Fall through to oEmbed fallback
      }
    }

    try {
      const oembedUrl = `https://publish.twitter.com/oembed?omit_script=true&url=${encodeURIComponent(parsed.normalizedUrl)}`;
      const res = await this.safeFetchBytes(oembedUrl, "application/json", MAX_TEXT_BYTES);
      if (!res.ok) return base;
      const data = JSON.parse(res.body.toString("utf8")) as {
        author_name?: string;
        html?: string;
      };
      // Prefer inner <p> tweet body text without trailing attribution line
      const pMatch = data.html ? /<p[^>]*>([\s\S]*?)<\/p>/i.exec(data.html) : null;
      const rawBody = pMatch?.[1] ?? data.html ?? "";
      const snippet = rawBody
        ? decodeHtmlEntities(rawBody.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " "))
        : undefined;
      return {
        ...base,
        title: data.author_name ? `${data.author_name}${parsed.subtitle ? ` (${parsed.subtitle})` : ""}` : undefined,
        description: snippet?.slice(0, 420),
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
      const res = await this.safeFetchBytes(
        parsed.normalizedUrl,
        "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        MAX_TEXT_BYTES
      );
      if (!res.ok) return base;
      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().includes("html") && !contentType.toLowerCase().includes("xml")) {
        return base;
      }
      const html = res.body.toString("utf8");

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
      await this.resolveAndAssertSafe(parsed.normalizedUrl);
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
