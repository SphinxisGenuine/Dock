use std::{
    collections::HashMap,
    io::Cursor,
    path::{Component, Path, PathBuf},
    sync::{Arc, LazyLock},
};

use axum::{
    body::Body,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::Response,
};
use image::{
    imageops::FilterType, metadata::Orientation, DynamicImage, ImageDecoder, ImageFormat,
    ImageReader,
};
use regex::Regex;
use tokio::{
    fs::{self, File, OpenOptions},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom},
    sync::RwLock,
};
use tokio_util::io::ReaderStream;
use uuid::Uuid;

use crate::{
    error::WorkspaceError,
    models::{now_iso_string, AssetMeta},
    workspace::WorkspaceManager,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThumbnailSize {
    Sm,
    Md,
    Cover,
}

impl ThumbnailSize {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "sm" => Some(Self::Sm),
            "md" => Some(Self::Md),
            "cover" => Some(Self::Cover),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sm => "sm",
            Self::Md => "md",
            Self::Cover => "cover",
        }
    }
}

const MAX_INPUT_PIXELS: u64 = 40_000_000;
const COVER_MAX_WIDTH: u32 = 640;

static ASSET_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-zA-Z0-9_-]{8,64}$").expect("valid regex"));
static SAFE_EXT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\.[a-z0-9]{1,10}$").expect("valid regex"));

fn is_raster_ext(ext: &str) -> bool {
    matches!(
        ext,
        ".png" | ".jpg" | ".jpeg" | ".webp" | ".gif" | ".avif" | ".tif" | ".tiff"
    )
}

fn is_inline_safe_ext(ext: &str) -> bool {
    is_raster_ext(ext) || ext == ".pdf"
}

fn is_editable_text_ext(ext: &str) -> bool {
    matches!(ext, ".md" | ".markdown" | ".mdx" | ".txt" | ".readme")
}

fn mime_to_ext(mime: &str) -> &'static str {
    let clean = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    match clean.as_str() {
        "image/png" => ".png",
        "image/jpeg" => ".jpg",
        "image/webp" => ".webp",
        "image/gif" => ".gif",
        "image/svg+xml" => ".svg",
        "image/avif" => ".avif",
        "application/pdf" => ".pdf",
        "text/plain" => ".txt",
        "text/markdown" | "text/x-markdown" => ".md",
        "text/csv" => ".csv",
        "application/json" => ".json",
        "application/zip" => ".zip",
        _ => ".bin",
    }
}

pub fn infer_mime_type(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".webp" => "image/webp",
        ".gif" => "image/gif",
        ".svg" => "image/svg+xml",
        ".avif" => "image/avif",
        ".tif" | ".tiff" => "image/tiff",
        ".pdf" => "application/pdf",
        ".txt" => "text/plain; charset=utf-8",
        ".md" | ".markdown" | ".mdx" | ".readme" => "text/markdown; charset=utf-8",
        ".csv" => "text/csv; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

pub fn assert_valid_asset_id(id: &str) -> Result<&str, WorkspaceError> {
    if !ASSET_ID_RE.is_match(id) {
        return Err(WorkspaceError::bad_request("INVALID_ASSET_ID", "Invalid asset ID"));
    }
    Ok(id)
}

fn extract_ext(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()))
        .unwrap_or_default()
}

fn pick_extension(original_name: &str, mime_type: &str) -> String {
    let raw_ext = extract_ext(original_name);
    if !raw_ext.is_empty() && SAFE_EXT_RE.is_match(&raw_ext) {
        if raw_ext == ".jpeg" {
            ".jpg".to_string()
        } else {
            raw_ext
        }
    } else {
        mime_to_ext(mime_type).to_string()
    }
}

fn resolve_contained(base_dir: &Path, file_name: &str) -> Result<PathBuf, WorkspaceError> {
    let mut comps = Path::new(file_name).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(base_dir.join(file_name)),
        _ => Err(WorkspaceError::bad_request("PATH_TRAVERSAL", "Invalid asset path")),
    }
}

async fn verify_real_contained(base_dir: &Path, target_path: &Path) -> Result<PathBuf, WorkspaceError> {
    let base_dir = base_dir.to_path_buf();
    let target_path = target_path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let real_base = std::fs::canonicalize(&base_dir).map_err(|_| {
            WorkspaceError::not_found("ASSET_NOT_FOUND", "Asset directory not found")
        })?;
        let real_target = std::fs::canonicalize(&target_path).map_err(|_| {
            WorkspaceError::not_found("ASSET_NOT_FOUND", "Asset not found")
        })?;
        if real_target == real_base || !real_target.starts_with(&real_base) {
            return Err(WorkspaceError::bad_request("PATH_TRAVERSAL", "Invalid asset path"));
        }
        Ok(real_target)
    })
    .await
    .map_err(|e| WorkspaceError::internal("TASK_JOIN_ERROR", e.to_string()))?
}

async fn atomic_write_binary(target_path: &Path, data: &[u8]) -> Result<(), WorkspaceError> {
    let dir = target_path
        .parent()
        .ok_or_else(|| WorkspaceError::internal("IO_ERROR", "Target path has no parent directory"))?;
    fs::create_dir_all(dir).await?;

    let base_name = target_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("asset.bin");
    let suffix = Uuid::new_v4().simple().to_string();
    let tmp_path = dir.join(format!(".{base_name}.{}-{}.tmp", std::process::id(), &suffix[..8]));

    let write_res: Result<(), std::io::Error> = async {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .await?;
        file.write_all(data).await?;
        file.sync_all().await?;
        drop(file);
        crate::workspace::rename_with_retry(&tmp_path, target_path).await
    }
    .await;

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(err.into());
    }

    Ok(())
}

fn parse_range_header(range_header: &str, total_size: u64) -> Option<(u64, u64)> {
    let trimmed = range_header.trim();
    let rest = trimmed.strip_prefix("bytes=")?;
    let (start_str, end_str) = rest.split_once('-')?;
    if start_str.is_empty() && end_str.is_empty() {
        return None;
    }

    if start_str.is_empty() {
        let suffix: u64 = end_str.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_size.saturating_sub(suffix);
        return Some((start, total_size - 1));
    }

    let start: u64 = start_str.parse().ok()?;
    let end: u64 = if end_str.is_empty() {
        total_size - 1
    } else {
        end_str.parse().ok()?
    };

    if start >= total_size || end < start {
        return None;
    }
    Some((start, end.min(total_size - 1)))
}

fn decode_oriented_image(bytes: &[u8]) -> Result<DynamicImage, String> {
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let (w, h) = decoder.dimensions();
    if (w as u64).saturating_mul(h as u64) > MAX_INPUT_PIXELS {
        return Err("Image dimensions exceed maximum allowed pixel count".to_string());
    }
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    img.apply_orientation(orientation);
    Ok(img)
}

fn encode_resized_webp(img: &DynamicImage, max_width: u32) -> Result<Vec<u8>, String> {
    let resized = if img.width() > max_width {
        let new_h = ((img.height() as u64 * max_width as u64) / img.width().max(1) as u64).max(1) as u32;
        img.resize_exact(max_width, new_h, FilterType::Triangle)
    } else {
        img.clone()
    };

    let mut out = Cursor::new(Vec::new());
    resized
        .write_to(&mut out, ImageFormat::WebP)
        .map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

pub struct SaveAssetInput {
    pub data: Vec<u8>,
    pub original_name: String,
    pub mime_type: String,
}

#[derive(Default)]
struct AssetIndex {
    cached_assets_dir: Option<PathBuf>,
    files: HashMap<String, String>,
}

pub struct AssetStore {
    workspace: Arc<WorkspaceManager>,
    index: RwLock<AssetIndex>,
}

impl AssetStore {
    pub fn new(workspace: Arc<WorkspaceManager>) -> Self {
        Self {
            workspace,
            index: RwLock::new(AssetIndex::default()),
        }
    }

    async fn ensure_index_for(&self, assets_dir: &Path) {
        let mut idx = self.index.write().await;
        if idx.cached_assets_dir.as_deref() != Some(assets_dir) {
            idx.cached_assets_dir = Some(assets_dir.to_path_buf());
            idx.files.clear();
        }
    }

    async fn find_asset_file(&self, id: &str) -> Result<(String, PathBuf, String), WorkspaceError> {
        let safe_id = assert_valid_asset_id(id)?;
        let ws = self.workspace.get_active_workspace().await?;
        self.ensure_index_for(&ws.assets_dir).await;

        let cached_name = {
            let idx = self.index.read().await;
            idx.files.get(safe_id).cloned()
        };

        if let Some(name) = cached_name {
            let candidate = resolve_contained(&ws.assets_dir, &name)?;
            match verify_real_contained(&ws.assets_dir, &candidate).await {
                Ok(real_path) => {
                    let ext = extract_ext(&name);
                    return Ok((name, real_path, ext));
                }
                Err(err) if err.code == "PATH_TRAVERSAL" => return Err(err),
                Err(_) => {
                    let mut idx = self.index.write().await;
                    idx.files.remove(safe_id);
                }
            }
        }

        let mut dir = fs::read_dir(&ws.assets_dir).await?;
        let prefix = format!("{safe_id}.");
        let mut found: Option<String> = None;
        while let Some(entry) = dir.next_entry().await? {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(&prefix) && !name.ends_with(".tmp") {
                    found = Some(name.to_string());
                    break;
                }
            }
        }

        let file_name = found.ok_or_else(|| WorkspaceError::not_found("ASSET_NOT_FOUND", "Asset not found"))?;
        {
            let mut idx = self.index.write().await;
            idx.files.insert(safe_id.to_string(), file_name.clone());
        }
        let candidate = resolve_contained(&ws.assets_dir, &file_name)?;
        let real_path = verify_real_contained(&ws.assets_dir, &candidate).await?;
        let ext = extract_ext(&file_name);
        Ok((file_name, real_path, ext))
    }

    async fn generate_thumb_from_bytes(
        &self,
        cache_dir: &Path,
        id: &str,
        size: ThumbnailSize,
        bytes: Vec<u8>,
    ) -> Result<PathBuf, WorkspaceError> {
        let width = match size {
            ThumbnailSize::Sm => 320,
            ThumbnailSize::Md => 1024,
            ThumbnailSize::Cover => COVER_MAX_WIDTH,
        };
        let webp_bytes = tokio::task::spawn_blocking(move || {
            let img = decode_oriented_image(&bytes)?;
            encode_resized_webp(&img, width)
        })
        .await
        .map_err(|e| WorkspaceError::internal("TASK_JOIN_ERROR", e.to_string()))?
        .map_err(|e| WorkspaceError::bad_request("IMAGE_DECODE_ERROR", e))?;

        let target_name = format!("{id}-{}.webp", size.as_str());
        let target_path = resolve_contained(cache_dir, &target_name)?;
        atomic_write_binary(&target_path, &webp_bytes).await?;
        Ok(target_path)
    }

    pub async fn save_asset(&self, input: SaveAssetInput) -> Result<AssetMeta, WorkspaceError> {
        let ws = self.workspace.get_active_workspace().await?;
        fs::create_dir_all(&ws.assets_dir).await?;
        fs::create_dir_all(&ws.cache_dir).await?;
        self.ensure_index_for(&ws.assets_dir).await;

        let id = Uuid::new_v4().to_string();
        let ext = pick_extension(&input.original_name, &input.mime_type);
        let file_name = format!("{id}{ext}");
        let full_path = resolve_contained(&ws.assets_dir, &file_name)?;

        atomic_write_binary(&full_path, &input.data).await?;
        {
            let mut idx = self.index.write().await;
            idx.files.insert(id.clone(), file_name.clone());
        }

        let clean_mime = input
            .mime_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_string();
        let resolved_mime = if clean_mime.is_empty() {
            infer_mime_type(&ext).to_string()
        } else {
            clean_mime
        };

        let original_name = Path::new(&input.original_name)
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&file_name)
            .to_string();

        let mut meta = AssetMeta {
            id: id.clone(),
            file_name,
            original_name,
            mime_type: resolved_mime,
            size_bytes: input.data.len() as u64,
            width: None,
            height: None,
            page_count: None,
            created_at: now_iso_string(),
        };

        if is_raster_ext(&ext) {
            let raw_data = input.data;
            let decoded = tokio::task::spawn_blocking(move || {
                let img = decode_oriented_image(&raw_data)?;
                let w = img.width();
                let h = img.height();
                let sm = encode_resized_webp(&img, 320)?;
                let md = encode_resized_webp(&img, 1024)?;
                Ok::<_, String>((w, h, sm, md))
            })
            .await;

            if let Ok(Ok((w, h, sm, md))) = decoded {
                meta.width = Some(w);
                meta.height = Some(h);
                if let Ok(sm_path) = resolve_contained(&ws.cache_dir, &format!("{id}-sm.webp")) {
                    let _ = atomic_write_binary(&sm_path, &sm).await;
                }
                if let Ok(md_path) = resolve_contained(&ws.cache_dir, &format!("{id}-md.webp")) {
                    let _ = atomic_write_binary(&md_path, &md).await;
                }
            }
        }

        Ok(meta)
    }

    pub async fn get_asset(
        &self,
        id: &str,
        range_header: Option<&str>,
    ) -> Result<Response, WorkspaceError> {
        let (file_name, full_path, ext) = self.find_asset_file(id).await?;
        let meta = fs::metadata(&full_path).await?;
        let total_size = meta.len();
        let mime_type = infer_mime_type(&ext);
        let inline_safe = is_inline_safe_ext(&ext);
        let editable_text = is_editable_text_ext(&ext);

        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_str(mime_type)
                .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
        );
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(if editable_text {
                "no-cache"
            } else {
                "private, max-age=31536000, immutable"
            }),
        );
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        headers.insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox; default-src 'none'"),
        );
        if !inline_safe {
            let safe_name: String = file_name
                .chars()
                .map(|c| match c {
                    '"' | '\\' | '\r' | '\n' => '_',
                    _ => c,
                })
                .collect();
            if let Ok(val) = HeaderValue::from_str(&format!("attachment; filename=\"{safe_name}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, val);
            }
        }

        if let Some(range_raw) = range_header {
            if total_size > 0 {
                let Some((start, end)) = parse_range_header(range_raw, total_size) else {
                    return Err(WorkspaceError::range_not_satisfiable(
                        "RANGE_NOT_SATISFIABLE",
                        "Range Not Satisfiable",
                    ));
                };
                let chunk_len = end - start + 1;
                let mut file = File::open(&full_path).await?;
                file.seek(SeekFrom::Start(start)).await?;
                let stream = ReaderStream::new(file.take(chunk_len));

                headers.insert(
                    header::CONTENT_RANGE,
                    HeaderValue::from_str(&format!("bytes {start}-{end}/{total_size}"))
                        .map_err(|e| WorkspaceError::internal("HEADER_ERROR", e.to_string()))?,
                );
                headers.insert(
                    header::CONTENT_LENGTH,
                    HeaderValue::from_str(&chunk_len.to_string())
                        .map_err(|e| WorkspaceError::internal("HEADER_ERROR", e.to_string()))?,
                );

                let mut res = Response::new(Body::from_stream(stream));
                *res.status_mut() = StatusCode::PARTIAL_CONTENT;
                *res.headers_mut() = headers;
                return Ok(res);
            }
        }

        let file = File::open(&full_path).await?;
        let stream = ReaderStream::new(file);
        headers.insert(
            header::CONTENT_LENGTH,
            HeaderValue::from_str(&total_size.to_string())
                .map_err(|e| WorkspaceError::internal("HEADER_ERROR", e.to_string()))?,
        );
        let mut res = Response::new(Body::from_stream(stream));
        *res.status_mut() = StatusCode::OK;
        *res.headers_mut() = headers;
        Ok(res)
    }

    pub async fn get_thumbnail(&self, id: &str, size: ThumbnailSize) -> Result<Response, WorkspaceError> {
        let safe_id = assert_valid_asset_id(id)?;
        let ws = self.workspace.get_active_workspace().await?;
        let thumb_path = resolve_contained(&ws.cache_dir, &format!("{safe_id}-{}.webp", size.as_str()))?;

        let exists = fs::metadata(&thumb_path)
            .await
            .map(|m| m.is_file())
            .unwrap_or(false);

        if !exists {
            if size == ThumbnailSize::Cover {
                return Err(WorkspaceError::not_found(
                    "COVER_NOT_FOUND",
                    "Cover thumbnail not found",
                ));
            }
            let (_, original_path, ext) = self.find_asset_file(safe_id).await?;
            if !is_raster_ext(&ext) {
                return Err(WorkspaceError::not_found(
                    "NO_THUMBNAIL",
                    "Asset does not support thumbnails",
                ));
            }
            let bytes = fs::read(&original_path).await?;
            self.generate_thumb_from_bytes(&ws.cache_dir, safe_id, size, bytes)
                .await?;
        }

        let meta = fs::metadata(&thumb_path).await?;
        let file = File::open(&thumb_path).await?;
        let stream = ReaderStream::new(file);

        let mut res = Response::new(Body::from_stream(stream));
        *res.status_mut() = StatusCode::OK;
        let headers = res.headers_mut();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/webp"));
        headers.insert(
            header::CONTENT_LENGTH,
            HeaderValue::from_str(&meta.len().to_string())
                .map_err(|e| WorkspaceError::internal("HEADER_ERROR", e.to_string()))?,
        );
        headers.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(if size == ThumbnailSize::Cover {
                "private, max-age=3600"
            } else {
                "private, max-age=86400"
            }),
        );
        headers.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        Ok(res)
    }

    pub async fn save_cover(&self, id: &str, data: Vec<u8>) -> Result<(), WorkspaceError> {
        let safe_id = assert_valid_asset_id(id)?;
        let _ = self.find_asset_file(safe_id).await?;
        let ws = self.workspace.get_active_workspace().await?;
        fs::create_dir_all(&ws.cache_dir).await?;
        self.generate_thumb_from_bytes(&ws.cache_dir, safe_id, ThumbnailSize::Cover, data)
            .await?;
        Ok(())
    }

    pub async fn update_text_asset(&self, id: &str, text: &str) -> Result<AssetMeta, WorkspaceError> {
        let (file_name, full_path, ext) = self.find_asset_file(id).await?;
        if !is_editable_text_ext(&ext) {
            return Err(WorkspaceError::bad_request(
                "NOT_EDITABLE",
                "Only text/markdown assets can be edited in place",
            ));
        }
        let bytes = text.as_bytes();
        atomic_write_binary(&full_path, bytes).await?;
        Ok(AssetMeta {
            id: id.to_string(),
            file_name: file_name.clone(),
            original_name: file_name,
            mime_type: infer_mime_type(&ext).to_string(),
            size_bytes: bytes.len() as u64,
            width: None,
            height: None,
            page_count: None,
            created_at: now_iso_string(),
        })
    }

    pub async fn delete_asset(&self, id: &str) -> Result<(), WorkspaceError> {
        let (_, full_path, _) = self.find_asset_file(id).await?;
        let safe_id = assert_valid_asset_id(id)?;
        let ws = self.workspace.get_active_workspace().await?;

        fs::remove_file(&full_path).await?;
        {
            let mut idx = self.index.write().await;
            idx.files.remove(safe_id);
        }

        for size in ["sm", "md", "cover"] {
            if let Ok(thumb_path) = resolve_contained(&ws.cache_dir, &format!("{safe_id}-{size}.webp")) {
                let _ = fs::remove_file(thumb_path).await;
            }
        }
        Ok(())
    }
}
