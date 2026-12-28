use std::{
    collections::HashMap,
    net::SocketAddr,
    path::{Component, Path, PathBuf},
    sync::Arc,
};

use axum::{
    body::{to_bytes, Body},
    extract::{DefaultBodyLimit, Multipart, Path as AxumPath, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use tokio::fs;
use tower_http::cors::{AllowOrigin, CorsLayer};
use url::Url;

use crate::{
    assets::{AssetStore, SaveAssetInput, ThumbnailSize},
    error::WorkspaceError,
    link_preview::LinkPreviewService,
    models::{
        CommitQuickNoteRequest, HealthResponse, LinkPreviewRequest, OpenFolderRequest,
        SaveQuickNoteRequest,
    },
    workspace::{WorkspaceManager, WorkspaceOptions},
};

pub const DEFAULT_HOST: &str = "127.0.0.1";
pub const DEFAULT_PORT: u16 = 4310;

const MAX_CANVAS_BYTES: usize = 25 * 1024 * 1024;
const MAX_ASSET_BYTES: usize = 250 * 1024 * 1024;
const MAX_COVER_BYTES: usize = 5 * 1024 * 1024;
const MAX_TEXT_ASSET_BYTES: usize = 10 * 1024 * 1024;

#[derive(Clone)]
pub struct AppState {
    pub workspace: Arc<WorkspaceManager>,
    pub assets: Arc<AssetStore>,
    pub link_preview: Arc<LinkPreviewService>,
    pub dist_dir: Option<PathBuf>,
    pub canvas_events: tokio::sync::broadcast::Sender<()>,
}

impl AppState {
    pub fn new(options: WorkspaceOptions, dist_dir: Option<PathBuf>) -> Self {
        let workspace = Arc::new(WorkspaceManager::new(options));
        let assets = Arc::new(AssetStore::new(workspace.clone()));
        let link_preview = Arc::new(LinkPreviewService::new(assets.clone()));
        let (canvas_events, _) = tokio::sync::broadcast::channel(16);
        Self {
            workspace,
            assets,
            link_preview,
            dist_dir,
            canvas_events,
        }
    }
}

fn is_allowed_host_header(host_header: Option<&str>) -> bool {
    let Some(raw) = host_header else {
        return true;
    };
    let trimmed = raw.trim().to_ascii_lowercase();
    let hostname = if let Some(rest) = trimmed.strip_prefix('[') {
        let Some(idx) = rest.find(']') else {
            return false;
        };
        &rest[..idx]
    } else {
        trimmed.split(':').next().unwrap_or("")
    };
    matches!(hostname, "127.0.0.1" | "localhost" | "::1")
}

fn is_tauri_origin(origin: &str) -> bool {
    let Ok(parsed) = Url::parse(origin) else {
        return false;
    };
    let host = parsed
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    (parsed.scheme() == "tauri" && host == "localhost")
        || ((parsed.scheme() == "http" || parsed.scheme() == "https") && host == "tauri.localhost")
}

fn is_allowed_origin_header(origin_header: Option<&str>) -> bool {
    let Some(raw) = origin_header else {
        return true;
    };
    if is_tauri_origin(raw) {
        return true;
    }
    let Ok(parsed) = Url::parse(raw) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    let host = parsed
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1")
}

fn exceeds_content_length(headers: &HeaderMap, max_bytes: usize) -> bool {
    headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok())
        .is_some_and(|n| n > max_bytes)
}

async fn security_middleware(req: Request, next: Next) -> Response {
    let host = req.headers().get(header::HOST).and_then(|v| v.to_str().ok());
    if !is_allowed_host_header(host) {
        return WorkspaceError::forbidden("INVALID_HOST", "Forbidden host header").into_response();
    }

    let req_path = req.uri().path().to_string();
    let method = req.method().clone();
    let is_mutating = matches!(
        method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    );

    if req_path.starts_with("/api/") && is_mutating {
        let origin = req
            .headers()
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok());
        if !is_allowed_origin_header(origin) {
            return WorkspaceError::forbidden("CSRF_BLOCKED", "Cross-origin request blocked")
                .into_response();
        }

        let fetch_site = req
            .headers()
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok());
        if fetch_site == Some("cross-site") && !origin.is_some_and(is_tauri_origin) {
            return WorkspaceError::forbidden("CSRF_BLOCKED", "Cross-site request blocked")
                .into_response();
        }

        let is_json_route = matches!(
            req_path.as_str(),
            "/api/canvas"
                | "/api/folders/open"
                | "/api/links/preview"
                | "/api/quick-note"
                | "/api/quick-note/commit"
        );
        if is_json_route {
            let ct = req
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !ct.starts_with("application/json") {
                return WorkspaceError::unsupported_media(
                    "INVALID_CONTENT_TYPE",
                    "Content-Type must be application/json",
                )
                .into_response();
            }
        }
    }

    let mut res = next.run(req).await;
    res.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

async fn health_handler() -> Json<HealthResponse> {
    Json(HealthResponse { ok: true })
}

async fn get_canvas_handler(
    State(state): State<AppState>,
) -> Result<impl IntoResponse, WorkspaceError> {
    let res = state.workspace.load_canvas().await?;
    Ok(Json(res))
}

async fn put_canvas_handler(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Body,
) -> Result<impl IntoResponse, WorkspaceError> {
    if exceeds_content_length(&headers, MAX_CANVAS_BYTES) {
        return Err(WorkspaceError::payload_too_large(
            "PAYLOAD_TOO_LARGE",
            "Canvas payload too large",
        ));
    }
    let bytes = to_bytes(body, MAX_CANVAS_BYTES).await.map_err(|_| {
        WorkspaceError::payload_too_large("PAYLOAD_TOO_LARGE", "Canvas payload too large")
    })?;
    let payload: Value = serde_json::from_slice(&bytes)
        .map_err(|_| WorkspaceError::bad_request("INVALID_JSON", "Invalid JSON body"))?;
    let expected_folder = query.get("folder").map(String::as_str);
    let res = state.workspace.save_canvas_for(payload, expected_folder).await?;
    Ok(Json(res))
}

async fn recent_folders_handler(
    State(state): State<AppState>,
) -> Result<impl IntoResponse, WorkspaceError> {
    let res = state.workspace.list_recent_folders().await?;
    Ok(Json(res))
}

async fn open_folder_handler(
    State(state): State<AppState>,
    body: BytesWrapper,
) -> Result<impl IntoResponse, WorkspaceError> {
    let req: OpenFolderRequest = serde_json::from_slice(&body.0)
        .map_err(|_| WorkspaceError::bad_request("INVALID_JSON", "Invalid JSON body"))?;
    let Some(path_str) = req.path.as_ref().and_then(Value::as_str) else {
        return Err(WorkspaceError::bad_request(
            "INVALID_PATH",
            "Missing folder path",
        ));
    };
    state.workspace.open_folder(path_str).await?;
    let canvas = state.workspace.load_canvas().await?;
    Ok(Json(canvas))
}

struct BytesWrapper(bytes::Bytes);

impl<S> axum::extract::FromRequest<S> for BytesWrapper
where
    S: Send + Sync,
{
    type Rejection = WorkspaceError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let bytes = bytes::Bytes::from_request(req, state)
            .await
            .map_err(|_| WorkspaceError::bad_request("INVALID_BODY", "Failed to read body"))?;
        Ok(Self(bytes))
    }
}

async fn upload_asset_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, WorkspaceError> {
    if exceeds_content_length(&headers, MAX_ASSET_BYTES) {
        return Err(WorkspaceError::payload_too_large(
            "PAYLOAD_TOO_LARGE",
            "Asset exceeds max upload size",
        ));
    }

    let mut file_data: Option<(Vec<u8>, String, String)> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|_| WorkspaceError::bad_request("MISSING_FILE", "Invalid multipart upload"))?
    {
        if field.name() == Some("file") {
            let file_name = field.file_name().unwrap_or("upload.bin").to_string();
            let content_type = field
                .content_type()
                .unwrap_or("application/octet-stream")
                .to_string();
            let data = field.bytes().await.map_err(|_| {
                WorkspaceError::payload_too_large(
                    "PAYLOAD_TOO_LARGE",
                    "Asset exceeds max upload size",
                )
            })?;
            if data.len() > MAX_ASSET_BYTES {
                return Err(WorkspaceError::payload_too_large(
                    "PAYLOAD_TOO_LARGE",
                    "Asset exceeds max upload size",
                ));
            }
            file_data = Some((data.to_vec(), file_name, content_type));
            break;
        }
    }

    let Some((data, original_name, mime_type)) = file_data else {
        return Err(WorkspaceError::bad_request(
            "MISSING_FILE",
            "Missing multipart 'file' field",
        ));
    };

    let meta = state
        .assets
        .save_asset(SaveAssetInput {
            data,
            original_name,
            mime_type,
        })
        .await?;
    Ok((StatusCode::CREATED, Json(meta)))
}

async fn get_asset_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    headers: HeaderMap,
) -> Result<Response, WorkspaceError> {
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    state.assets.get_asset(&id, range).await
}

async fn get_thumb_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Response, WorkspaceError> {
    let raw_size = query.get("size").map(String::as_str).unwrap_or("sm");
    let Some(size) = ThumbnailSize::parse(raw_size) else {
        return Err(WorkspaceError::bad_request(
            "INVALID_THUMB_SIZE",
            "Invalid thumbnail size",
        ));
    };
    state.assets.get_thumbnail(&id, size).await
}

async fn upload_cover_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    req: Request,
) -> Result<impl IntoResponse, WorkspaceError> {
    if exceeds_content_length(req.headers(), MAX_COVER_BYTES) {
        return Err(WorkspaceError::payload_too_large(
            "PAYLOAD_TOO_LARGE",
            "Cover payload too large",
        ));
    }

    let content_type = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let data: Vec<u8> = if content_type.contains("multipart/form-data") {
        let mut multipart = <Multipart as axum::extract::FromRequest<AppState>>::from_request(
            req,
            &state,
        )
        .await
        .map_err(|_| WorkspaceError::bad_request("MISSING_FILE", "Invalid multipart upload"))?;

        let mut extracted = None;
        while let Some(field) = multipart
            .next_field()
            .await
            .map_err(|_| WorkspaceError::bad_request("MISSING_FILE", "Invalid multipart upload"))?
        {
            if field.name() == Some("file") {
                let bytes = field.bytes().await.map_err(|_| {
                    WorkspaceError::payload_too_large(
                        "PAYLOAD_TOO_LARGE",
                        "Cover payload too large",
                    )
                })?;
                extracted = Some(bytes.to_vec());
                break;
            }
        }
        extracted.ok_or_else(|| {
            WorkspaceError::bad_request("MISSING_FILE", "Missing multipart 'file' field")
        })?
    } else {
        let bytes = to_bytes(req.into_body(), MAX_COVER_BYTES).await.map_err(|_| {
            WorkspaceError::payload_too_large("PAYLOAD_TOO_LARGE", "Cover payload too large")
        })?;
        bytes.to_vec()
    };

    if data.len() > MAX_COVER_BYTES {
        return Err(WorkspaceError::payload_too_large(
            "PAYLOAD_TOO_LARGE",
            "Cover payload too large",
        ));
    }
    if data.is_empty() {
        return Err(WorkspaceError::bad_request(
            "EMPTY_COVER",
            "Empty cover payload",
        ));
    }

    state.assets.save_cover(&id, data).await?;
    Ok((StatusCode::CREATED, Json(json!({ "ok": true }))))
}

async fn update_text_asset_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    headers: HeaderMap,
    body: Body,
) -> Result<impl IntoResponse, WorkspaceError> {
    if exceeds_content_length(&headers, MAX_TEXT_ASSET_BYTES) {
        return Err(WorkspaceError::payload_too_large(
            "PAYLOAD_TOO_LARGE",
            "Text asset payload too large",
        ));
    }

    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let bytes = to_bytes(body, MAX_TEXT_ASSET_BYTES).await.map_err(|_| {
        WorkspaceError::payload_too_large("PAYLOAD_TOO_LARGE", "Text asset payload too large")
    })?;

    let content = if ct.starts_with("application/json") {
        let parsed: Value = serde_json::from_slice(&bytes)
            .map_err(|_| WorkspaceError::bad_request("INVALID_JSON", "Invalid JSON body"))?;
        parsed
            .get("content")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                WorkspaceError::bad_request("INVALID_CONTENT", "Missing string 'content' field")
            })?
            .to_string()
    } else if ct.starts_with("text/") {
        String::from_utf8(bytes.to_vec())
            .map_err(|_| WorkspaceError::bad_request("INVALID_CONTENT", "Body must be valid UTF-8"))?
    } else {
        return Err(WorkspaceError::unsupported_media(
            "INVALID_CONTENT_TYPE",
            "Content-Type must be application/json or text/*",
        ));
    };

    let meta = state.assets.update_text_asset(&id, &content).await?;
    Ok(Json(meta))
}

async fn delete_asset_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Result<impl IntoResponse, WorkspaceError> {
    state.assets.delete_asset(&id).await?;
    Ok(Json(json!({ "deleted": true })))
}

async fn link_preview_handler(
    State(state): State<AppState>,
    body: BytesWrapper,
) -> Result<impl IntoResponse, WorkspaceError> {
    let req: LinkPreviewRequest = serde_json::from_slice(&body.0)
        .map_err(|_| WorkspaceError::bad_request("INVALID_JSON", "Invalid JSON body"))?;
    let Some(url_str) = req.url.as_ref().and_then(Value::as_str) else {
        return Err(WorkspaceError::bad_request("INVALID_URL", "Missing URL"));
    };
    let preview = state.link_preview.preview_link(url_str).await?;
    Ok(Json(preview))
}

async fn get_quick_note_handler(
    State(state): State<AppState>,
) -> Result<impl IntoResponse, WorkspaceError> {
    let draft = state.workspace.load_quick_note().await?;
    Ok(Json(draft))
}

async fn put_quick_note_handler(
    State(state): State<AppState>,
    body: BytesWrapper,
) -> Result<impl IntoResponse, WorkspaceError> {
    let req: SaveQuickNoteRequest = serde_json::from_slice(&body.0)
        .map_err(|_| WorkspaceError::bad_request("INVALID_JSON", "Invalid JSON body"))?;
    let title = req.title.as_deref().unwrap_or("");
    let content = req.content.as_deref().unwrap_or("");
    let draft = state.workspace.save_quick_note(title, content).await?;
    Ok(Json(draft))
}

async fn commit_quick_note_handler(
    State(state): State<AppState>,
    body: BytesWrapper,
) -> Result<impl IntoResponse, WorkspaceError> {
    let req: CommitQuickNoteRequest = serde_json::from_slice(&body.0)
        .map_err(|_| WorkspaceError::bad_request("INVALID_JSON", "Invalid JSON body"))?;
    let title = req.title.as_deref().unwrap_or("");
    let content = req.content.as_deref().unwrap_or("");
    let res = state.workspace.commit_quick_note(title, content).await?;
    let _ = state.canvas_events.send(());
    Ok((StatusCode::CREATED, Json(res)))
}

fn static_mime_type(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

async fn fallback_handler(State(state): State<AppState>, req: Request) -> Response {
    let req_path = req.uri().path().to_string();
    if req_path.starts_with("/api/") {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "Not found" }))).into_response();
    }

    let Some(dist_dir) = state.dist_dir else {
        return (
            StatusCode::NOT_FOUND,
            "Frontend served by Tauri WebView or Vite dev server.",
        )
            .into_response();
    };

    let rel_raw = if req_path == "/" {
        "index.html"
    } else {
        req_path.trim_start_matches('/')
    };
    let rel_path = Path::new(rel_raw);
    if rel_path
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
    {
        return (StatusCode::FORBIDDEN, "Forbidden").into_response();
    }

    let candidate = dist_dir.join(rel_path);
    if let (Ok(real_base), Ok(real_target)) = (
        std::fs::canonicalize(&dist_dir),
        std::fs::canonicalize(&candidate),
    ) {
        if real_target.starts_with(&real_base) && real_target.is_file() {
            if let Ok(data) = fs::read(&real_target).await {
                let ext = real_target
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("");
                let cache = if req_path.starts_with("/assets/") {
                    "public, max-age=31536000, immutable"
                } else {
                    "no-cache"
                };
                return Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, static_mime_type(ext))
                    .header(header::CACHE_CONTROL, cache)
                    .body(Body::from(data))
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
        }
    }

    let index_path = dist_dir.join("index.html");
    match fs::read(&index_path).await {
        Ok(html) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-cache")
            .body(Body::from(html))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Err(_) => (
            StatusCode::NOT_FOUND,
            "Frontend not built yet. Run `npm run build:web` or `npm run dev:web`.",
        )
            .into_response(),
    }
}

pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin, _req| {
            origin
                .to_str()
                .ok()
                .is_some_and(|o| is_allowed_origin_header(Some(o)))
        }))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([header::CONTENT_TYPE, header::RANGE, header::ACCEPT])
        .expose_headers([
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
            header::CONTENT_LENGTH,
            header::CONTENT_TYPE,
        ]);

    let asset_upload_route = Router::new()
        .route("/api/assets", post(upload_asset_handler))
        .layer(DefaultBodyLimit::max(MAX_ASSET_BYTES + 1024 * 1024));

    Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/canvas", get(get_canvas_handler).put(put_canvas_handler))
        .route("/api/folders/recent", get(recent_folders_handler))
        .route("/api/folders/open", post(open_folder_handler))
        .merge(asset_upload_route)
        .route(
            "/api/assets/{id}",
            get(get_asset_handler)
                .put(update_text_asset_handler)
                .delete(delete_asset_handler),
        )
        .route("/api/assets/{id}/thumb", get(get_thumb_handler))
        .route("/api/assets/{id}/cover", post(upload_cover_handler))
        .route("/api/links/preview", post(link_preview_handler))
        .route(
            "/api/quick-note",
            get(get_quick_note_handler).put(put_quick_note_handler),
        )
        .route("/api/quick-note/commit", post(commit_quick_note_handler))
        .fallback(fallback_handler)
        .layer(middleware::from_fn(security_middleware))
        .layer(cors)
        .with_state(state)
}

pub fn parse_cli_args(args: &[String]) -> (Option<String>, u16) {
    let mut dir: Option<String> = None;
    let mut port: u16 = DEFAULT_PORT;

    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if arg == "--dir" {
            if let Some(next) = args.get(i + 1) {
                dir = Some(next.clone());
                i += 1;
            }
        } else if let Some(val) = arg.strip_prefix("--dir=") {
            dir = Some(val.to_string());
        } else if arg == "--port" {
            if let Some(next) = args.get(i + 1) {
                if let Ok(p) = next.parse::<u16>() {
                    if p > 0 {
                        port = p;
                    }
                }
                i += 1;
            }
        } else if let Some(val) = arg.strip_prefix("--port=") {
            if let Ok(p) = val.parse::<u16>() {
                if p > 0 {
                    port = p;
                }
            }
        }
        i += 1;
    }

    (dir, port)
}

pub async fn bind_local_listener(preferred_port: u16, fallback_ephemeral: bool) -> std::io::Result<tokio::net::TcpListener> {
    let addr: SocketAddr = format!("{DEFAULT_HOST}:{preferred_port}")
        .parse()
        .expect("valid loopback addr");
    match tokio::net::TcpListener::bind(addr).await {
        Ok(listener) => Ok(listener),
        Err(err) if fallback_ephemeral => {
            let ephemeral: SocketAddr = format!("{DEFAULT_HOST}:0")
                .parse()
                .expect("valid loopback addr");
            tokio::net::TcpListener::bind(ephemeral)
                .await
                .map_err(|_| err)
        }
        Err(err) => Err(err),
    }
}
