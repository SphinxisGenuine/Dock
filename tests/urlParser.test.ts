import { describe, expect, it } from "vitest";
import { extractUrlsBatch, isSafeExternalUrl, parseUrl } from "../src/lib/urlParser";

describe("urlParser", () => {
  it("detects YouTube URL variants and extracts videoId", () => {
    expect(parseUrl("https://www.youtube.com/watch?v=abc123")?.platformMeta?.videoId).toBe("abc123");
    expect(parseUrl("https://youtu.be/xyz789")?.platformMeta?.videoId).toBe("xyz789");
    expect(parseUrl("https://youtube.com/shorts/shortId")?.platformMeta?.videoId).toBe("shortId");
    expect(parseUrl("https://youtube.com/live/liveId")?.platformMeta?.videoId).toBe("liveId");
  });

  it("detects Reddit subreddits and post IDs", () => {
    const r = parseUrl("https://old.reddit.com/r/rust/comments/12ab/title/");
    expect(r?.platform).toBe("reddit");
    expect(r?.subtitle).toBe("r/rust");
    expect(r?.platformMeta?.postId).toBe("12ab");
    expect(parseUrl("https://redd.it/abcde")?.platform).toBe("reddit");
  });

  it("detects X/Twitter handles and status IDs", () => {
    const x = parseUrl("https://x.com/vitejs/status/999888");
    expect(x?.platform).toBe("x");
    expect(x?.subtitle).toBe("@vitejs");
    expect(x?.platformMeta?.postId).toBe("999888");

    const t = parseUrl("https://twitter.com/reactjs");
    expect(t?.platform).toBe("x");
    expect(t?.subtitle).toBe("@reactjs");
  });

  it("detects GitHub repos, issues, PRs, and profiles", () => {
    const repo = parseUrl("https://github.com/vitejs/vite");
    expect(repo?.platform).toBe("github");
    expect(repo?.subtitle).toBe("vitejs/vite");
    expect(repo?.platformMeta?.kind).toBe("repo");
    expect(repo?.platformMeta?.owner).toBe("vitejs");
    expect(repo?.platformMeta?.repo).toBe("vite");

    const pr = parseUrl("https://github.com/vitejs/vite/pull/1234");
    expect(pr?.platform).toBe("github");
    expect(pr?.subtitle).toBe("vitejs/vite #1234");
    expect(pr?.platformMeta?.kind).toBe("pr");
    expect(pr?.platformMeta?.number).toBe("1234");

    const issue = parseUrl("https://github.com/vitejs/vite/issues/56");
    expect(issue?.platform).toBe("github");
    expect(issue?.subtitle).toBe("vitejs/vite #56");
    expect(issue?.platformMeta?.kind).toBe("issue");
    expect(issue?.platformMeta?.number).toBe("56");

    const profile = parseUrl("https://github.com/vitejs");
    expect(profile?.platform).toBe("github");
    expect(profile?.subtitle).toBe("@vitejs");
    expect(profile?.platformMeta?.kind).toBe("profile");
  });

  it("handles generic URLs, batches, and rejects non-http inputs", () => {
    expect(parseUrl("https://www.example.com/docs")?.platform).toBe("generic");
    expect(parseUrl("https://www.example.com/docs")?.subtitle).toBe("example.com");
    expect(parseUrl("javascript:alert(1)")).toBeNull();
    expect(parseUrl("not a url")).toBeNull();

    const batch = extractUrlsBatch("https://youtu.be/a1\nhttps://x.com/foo/status/1");
    expect(batch).toHaveLength(2);
    expect(batch[0]?.platform).toBe("youtube");
    expect(batch[1]?.platform).toBe("x");

    // Mixed text + URL should NOT be treated as pure URL batch
    expect(extractUrlsBatch("Check this out\nhttps://example.com")).toEqual([]);

    expect(isSafeExternalUrl("https://example.com")).toBe(true);
    expect(isSafeExternalUrl("http://example.com/a")).toBe(true);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
  });
});
