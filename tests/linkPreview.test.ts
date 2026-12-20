import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../server/index";
import { isPrivateOrReservedIp, parseLinkUrl } from "../server/linkPreview";
import type { LinkPreviewResponse } from "../shared/canvas";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function tinyJpeg(): Promise<Uint8Array<ArrayBuffer>> {
  const buf = await sharp({
    create: { width: 160, height: 90, channels: 3, background: { r: 220, g: 40, b: 40 } },
  })
    .jpeg()
    .toBuffer();
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("parseLinkUrl & SSRF checks", () => {
  it("parses YouTube, Reddit, X, and generic URLs accurately", () => {
    const yt1 = parseLinkUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(yt1.platform).toBe("youtube");
    expect(yt1.platformMeta?.videoId).toBe("dQw4w9WgXcQ");

    const yt2 = parseLinkUrl("https://youtu.be/abc123XYZ");
    expect(yt2.platform).toBe("youtube");
    expect(yt2.platformMeta?.videoId).toBe("abc123XYZ");

    const yt3 = parseLinkUrl("https://youtube.com/shorts/short99");
    expect(yt3.platform).toBe("youtube");
    expect(yt3.platformMeta?.videoId).toBe("short99");

    const rd = parseLinkUrl("https://www.reddit.com/r/typescript/comments/1abcde/nice_post/");
    expect(rd.platform).toBe("reddit");
    expect(rd.subtitle).toBe("r/typescript");
    expect(rd.platformMeta?.postId).toBe("1abcde");

    const x = parseLinkUrl("https://x.com/openai/status/1234567890");
    expect(x.platform).toBe("x");
    expect(x.subtitle).toBe("@openai");
    expect(x.platformMeta?.postId).toBe("1234567890");

    const gen = parseLinkUrl("https://example.com/article");
    expect(gen.platform).toBe("generic");
    expect(gen.subtitle).toBe("example.com");

    const ghRepo = parseLinkUrl("https://github.com/vitejs/vite");
    expect(ghRepo.platform).toBe("github");
    expect(ghRepo.subtitle).toBe("vitejs/vite");
    expect(ghRepo.platformMeta).toMatchObject({ owner: "vitejs", repo: "vite", kind: "repo" });

    const ghPr = parseLinkUrl("https://github.com/vitejs/vite/pull/1234");
    expect(ghPr.platform).toBe("github");
    expect(ghPr.subtitle).toBe("vitejs/vite #1234");
    expect(ghPr.platformMeta).toMatchObject({ kind: "pr", number: "1234" });
  });

  it("blocks private, loopback, link-local, hex IPv4-mapped IPv6, NAT64, and 6to4 addresses", () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.4.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.2")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("192.0.2.1")).toBe(true);
    expect(isPrivateOrReservedIp("198.18.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrReservedIp("::127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("64:ff9b::127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("2002:7f00:0001::")).toBe(true);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });
});

describe("POST /api/links/preview", () => {
  it("fetches YouTube oEmbed and caches thumbnail locally", async () => {
    const root = await makeTempDir("parking-yt-");
    const jpeg = await tinyJpeg();
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "Board"),
      linkPreviewDeps: {
        lookupFn: publicDns,
        fetchFn: async (input) => {
          const url = String(input);
          if (url.includes("youtube.com/oembed")) {
            return new Response(
              JSON.stringify({
                title: "Cool Video",
                author_name: "Demo Channel",
                thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            );
          }
          if (url.includes("i.ytimg.com")) {
            return new Response(jpeg, { status: 200, headers: { "content-type": "image/jpeg" } });
          }
          return new Response("not found", { status: 404 });
        },
      },
    });
    await workspace.initWorkspace();

    const res = await app.request("/api/links/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as LinkPreviewResponse;
    expect(data.metaStatus).toBe("ready");
    expect(data.platform).toBe("youtube");
    expect(data.title).toBe("Cool Video");
    expect(data.subtitle).toBe("Demo Channel");
    expect(data.thumbnailAssetId).toBeTruthy();

    const thumbRes = await app.request(`/api/assets/${data.thumbnailAssetId}/thumb?size=sm`);
    expect(thumbRes.status).toBe(200);
  });

  it("extracts generic OpenGraph metadata and returns graceful fallback when offline", async () => {
    const root = await makeTempDir("parking-og-");
    const jpeg = await tinyJpeg();
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "Board"),
      linkPreviewDeps: {
        lookupFn: publicDns,
        fetchFn: async (input) => {
          const url = String(input);
          if (url === "https://example.org/post") {
            return new Response(
              `<html><head>
                <title>Example Post</title>
                <meta property="og:description" content="Great read" />
                <meta property="og:image" content="https://example.org/og.jpg" />
              </head></html>`,
              { status: 200, headers: { "content-type": "text/html" } }
            );
          }
          if (url === "https://example.org/og.jpg") {
            return new Response(jpeg, { status: 200, headers: { "content-type": "image/jpeg" } });
          }
          throw new Error("Offline");
        },
      },
    });
    await workspace.initWorkspace();

    const okRes = await app.request("/api/links/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.org/post" }),
    });
    const okData = (await okRes.json()) as LinkPreviewResponse;
    expect(okData.metaStatus).toBe("ready");
    expect(okData.title).toBe("Example Post");
    expect(okData.description).toBe("Great read");
    expect(okData.thumbnailAssetId).toBeTruthy();

    const offlineRes = await app.request("/api/links/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://reddit.com/r/programming/comments/xyz/hello/" }),
    });
    expect(offlineRes.status).toBe(200);
    const offlineData = (await offlineRes.json()) as LinkPreviewResponse;
    expect(offlineData.metaStatus).toBe("fallback");
    expect(offlineData.platform).toBe("reddit");
    expect(offlineData.subtitle).toBe("r/programming");
  });

  it("blocks SSRF URLs and private redirects", async () => {
    const root = await makeTempDir("parking-ssrf-");
    const { app, workspace } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "Board"),
      linkPreviewDeps: {
        lookupFn: async (hostname) =>
          hostname === "internal.test"
            ? [{ address: "10.0.0.8", family: 4 }]
            : [{ address: "93.184.216.34", family: 4 }],
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1:4310/api/canvas" },
          }),
      },
    });
    await workspace.initWorkspace();

    for (const bad of [
      "file:///etc/passwd",
      "http://127.0.0.1:4310/api/canvas",
      "http://localhost/secret",
      "http://internal.test/admin",
    ]) {
      const res = await app.request("/api/links/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: bad }),
      });
      expect(res.status).toBe(400);
    }

    // Redirect to loopback is blocked cleanly and degrades to fallback without leaking data
    const redirectRes = await app.request("/api/links/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://example.com/redir" }),
    });
    expect(redirectRes.status).toBe(200);
    const redirectData = (await redirectRes.json()) as LinkPreviewResponse;
    expect(redirectData.metaStatus).toBe("fallback");
  });

  it("pinnedHttpGet handles Node 20/22 { all: true } lookup callbacks", async () => {
    const root = await makeTempDir("parking-pin-");
    const { linkPreview } = createApp({
      configPath: path.join(root, "config.json"),
      defaultDir: path.join(root, "Board"),
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("pinned-ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;

    try {
      const url = new URL(`http://fake.test:${port}/check`);
      const res = await (
        linkPreview as unknown as {
          pinnedHttpGet: (
            u: URL,
            records: Array<{ address: string; family: 4 | 6 }>,
            accept: string,
            maxBytes: number
          ) => Promise<{ status: number; body: Buffer }>;
        }
      ).pinnedHttpGet(url, [{ address: "127.0.0.1", family: 4 }], "*/*", 1024);

      expect(res.status).toBe(200);
      expect(res.body.toString("utf8")).toBe("pinned-ok");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
