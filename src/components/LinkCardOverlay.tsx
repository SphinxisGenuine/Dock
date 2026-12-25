import { memo, useState } from "react";
import { Copy, ExternalLink, Globe, Play, RefreshCw } from "lucide-react";
import type { LinkElement } from "../../shared/canvas";
import { retryLinkPreview } from "../canvas/ingestion";
import { thumbUrl } from "../lib/api";
import { isSafeExternalUrl } from "../lib/urlParser";
import { GitHubIcon, RedditIcon, XIcon, YouTubeIcon } from "./PlatformIcons";

interface LinkCardOverlayProps {
  element: LinkElement;
  isSelected: boolean;
  isHovered?: boolean;
}

export const LinkCardOverlay = memo(function LinkCardOverlay({
  element,
  isSelected,
  isHovered = false,
}: LinkCardOverlayProps) {
  const [copied, setCopied] = useState(false);
  const safeUrl = isSafeExternalUrl(element.url) ? element.url : undefined;

  const hasThumb = Boolean(element.thumbnailAssetId);
  const isYouTube = element.platform === "youtube";
  const isReddit = element.platform === "reddit";
  const isX = element.platform === "x";
  const isGitHub = element.platform === "github";

  const badgeLabel = isYouTube
    ? element.subtitle ?? "YouTube"
    : isReddit
      ? element.platformMeta?.subreddit
        ? `r/${element.platformMeta.subreddit}`
        : "Reddit"
      : isX
        ? element.platformMeta?.handle
          ? `@${element.platformMeta.handle}`
          : "X"
        : isGitHub
          ? element.subtitle ?? "GitHub"
          : element.subtitle ?? "Link";

  const badgeBg = isYouTube
    ? "rgba(255,0,0,0.12)"
    : isReddit
      ? "rgba(255,69,0,0.12)"
      : isGitHub
        ? "rgba(110,118,129,0.18)"
        : isX
          ? "rgba(127,127,127,0.16)"
          : "var(--bg-hover)";

  const displayTitle =
    element.title ||
    (isYouTube
      ? "YouTube Video"
      : isReddit
        ? badgeLabel
        : isX
          ? `Post by ${badgeLabel}`
          : isGitHub
            ? badgeLabel
            : element.subtitle ?? element.url);

  const copyUrl = () => {
    void navigator.clipboard?.writeText(element.url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div
      style={{
        position: "absolute",
        left: element.x,
        top: element.y,
        width: element.width,
        height: element.height,
        borderRadius: 12,
        overflow: "hidden",
        background: "var(--bg-surface-solid)",
        boxShadow: isSelected
          ? "0 0 0 1.5px var(--accent), var(--shadow-md)"
          : "var(--shadow-sm)",
        display: "flex",
        flexDirection: "column",
        pointerEvents: "none",
      }}
    >
      {hasThumb && (
        <div
          style={{
            position: "relative",
            width: "100%",
            aspectRatio: isYouTube ? "16 / 9" : undefined,
            height: isYouTube ? undefined : isGitHub ? 148 : 138,
            background: "rgba(127,127,127,0.12)",
            overflow: "hidden",
            flexShrink: 0,
          }}
        >
          <img
            decoding="async"
            src={thumbUrl(element.thumbnailAssetId!, "md")}
            alt=""
            draggable={false}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
          {isYouTube && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: "rgba(0,0,0,0.16)",
              }}
            >
              <div
                style={{
                  width: 44,
                  height: 32,
                  borderRadius: 9,
                  background: "rgba(220,0,0,0.92)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "#fff",
                  boxShadow: "0 4px 12px rgba(0,0,0,0.35)",
                }}
              >
                <Play size={16} fill="#fff" />
              </div>
            </div>
          )}
        </div>
      )}

      <div
        style={{
          padding: "10px 12px",
          display: "flex",
          flexDirection: "column",
          gap: 5,
          flex: 1,
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              fontSize: 11,
              fontWeight: 600,
              padding: "2px 7px",
              borderRadius: 999,
              background: badgeBg,
              color: "var(--text-primary)",
              maxWidth: "100%",
              overflow: "hidden",
              whiteSpace: "nowrap",
              textOverflow: "ellipsis",
            }}
          >
            {isYouTube && <YouTubeIcon size={12} />}
            {isReddit && <RedditIcon size={12} />}
            {isX &&
              (element.faviconAssetId ? (
                <img
                  decoding="async"
                  src={thumbUrl(element.faviconAssetId, "sm")}
                  alt=""
                  width={13}
                  height={13}
                  style={{ borderRadius: "50%" }}
                />
              ) : (
                <XIcon size={11} />
              ))}
            {isGitHub && <GitHubIcon size={12} />}
            {element.platform === "generic" &&
              (element.faviconAssetId ? (
                <img
                  decoding="async"
                  src={thumbUrl(element.faviconAssetId, "sm")}
                  alt=""
                  width={12}
                  height={12}
                  style={{ borderRadius: 2 }}
                />
              ) : (
                <Globe size={11} />
              ))}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{badgeLabel}</span>
          </span>

          {element.metaStatus === "pending" && (
            <span style={{ fontSize: 10.5, color: "var(--text-muted)" }}>Fetching…</span>
          )}
          {element.metaStatus === "fallback" && (
            <span style={{ fontSize: 10.5, color: "var(--text-muted)" }}>Offline</span>
          )}
        </div>

        <div
          style={{
            fontSize: 13.5,
            fontWeight: 600,
            lineHeight: 1.32,
            color: "var(--text-primary)",
            display: "-webkit-box",
            WebkitLineClamp: hasThumb ? 2 : isX ? 1 : 3,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {displayTitle}
        </div>

        {element.description && (isX || !hasThumb) && (
          <div
            style={{
              fontSize: isX ? 12.5 : 12,
              lineHeight: 1.45,
              color: isX ? "var(--text-primary)" : "var(--text-secondary)",
              display: "-webkit-box",
              WebkitLineClamp: isX ? (hasThumb ? 3 : 6) : 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
              whiteSpace: isX ? "pre-line" : undefined,
            }}
          >
            {element.description}
          </div>
        )}
      </div>

      {/* Interactive hover actions */}
      <div
        style={{
          position: "absolute",
          top: 8,
          right: 8,
          display: "flex",
          gap: 4,
          opacity: isHovered || isSelected ? 1 : 0,
          transition: "opacity 120ms ease",
          pointerEvents: isHovered || isSelected ? "auto" : "none",
        }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {safeUrl && (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open link"
            style={actionBtnStyle}
          >
            <ExternalLink size={12} />
          </a>
        )}
        <button onClick={copyUrl} title={copied ? "Copied!" : "Copy URL"} style={actionBtnStyle}>
          <Copy size={12} />
        </button>
        {element.metaStatus === "fallback" && (
          <button
            onClick={() => void retryLinkPreview(element.id)}
            title="Retry preview"
            style={actionBtnStyle}
          >
            <RefreshCw size={12} />
          </button>
        )}
      </div>
    </div>
  );
});

const actionBtnStyle: React.CSSProperties = {
  width: 26,
  height: 26,
  borderRadius: 7,
  border: "none",
  background: "var(--bg-surface)",
  backdropFilter: "blur(8px)",
  boxShadow: "var(--shadow-sm)",
  color: "var(--text-primary)",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "pointer",
  textDecoration: "none",
};
