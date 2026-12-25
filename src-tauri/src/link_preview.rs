use std::{
    net::{IpAddr, SocketAddr},
    sync::{Arc, LazyLock},
    time::Duration,
};

use regex::Regex;
use reqwest::{header, redirect::Policy, Client};
use serde::Deserialize;
use url::Url;

use crate::{
    assets::{AssetStore, SaveAssetInput},
    error::WorkspaceError,
    models::{LinkPlatform, LinkPlatformMeta, LinkPreviewResponse},
};

const FETCH_TIMEOUT_MS: u64 = 6000;
const MAX_REDIRECTS: usize = 5;
const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;
const USER_AGENT: &str = "PARKING/0.1 (local-first canvas link preview)";

static NUMERIC_ENTITY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"&#(\d+);").expect("valid regex"));
static TITLE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<title[^>]*>([\s\S]*?)</title>").expect("valid regex"));
static FAVICON_LINK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<link[^>]+rel=["'][^"']*(?:icon|apple-touch-icon)[^"']*["'][^>]*>"#)
        .expect("valid regex")
});
static HREF_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)href=["']([^"']+)["']"#).expect("valid regex"));
static P_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<p[^>]*>([\s\S]*?)</p>").expect("valid regex"));
static BR_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>").expect("valid regex"));
static HTML_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<[^>]+>").expect("valid regex"));
static MULTI_SPACE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"[ \t]+").expect("valid regex"));
static ALL_WHITESPACE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+").expect("valid regex"));

#[derive(Debug, Clone)]
pub struct ParsedUrlInfo {
    pub normalized_url: String,
    pub hostname: String,
    pub platform: LinkPlatform,
    pub subtitle: Option<String>,
    pub platform_meta: Option<LinkPlatformMeta>,
}

fn strip_www(hostname: &str) -> String {
    let lower = hostname.to_ascii_lowercase();
    lower.strip_prefix("www.").unwrap_or(&lower).to_string()
}

fn is_private_ipv4_octets(a: u8, b: u8, c: u8) -> bool {
    if a == 0 || a == 10 || a == 127 {
        return true;
    }
    if a == 100 && (64..=127).contains(&b) {
        return true;
    }
    if a == 169 && b == 254 {
        return true;
    }
    if a == 172 && (16..=31).contains(&b) {
        return true;
    }
    if a == 192 && b == 0 && (c == 0 || c == 2) {
        return true;
    }
    if a == 192 && b == 168 {
        return true;
    }
    if a == 198 && (b == 18 || b == 19) {
        return true;
    }
    if a == 198 && b == 51 && c == 100 {
        return true;
    }
    if a == 203 && b == 0 && c == 113 {
        return true;
    }
    if a >= 224 {
        return true;
    }
    false
}

pub fn is_private_or_reserved_ip_addr(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            is_private_ipv4_octets(a, b, c)
        }
        IpAddr::V6(v6) => {
            let seg = v6.segments();
            let all_zero_prefix =
                seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0;
            if all_zero_prefix && seg[5] == 0 && seg[6] == 0 && (seg[7] == 0 || seg[7] == 1) {
                return true;
            }
            if all_zero_prefix && seg[5] == 0 {
                return is_private_ipv4_octets(
                    (seg[6] >> 8) as u8,
                    (seg[6] & 0xff) as u8,
                    (seg[7] >> 8) as u8,
                );
            }
            if all_zero_prefix && seg[5] == 0xffff {
                return is_private_ipv4_octets(
                    (seg[6] >> 8) as u8,
                    (seg[6] & 0xff) as u8,
                    (seg[7] >> 8) as u8,
                );
            }
            if seg[0] == 0x0064
                && seg[1] == 0xff9b
                && seg[2] == 0
                && seg[3] == 0
                && seg[4] == 0
                && seg[5] == 0
            {
                return true;
            }
            if seg[0] == 0x2002 {
                return is_private_ipv4_octets(
                    (seg[1] >> 8) as u8,
                    (seg[1] & 0xff) as u8,
                    (seg[2] >> 8) as u8,
                );
            }
            if (seg[0] & 0xfe00) == 0xfc00 {
                return true;
            }
            if (seg[0] & 0xffc0) == 0xfe80 {
                return true;
            }
            if (seg[0] & 0xff00) == 0xff00 {
                return true;
            }
            false
        }
    }
}

pub fn is_private_or_reserved_ip(raw_ip: &str) -> bool {
    let trimmed = raw_ip
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']');
    let without_zone = trimmed.split('%').next().unwrap_or("");
    match without_zone.parse::<IpAddr>() {
        Ok(addr) => is_private_or_reserved_ip_addr(addr),
        Err(_) => true,
    }
}

pub fn parse_link_url(raw_url: &str) -> Result<ParsedUrlInfo, WorkspaceError> {
    let trimmed = raw_url.trim();
    let parsed =
        Url::parse(trimmed).map_err(|_| WorkspaceError::bad_request("INVALID_URL", "Invalid URL"))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(WorkspaceError::bad_request(
            "UNSUPPORTED_SCHEME",
            "Only http and https URLs are allowed",
        ));
    }

    let raw_host = parsed
        .host_str()
        .ok_or_else(|| WorkspaceError::bad_request("INVALID_URL", "Invalid URL host"))?;
    let host = strip_www(raw_host);
    let path_parts: Vec<&str> = parsed
        .path()
        .split('/')
        .filter(|s| !s.is_empty())
        .collect();
    let normalized_url = parsed.to_string();

    if host == "youtube.com" || host == "m.youtube.com" || host == "music.youtube.com" {
        let mut video_id: Option<String> = None;
        if parsed.path() == "/watch" {
            video_id = parsed
                .query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.into_owned())
                .filter(|v| !v.is_empty());
        } else if matches!(path_parts.first().copied(), Some("shorts" | "live" | "embed")) {
            video_id = path_parts.get(1).map(|s| s.to_string());
        }
        return Ok(ParsedUrlInfo {
            normalized_url,
            hostname: host,
            platform: LinkPlatform::Youtube,
            subtitle: Some("YouTube".to_string()),
            platform_meta: video_id.map(|vid| LinkPlatformMeta {
                video_id: Some(vid),
                ..Default::default()
            }),
        });
    }
    if host == "youtu.be" {
        let video_id = path_parts.first().map(|s| s.to_string());
        return Ok(ParsedUrlInfo {
            normalized_url,
            hostname: host,
            platform: LinkPlatform::Youtube,
            subtitle: Some("YouTube".to_string()),
            platform_meta: video_id.map(|vid| LinkPlatformMeta {
                video_id: Some(vid),
                ..Default::default()
            }),
        });
    }

    if matches!(
        host.as_str(),
        "reddit.com" | "old.reddit.com" | "new.reddit.com" | "np.reddit.com"
    ) {
        let mut subreddit: Option<String> = None;
        let mut post_id: Option<String> = None;
        if path_parts
            .first()
            .map_or(false, |s| s.eq_ignore_ascii_case("r"))
        {
            if let Some(sub) = path_parts.get(1) {
                subreddit = Some((*sub).to_string());
                if path_parts
                    .get(2)
                    .map_or(false, |s| s.eq_ignore_ascii_case("comments"))
                {
                    if let Some(pid) = path_parts.get(3) {
                        post_id = Some((*pid).to_string());
                    }
                }
            }
        }
        let subtitle = subreddit
            .as_ref()
            .map(|s| format!("r/{s}"))
            .unwrap_or_else(|| "Reddit".to_string());
        let meta = if subreddit.is_some() || post_id.is_some() {
            Some(LinkPlatformMeta {
                subreddit,
                post_id,
                ..Default::default()
            })
        } else {
            None
        };
        return Ok(ParsedUrlInfo {
            normalized_url,
            hostname: host,
            platform: LinkPlatform::Reddit,
            subtitle: Some(subtitle),
            platform_meta: meta,
        });
    }
    if host == "redd.it" {
        let post_id = path_parts.first().map(|s| s.to_string());
        return Ok(ParsedUrlInfo {
            normalized_url,
            hostname: host,
            platform: LinkPlatform::Reddit,
            subtitle: Some("Reddit".to_string()),
            platform_meta: post_id.map(|pid| LinkPlatformMeta {
                post_id: Some(pid),
                ..Default::default()
            }),
        });
    }

    if matches!(
        host.as_str(),
        "x.com" | "twitter.com" | "mobile.twitter.com" | "mobile.x.com"
    ) {
        let reserved = [
            "i",
            "home",
            "explore",
            "search",
            "notifications",
            "messages",
            "settings",
            "intent",
            "share",
        ];
        let handle = path_parts.first().and_then(|first| {
            let lower = first.to_ascii_lowercase();
            if reserved.contains(&lower.as_str()) {
                None
            } else {
                Some(first.trim_start_matches('@').to_string())
            }
        });
        let post_id = path_parts
            .iter()
            .position(|p| p.eq_ignore_ascii_case("status"))
            .and_then(|idx| path_parts.get(idx + 1))
            .map(|s| s.to_string());
        let subtitle = handle
            .as_ref()
            .map(|h| format!("@{h}"))
            .unwrap_or_else(|| "X".to_string());
        let meta = if handle.is_some() || post_id.is_some() {
            Some(LinkPlatformMeta {
                handle,
                post_id,
                ..Default::default()
            })
        } else {
            None
        };
        return Ok(ParsedUrlInfo {
            normalized_url,
            hostname: host,
            platform: LinkPlatform::X,
            subtitle: Some(subtitle),
            platform_meta: meta,
        });
    }

    if host == "github.com" || host == "gist.github.com" {
        let reserved = [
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
        ];
        let owner = path_parts.first().and_then(|first| {
            let lower = first.to_ascii_lowercase();
            if reserved.contains(&lower.as_str()) {
                None
            } else {
                Some((*first).to_string())
            }
        });
        let repo = owner.as_ref().and_then(|_| {
            path_parts.get(1).map(|r| {
                r.strip_suffix(".git")
                    .or_else(|| r.strip_suffix(".GIT"))
                    .unwrap_or(r)
                    .to_string()
            })
        });
        let section = path_parts.get(2).map(|s| s.to_ascii_lowercase());
        let num = path_parts.get(3).map(|s| s.to_string());

        if let (Some(owner), Some(repo), Some(section), Some(num)) =
            (owner.as_ref(), repo.as_ref(), section.as_deref(), num)
        {
            if section == "issues" || section == "pull" {
                let kind = if section == "issues" { "issue" } else { "pr" };
                return Ok(ParsedUrlInfo {
                    normalized_url,
                    hostname: host,
                    platform: LinkPlatform::Github,
                    subtitle: Some(format!("{owner}/{repo} #{num}")),
                    platform_meta: Some(LinkPlatformMeta {
                        owner: Some(owner.clone()),
                        repo: Some(repo.clone()),
                        kind: Some(kind.to_string()),
                        number: Some(num),
                        ..Default::default()
                    }),
                });
            }
        }
        if let (Some(owner), Some(repo)) = (owner.as_ref(), repo) {
            return Ok(ParsedUrlInfo {
                normalized_url,
                hostname: host,
                platform: LinkPlatform::Github,
                subtitle: Some(format!("{owner}/{repo}")),
                platform_meta: Some(LinkPlatformMeta {
                    owner: Some(owner.clone()),
                    repo: Some(repo),
                    kind: Some("repo".to_string()),
                    ..Default::default()
                }),
            });
        }
        if let Some(owner) = owner {
            return Ok(ParsedUrlInfo {
                normalized_url,
                hostname: host,
                platform: LinkPlatform::Github,
                subtitle: Some(format!("@{owner}")),
                platform_meta: Some(LinkPlatformMeta {
                    owner: Some(owner),
                    kind: Some("profile".to_string()),
                    ..Default::default()
                }),
            });
        }
        return Ok(ParsedUrlInfo {
            normalized_url,
            hostname: host,
            platform: LinkPlatform::Github,
            subtitle: Some("GitHub".to_string()),
            platform_meta: Some(LinkPlatformMeta {
                kind: Some("page".to_string()),
                ..Default::default()
            }),
        });
    }

    Ok(ParsedUrlInfo {
        normalized_url,
        hostname: host.clone(),
        platform: LinkPlatform::Generic,
        subtitle: Some(host),
        platform_meta: None,
    })
}

fn decode_html_entities(input: &str) -> String {
    let basic = input
        .replace("&amp;", "&")
        .replace("&AMP;", "&")
        .replace("&lt;", "<")
        .replace("&LT;", "<")
        .replace("&gt;", ">")
        .replace("&GT;", ">")
        .replace("&quot;", "\"")
        .replace("&QUOT;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&APOS;", "'");

    NUMERIC_ENTITY_RE
        .replace_all(&basic, |caps: &regex::Captures<'_>| {
            caps.get(1)
                .and_then(|m| m.as_str().parse::<u32>().ok())
                .and_then(char::from_u32)
                .map(|ch| ch.to_string())
                .unwrap_or_else(|| caps[0].to_string())
        })
        .trim()
        .to_string()
}

fn extract_meta_tag(html: &str, key: &str) -> Option<String> {
    let escaped = regex::escape(key);
    let p1 = format!(
        r#"(?i)<meta[^>]+(?:property|name)=["']{escaped}["'][^>]+content=["']([^"']+)["']"#
    );
    let p2 = format!(
        r#"(?i)<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']{escaped}["']"#
    );
    for pat in [p1, p2] {
        if let Ok(re) = Regex::new(&pat) {
            if let Some(caps) = re.captures(html) {
                if let Some(m) = caps.get(1) {
                    let decoded = decode_html_entities(m.as_str());
                    if !decoded.is_empty() {
                        return Some(decoded);
                    }
                }
            }
        }
    }
    None
}

fn extract_title_tag(html: &str) -> Option<String> {
    let caps = TITLE_RE.captures(html)?;
    let raw = caps.get(1)?.as_str();
    let collapsed = ALL_WHITESPACE_RE.replace_all(raw, " ");
    let decoded = decode_html_entities(&collapsed);
    if decoded.is_empty() {
        None
    } else {
        Some(decoded)
    }
}

fn extract_favicon_href(html: &str, base_url: &Url) -> Option<String> {
    for mat in FAVICON_LINK_RE.find_iter(html) {
        if let Some(caps) = HREF_RE.captures(mat.as_str()) {
            if let Some(href) = caps.get(1) {
                let decoded = decode_html_entities(href.as_str());
                if let Ok(joined) = base_url.join(&decoded) {
                    return Some(joined.to_string());
                }
            }
        }
    }
    base_url.join("/favicon.ico").ok().map(|u| u.to_string())
}

struct FetchedBytes {
    ok: bool,
    content_type: String,
    body: Vec<u8>,
}

pub struct LinkPreviewService {
    assets: Arc<AssetStore>,
}

impl LinkPreviewService {
    pub fn new(assets: Arc<AssetStore>) -> Self {
        Self { assets }
    }

    async fn resolve_and_assert_safe(&self, raw_url: &str) -> Result<(Url, Vec<SocketAddr>), WorkspaceError> {
        let parsed = Url::parse(raw_url)
            .map_err(|_| WorkspaceError::bad_request("INVALID_URL", "Invalid URL"))?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err(WorkspaceError::bad_request(
                "UNSUPPORTED_SCHEME",
                "Unsupported URL scheme",
            ));
        }
        let host = parsed
            .host_str()
            .ok_or_else(|| WorkspaceError::bad_request("INVALID_URL", "Invalid URL"))?;
        let hostname = host.to_ascii_lowercase();
        if hostname == "localhost" || hostname.ends_with(".localhost") {
            return Err(WorkspaceError::bad_request(
                "SSRF_BLOCKED",
                "Blocked local hostname",
            ));
        }

        let port = parsed.port_or_known_default().unwrap_or(80);
        let clean_host = hostname.trim_start_matches('[').trim_end_matches(']');
        if let Ok(ip_addr) = clean_host.parse::<IpAddr>() {
            if is_private_or_reserved_ip_addr(ip_addr) {
                return Err(WorkspaceError::bad_request(
                    "SSRF_BLOCKED",
                    "Blocked private or loopback IP",
                ));
            }
            return Ok((parsed, vec![SocketAddr::new(ip_addr, port)]));
        }

        let resolved: Vec<SocketAddr> = tokio::net::lookup_host((clean_host, port))
            .await
            .map_err(|_| WorkspaceError::bad_request("DNS_ERROR", "DNS resolution failed"))?
            .collect();

        if resolved.is_empty() {
            return Err(WorkspaceError::bad_request(
                "DNS_ERROR",
                "DNS resolution returned no addresses",
            ));
        }
        for addr in &resolved {
            if is_private_or_reserved_ip_addr(addr.ip()) {
                return Err(WorkspaceError::bad_request(
                    "SSRF_BLOCKED",
                    "Blocked private or loopback IP",
                ));
            }
        }

        let mut pinned = resolved;
        pinned.sort_by_key(|a| if a.is_ipv4() { 0 } else { 1 });
        Ok((parsed, pinned))
    }

    async fn safe_fetch_bytes(
        &self,
        raw_url: &str,
        accept: &str,
        max_bytes: usize,
    ) -> Result<FetchedBytes, WorkspaceError> {
        let mut current_url = raw_url.to_string();

        for hop in 0..=MAX_REDIRECTS {
            let (parsed, pinned_addrs) = self.resolve_and_assert_safe(&current_url).await?;
            let host = parsed
                .host_str()
                .ok_or_else(|| WorkspaceError::bad_request("INVALID_URL", "Invalid URL"))?
                .to_string();

            let client = Client::builder()
                .redirect(Policy::none())
                .timeout(Duration::from_millis(FETCH_TIMEOUT_MS))
                .resolve_to_addrs(&host, &pinned_addrs)
                .build()
                .map_err(|e| WorkspaceError::internal("HTTP_CLIENT_ERROR", e.to_string()))?;

            let mut res = client
                .get(parsed.clone())
                .header(header::USER_AGENT, USER_AGENT)
                .header(header::ACCEPT, accept)
                .send()
                .await
                .map_err(|e| WorkspaceError::bad_request("FETCH_ERROR", e.to_string()))?;

            let status = res.status();
            if status.is_redirection() {
                let location = res
                    .headers()
                    .get(header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| WorkspaceError::bad_request("REDIRECT_ERROR", "Missing redirect location"))?;
                if hop == MAX_REDIRECTS {
                    return Err(WorkspaceError::bad_request("REDIRECT_ERROR", "Too many redirects"));
                }
                let next = parsed
                    .join(location)
                    .map_err(|_| WorkspaceError::bad_request("REDIRECT_ERROR", "Invalid redirect URL"))?;
                current_url = next.to_string();
                continue;
            }

            let content_type = res
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();

            let mut body = Vec::new();
            while let Some(chunk) = res
                .chunk()
                .await
                .map_err(|e| WorkspaceError::bad_request("FETCH_ERROR", e.to_string()))?
            {
                if body.len() + chunk.len() > max_bytes {
                    return Err(WorkspaceError::bad_request(
                        "RESPONSE_TOO_LARGE",
                        "Response exceeded size limit",
                    ));
                }
                body.extend_from_slice(&chunk);
            }

            return Ok(FetchedBytes {
                ok: status.is_success(),
                content_type,
                body,
            });
        }

        Err(WorkspaceError::bad_request(
            "REDIRECT_ERROR",
            "Redirect limit exceeded",
        ))
    }

    async fn fetch_and_cache_image(&self, image_url: &str, hint_name: &str) -> Option<String> {
        let res = self
            .safe_fetch_bytes(
                image_url,
                "image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5",
                MAX_IMAGE_BYTES,
            )
            .await
            .ok()?;
        if !res.ok || res.body.is_empty() {
            return None;
        }
        let ct = if res.content_type.is_empty() {
            "image/jpeg".to_string()
        } else {
            res.content_type.to_ascii_lowercase()
        };
        if !ct.starts_with("image/") || ct.contains("svg") {
            return None;
        }
        let meta = self
            .assets
            .save_asset(SaveAssetInput {
                data: res.body,
                original_name: hint_name.to_string(),
                mime_type: ct,
            })
            .await
            .ok()?;
        Some(meta.id)
    }

    async fn preview_youtube(&self, parsed: ParsedUrlInfo) -> LinkPreviewResponse {
        let video_id = parsed.platform_meta.as_ref().and_then(|m| m.video_id.clone());
        let mut title: Option<String> = None;
        let mut author: Option<String> = None;
        let mut remote_thumb: Option<String> = None;

        if let Ok(oembed_url) = Url::parse_with_params(
            "https://www.youtube.com/oembed",
            &[("url", parsed.normalized_url.as_str()), ("format", "json")],
        ) {
            if let Ok(res) = self
                .safe_fetch_bytes(oembed_url.as_str(), "application/json", MAX_TEXT_BYTES)
                .await
            {
                if res.ok {
                    #[derive(Deserialize)]
                    struct YtOembed {
                        title: Option<String>,
                        author_name: Option<String>,
                        thumbnail_url: Option<String>,
                    }
                    if let Ok(data) = serde_json::from_slice::<YtOembed>(&res.body) {
                        title = data.title.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
                        author = data
                            .author_name
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty());
                        remote_thumb = data.thumbnail_url;
                    }
                }
            }
        }

        let mut candidates = Vec::new();
        if let Some(t) = remote_thumb {
            candidates.push(t);
        }
        if let Some(ref vid) = video_id {
            if let Ok(ytimg) = Url::parse(&format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")) {
                candidates.push(ytimg.to_string());
            }
        }

        let hint = format!("yt-{}.jpg", video_id.as_deref().unwrap_or("thumb"));
        let mut thumbnail_asset_id = None;
        for candidate in candidates {
            if let Some(id) = self.fetch_and_cache_image(&candidate, &hint).await {
                thumbnail_asset_id = Some(id);
                break;
            }
        }

        let ready = title.is_some() || thumbnail_asset_id.is_some();
        LinkPreviewResponse {
            url: parsed.normalized_url,
            platform: LinkPlatform::Youtube,
            title,
            subtitle: if ready {
                Some(author.unwrap_or_else(|| "YouTube".to_string()))
            } else {
                parsed.subtitle
            },
            description: None,
            thumbnail_asset_id,
            favicon_asset_id: None,
            meta_status: if ready { "ready" } else { "fallback" }.to_string(),
            platform_meta: parsed.platform_meta,
        }
    }

    async fn preview_x(&self, parsed: ParsedUrlInfo) -> LinkPreviewResponse {
        let post_id = parsed.platform_meta.as_ref().and_then(|m| m.post_id.clone());

        if let Some(ref pid) = post_id {
            if pid.chars().all(|c| c.is_ascii_digit()) {
                if let Ok(syn_url) = Url::parse_with_params(
                    "https://cdn.syndication.twimg.com/tweet-result",
                    &[("id", pid.as_str()), ("lang", "en"), ("token", "a")],
                ) {
                    if let Ok(res) = self
                        .safe_fetch_bytes(syn_url.as_str(), "application/json", MAX_TEXT_BYTES)
                        .await
                    {
                        if res.ok {
                            #[derive(Deserialize)]
                            struct SynUser {
                                name: Option<String>,
                                screen_name: Option<String>,
                                profile_image_url_https: Option<String>,
                            }
                            #[derive(Deserialize)]
                            struct SynMedia {
                                media_url_https: Option<String>,
                            }
                            #[derive(Deserialize)]
                            struct SynPhoto {
                                url: Option<String>,
                            }
                            #[derive(Deserialize)]
                            #[serde(rename_all = "camelCase")]
                            struct SynTweet {
                                text: Option<String>,
                                user: Option<SynUser>,
                                media_details: Option<Vec<SynMedia>>,
                                photos: Option<Vec<SynPhoto>>,
                            }

                            if let Ok(data) = serde_json::from_slice::<SynTweet>(&res.body) {
                                let handle = data
                                    .user
                                    .as_ref()
                                    .and_then(|u| u.screen_name.clone())
                                    .or_else(|| {
                                        parsed.platform_meta.as_ref().and_then(|m| m.handle.clone())
                                    });
                                let author_name = data
                                    .user
                                    .as_ref()
                                    .and_then(|u| u.name.as_ref())
                                    .map(|s| s.trim().to_string())
                                    .filter(|s| !s.is_empty());
                                let tweet_text = data
                                    .text
                                    .as_ref()
                                    .map(|s| s.trim().to_string())
                                    .filter(|s| !s.is_empty());
                                let media_url = data
                                    .media_details
                                    .as_ref()
                                    .and_then(|m| m.first())
                                    .and_then(|m| m.media_url_https.clone())
                                    .or_else(|| {
                                        data.photos
                                            .as_ref()
                                            .and_then(|p| p.first())
                                            .and_then(|p| p.url.clone())
                                    });
                                let avatar_url = data
                                    .user
                                    .as_ref()
                                    .and_then(|u| u.profile_image_url_https.clone());

                                let (thumbnail_asset_id, favicon_asset_id) = tokio::join!(
                                    async {
                                        match media_url.as_deref() {
                                            Some(u) => {
                                                self.fetch_and_cache_image(u, &format!("x-{pid}.jpg"))
                                                    .await
                                            }
                                            None => None,
                                        }
                                    },
                                    async {
                                        match avatar_url.as_deref() {
                                            Some(u) => {
                                                let h = handle.as_deref().unwrap_or(pid.as_str());
                                                self.fetch_and_cache_image(
                                                    u,
                                                    &format!("x-avatar-{h}.jpg"),
                                                )
                                                .await
                                            }
                                            None => None,
                                        }
                                    }
                                );

                                if tweet_text.is_some()
                                    || author_name.is_some()
                                    || thumbnail_asset_id.is_some()
                                {
                                    let subtitle = handle
                                        .as_ref()
                                        .map(|h| format!("@{h}"))
                                        .or_else(|| parsed.subtitle.clone());
                                    let title = match author_name {
                                        Some(name) => Some(match handle.as_ref() {
                                            Some(h) => format!("{name} (@{h})"),
                                            None => name,
                                        }),
                                        None => parsed.subtitle.clone(),
                                    };
                                    let mut next_meta = parsed.platform_meta.clone().unwrap_or_default();
                                    next_meta.handle = handle;
                                    return LinkPreviewResponse {
                                        url: parsed.normalized_url,
                                        platform: LinkPlatform::X,
                                        title,
                                        subtitle,
                                        description: tweet_text.map(|t| t.chars().take(420).collect()),
                                        thumbnail_asset_id,
                                        favicon_asset_id,
                                        meta_status: "ready".to_string(),
                                        platform_meta: Some(next_meta),
                                    };
                                }
                            }
                        }
                    }
                }
            }
        }

        if let Ok(oembed_url) = Url::parse_with_params(
            "https://publish.twitter.com/oembed",
            &[
                ("omit_script", "true"),
                ("url", parsed.normalized_url.as_str()),
            ],
        ) {
            if let Ok(res) = self
                .safe_fetch_bytes(oembed_url.as_str(), "application/json", MAX_TEXT_BYTES)
                .await
            {
                if res.ok {
                    #[derive(Deserialize)]
                    struct XOembed {
                        author_name: Option<String>,
                        html: Option<String>,
                    }
                    if let Ok(data) = serde_json::from_slice::<XOembed>(&res.body) {
                        let snippet = data.html.as_deref().and_then(|html| {
                            let raw_body = P_TAG_RE
                                .captures(html)
                                .and_then(|c| c.get(1))
                                .map(|m| m.as_str())
                                .unwrap_or(html);
                            let with_nl = BR_TAG_RE.replace_all(raw_body, "\n");
                            let stripped = HTML_TAG_RE.replace_all(&with_nl, " ");
                            let collapsed = MULTI_SPACE_RE.replace_all(&stripped, " ");
                            let decoded = decode_html_entities(&collapsed);
                            if decoded.is_empty() {
                                None
                            } else {
                                Some(decoded.chars().take(420).collect::<String>())
                            }
                        });
                        let title = data.author_name.as_ref().map(|author| {
                            match parsed.subtitle.as_ref() {
                                Some(sub) => format!("{author} ({sub})"),
                                None => author.clone(),
                            }
                        });
                        let ready = data.author_name.is_some() || snippet.is_some();
                        return LinkPreviewResponse {
                            url: parsed.normalized_url,
                            platform: LinkPlatform::X,
                            title,
                            subtitle: parsed.subtitle,
                            description: snippet,
                            thumbnail_asset_id: None,
                            favicon_asset_id: None,
                            meta_status: if ready { "ready" } else { "fallback" }.to_string(),
                            platform_meta: parsed.platform_meta,
                        };
                    }
                }
            }
        }

        LinkPreviewResponse {
            url: parsed.normalized_url,
            platform: LinkPlatform::X,
            title: None,
            subtitle: parsed.subtitle,
            description: None,
            thumbnail_asset_id: None,
            favicon_asset_id: None,
            meta_status: "fallback".to_string(),
            platform_meta: parsed.platform_meta,
        }
    }

    async fn preview_html_page(&self, parsed: ParsedUrlInfo) -> LinkPreviewResponse {
        let fallback = LinkPreviewResponse {
            url: parsed.normalized_url.clone(),
            platform: parsed.platform,
            title: None,
            subtitle: parsed.subtitle.clone(),
            description: None,
            thumbnail_asset_id: None,
            favicon_asset_id: None,
            meta_status: "fallback".to_string(),
            platform_meta: parsed.platform_meta.clone(),
        };

        let Ok(res) = self
            .safe_fetch_bytes(
                &parsed.normalized_url,
                "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
                MAX_TEXT_BYTES,
            )
            .await
        else {
            return fallback;
        };
        if !res.ok {
            return fallback;
        }
        let ct_lower = res.content_type.to_ascii_lowercase();
        if !ct_lower.contains("html") && !ct_lower.contains("xml") {
            return fallback;
        }

        let html = String::from_utf8_lossy(&res.body);
        let title = extract_meta_tag(&html, "og:title")
            .or_else(|| extract_meta_tag(&html, "twitter:title"))
            .or_else(|| extract_title_tag(&html));
        let description = extract_meta_tag(&html, "og:description")
            .or_else(|| extract_meta_tag(&html, "description"))
            .or_else(|| extract_meta_tag(&html, "twitter:description"));
        let og_image_raw = extract_meta_tag(&html, "og:image")
            .or_else(|| extract_meta_tag(&html, "twitter:image"));

        let base_url = Url::parse(&parsed.normalized_url).ok();
        let og_image_url = og_image_raw
            .as_deref()
            .and_then(|raw| base_url.as_ref()?.join(raw).ok())
            .map(|u| u.to_string());
        let favicon_url = base_url
            .as_ref()
            .and_then(|b| extract_favicon_href(&html, b));

        let (thumbnail_asset_id, favicon_asset_id) = tokio::join!(
            async {
                match og_image_url.as_deref() {
                    Some(u) => self.fetch_and_cache_image(u, "og-thumb.jpg").await,
                    None => None,
                }
            },
            async {
                if parsed.platform == LinkPlatform::Generic {
                    match favicon_url.as_deref() {
                        Some(u) => self.fetch_and_cache_image(u, "favicon.png").await,
                        None => None,
                    }
                } else {
                    None
                }
            }
        );

        let ready = title.is_some() || description.is_some() || thumbnail_asset_id.is_some();
        LinkPreviewResponse {
            url: parsed.normalized_url,
            platform: parsed.platform,
            title: title.map(|t| t.chars().take(200).collect()),
            subtitle: parsed.subtitle,
            description: description.map(|d| d.chars().take(320).collect()),
            thumbnail_asset_id,
            favicon_asset_id,
            meta_status: if ready { "ready" } else { "fallback" }.to_string(),
            platform_meta: parsed.platform_meta,
        }
    }

    pub async fn preview_link(&self, raw_url: &str) -> Result<LinkPreviewResponse, WorkspaceError> {
        let parsed = parse_link_url(raw_url)?;

        if let Err(err) = self.resolve_and_assert_safe(&parsed.normalized_url).await {
            if err.code == "SSRF_BLOCKED" {
                return Err(err);
            }
            return Ok(LinkPreviewResponse {
                url: parsed.normalized_url,
                platform: parsed.platform,
                title: None,
                subtitle: parsed.subtitle,
                description: None,
                thumbnail_asset_id: None,
                favicon_asset_id: None,
                meta_status: "fallback".to_string(),
                platform_meta: parsed.platform_meta,
            });
        }

        match parsed.platform {
            LinkPlatform::Youtube => Ok(self.preview_youtube(parsed).await),
            LinkPlatform::X => Ok(self.preview_x(parsed).await),
            _ => Ok(self.preview_html_page(parsed).await),
        }
    }
}
