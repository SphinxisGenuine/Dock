import type { LinkPlatform, LinkPlatformMeta } from "../../shared/canvas";

export interface ClientParsedUrl {
  url: string;
  hostname: string;
  platform: LinkPlatform;
  subtitle: string;
  platformMeta?: LinkPlatformMeta;
}

function stripWww(host: string): string {
  return host.toLowerCase().replace(/^www\./, "");
}

export function parseUrl(raw: string): ClientParsedUrl | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

  const host = stripWww(parsed.hostname);
  const parts = parsed.pathname.split("/").filter(Boolean);

  if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
    let videoId: string | undefined;
    if (parsed.pathname === "/watch") {
      videoId = parsed.searchParams.get("v") ?? undefined;
    } else if (parts[0] === "shorts" || parts[0] === "live" || parts[0] === "embed") {
      videoId = parts[1];
    }
    return {
      url: parsed.href,
      hostname: host,
      platform: "youtube",
      subtitle: "YouTube",
      platformMeta: videoId ? { videoId } : undefined,
    };
  }

  if (host === "youtu.be") {
    const videoId = parts[0];
    return {
      url: parsed.href,
      hostname: host,
      platform: "youtube",
      subtitle: "YouTube",
      platformMeta: videoId ? { videoId } : undefined,
    };
  }

  if (host === "reddit.com" || host === "old.reddit.com" || host === "new.reddit.com" || host === "np.reddit.com") {
    let subreddit: string | undefined;
    let postId: string | undefined;
    if (parts[0]?.toLowerCase() === "r" && parts[1]) {
      subreddit = parts[1];
      if (parts[2]?.toLowerCase() === "comments" && parts[3]) {
        postId = parts[3];
      }
    }
    return {
      url: parsed.href,
      hostname: host,
      platform: "reddit",
      subtitle: subreddit ? `r/${subreddit}` : "Reddit",
      platformMeta: subreddit || postId ? { subreddit, postId } : undefined,
    };
  }

  if (host === "redd.it") {
    return {
      url: parsed.href,
      hostname: host,
      platform: "reddit",
      subtitle: "Reddit",
      platformMeta: parts[0] ? { postId: parts[0] } : undefined,
    };
  }

  if (host === "x.com" || host === "twitter.com" || host === "mobile.twitter.com" || host === "mobile.x.com") {
    const reserved = new Set(["i", "home", "explore", "search", "notifications", "messages", "settings", "intent", "share"]);
    const first = parts[0];
    const handle = first && !reserved.has(first.toLowerCase()) ? first.replace(/^@/, "") : undefined;
    const statusIdx = parts.findIndex((p) => p.toLowerCase() === "status");
    const postId = statusIdx >= 0 ? parts[statusIdx + 1] : undefined;
    return {
      url: parsed.href,
      hostname: host,
      platform: "x",
      subtitle: handle ? `@${handle}` : "X",
      platformMeta: handle || postId ? { handle, postId } : undefined,
    };
  }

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
    const owner = parts[0] && !reserved.has(parts[0].toLowerCase()) ? parts[0] : undefined;
    const repo = owner && parts[1] ? parts[1].replace(/\.git$/i, "") : undefined;
    const section = parts[2]?.toLowerCase();
    const num = parts[3];

    if (owner && repo && (section === "issues" || section === "pull") && num) {
      return {
        url: parsed.href,
        hostname: host,
        platform: "github",
        subtitle: `${owner}/${repo} #${num}`,
        platformMeta: { owner, repo, kind: section === "issues" ? "issue" : "pr", number: num },
      };
    }
    if (owner && repo) {
      return {
        url: parsed.href,
        hostname: host,
        platform: "github",
        subtitle: `${owner}/${repo}`,
        platformMeta: { owner, repo, kind: "repo" },
      };
    }
    if (owner) {
      return {
        url: parsed.href,
        hostname: host,
        platform: "github",
        subtitle: `@${owner}`,
        platformMeta: { owner, kind: "profile" },
      };
    }
    return {
      url: parsed.href,
      hostname: host,
      platform: "github",
      subtitle: "GitHub",
      platformMeta: { kind: "page" },
    };
  }

  return {
    url: parsed.href,
    hostname: host,
    platform: "generic",
    subtitle: host,
  };
}

export function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function extractUrlsBatch(text: string): ClientParsedUrl[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const results: ClientParsedUrl[] = [];
  for (const line of lines) {
    if (!/^https?:\/\/\S+$/i.test(line)) return [];
    const parsed = parseUrl(line);
    if (!parsed) return [];
    results.push(parsed);
  }
  return results;
}
