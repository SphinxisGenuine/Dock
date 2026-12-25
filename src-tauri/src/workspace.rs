use std::{
    collections::{HashMap, HashSet},
    path::{Component, Path, PathBuf},
    sync::Arc,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{
    fs::{self, OpenOptions},
    io::AsyncWriteExt,
    sync::{Mutex, RwLock},
};
use url::Url;
use uuid::Uuid;

use crate::{
    error::WorkspaceError,
    models::{
        create_empty_canvas, now_iso_string, CanvasDocument, CanvasResponse, RecentFolderEntry,
        RecentFoldersResponse, SaveCanvasResponse,
    },
};

const CONFIG_DIR_NAME: &str = ".parking";
const CONFIG_FILE_NAME: &str = "config.json";
const CANVAS_FILE_NAME: &str = "canvas.json";
const ASSETS_DIR_NAME: &str = "assets";
const CACHE_DIR_NAME: &str = ".cache";
const MAX_RECENT_FOLDERS: usize = 15;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParkingConfig {
    #[serde(skip_serializing_if = "Option::is_none")]
    last_folder_path: Option<String>,
    #[serde(default)]
    recent_folders: Vec<RecentFolderEntry>,
}

#[derive(Debug, Clone)]
pub struct ActiveWorkspace {
    pub folder_path: String,
    pub label: String,
    pub canvas_path: PathBuf,
    pub assets_dir: PathBuf,
    pub cache_dir: PathBuf,
}

#[derive(Debug, Clone, Default)]
pub struct WorkspaceOptions {
    pub config_path: Option<PathBuf>,
    pub default_dir: Option<PathBuf>,
}

fn home_dir_fallback() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

fn default_config_path() -> PathBuf {
    if let Ok(env_path) = std::env::var("PARKING_CONFIG") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            return resolve_lexical(Path::new(trimmed));
        }
    }
    home_dir_fallback().join(CONFIG_DIR_NAME).join(CONFIG_FILE_NAME)
}

fn default_canvas_dir() -> PathBuf {
    home_dir_fallback().join("Parking")
}

fn folder_label(folder_path: &Path) -> String {
    folder_path
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| folder_path.to_string_lossy().to_string())
}

/// Resolve a path against current working directory and clean `.` / `..` segments
/// without requiring the target directory to already exist on disk.
fn resolve_lexical(path: &Path) -> PathBuf {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    };

    let mut out = PathBuf::new();
    for comp in abs.components() {
        match comp {
            Component::Prefix(p) => out.push(p.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(out.components().next_back(), Some(Component::Normal(_))) {
                    out.pop();
                }
            }
            Component::Normal(seg) => out.push(seg),
        }
    }
    out
}

fn normalize_folder_path(raw_path: &str) -> Result<PathBuf, WorkspaceError> {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(WorkspaceError::bad_request("INVALID_PATH", "Invalid folder path"));
    }

    let expanded = if trimmed == "~" {
        home_dir_fallback()
    } else if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        home_dir_fallback().join(rest)
    } else {
        PathBuf::from(trimmed)
    };

    Ok(resolve_lexical(&expanded))
}

fn is_safe_http_url(raw: &str) -> bool {
    match Url::parse(raw) {
        Ok(parsed) => parsed.scheme() == "http" || parsed.scheme() == "https",
        Err(_) => false,
    }
}

pub fn is_valid_canvas_document(value: &Value) -> bool {
    let Some(doc) = value.as_object() else {
        return false;
    };
    if doc.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return false;
    }
    if !doc.get("title").map_or(false, Value::is_string) {
        return false;
    }
    if !doc.get("updatedAt").map_or(false, Value::is_string) {
        return false;
    }

    let Some(cam) = doc.get("camera").and_then(Value::as_object) else {
        return false;
    };
    let (Some(x), Some(y), Some(zoom)) = (
        cam.get("x").and_then(Value::as_f64),
        cam.get("y").and_then(Value::as_f64),
        cam.get("zoom").and_then(Value::as_f64),
    ) else {
        return false;
    };
    if !x.is_finite() || !y.is_finite() || !zoom.is_finite() || zoom <= 0.0 {
        return false;
    }

    if !doc.get("preferences").map_or(false, Value::is_object) {
        return false;
    }

    let Some(elements) = doc.get("elements").and_then(Value::as_object) else {
        return false;
    };
    for raw_el in elements.values() {
        let Some(el) = raw_el.as_object() else {
            return false;
        };
        if !el.get("id").map_or(false, Value::is_string) {
            return false;
        }
        let Some(el_type) = el.get("type").and_then(Value::as_str) else {
            return false;
        };
        if el_type == "link" {
            let Some(url_str) = el.get("url").and_then(Value::as_str) else {
                return false;
            };
            if !is_safe_http_url(url_str) {
                return false;
            }
        }
    }

    let Some(z_order) = doc.get("zOrder").and_then(Value::as_array) else {
        return false;
    };
    if !z_order.iter().all(Value::is_string) {
        return false;
    }

    if !doc.get("assets").map_or(false, Value::is_object) {
        return false;
    }
    if !doc.get("pdfReadingState").map_or(false, Value::is_object) {
        return false;
    }

    true
}

fn dedupe_z_order(mut doc: CanvasDocument) -> CanvasDocument {
    let mut seen = HashSet::with_capacity(doc.z_order.len());
    let mut clean = Vec::with_capacity(doc.z_order.len());
    for id in &doc.z_order {
        if doc.elements.contains_key(id) && seen.insert(id.clone()) {
            clean.push(id.clone());
        }
    }
    if clean.len() != doc.z_order.len() {
        doc.z_order = clean;
    }
    doc
}

/// Atomic file write: write to temp file in same directory -> sync_all -> rename.
async fn atomic_write_json<T: Serialize>(target_path: &Path, data: &T) -> Result<(), WorkspaceError> {
    let dir = target_path
        .parent()
        .ok_or_else(|| WorkspaceError::internal("IO_ERROR", "Target path has no parent directory"))?;
    fs::create_dir_all(dir).await?;

    let base_name = target_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file.json");
    let suffix = Uuid::new_v4().simple().to_string();
    let tmp_path = dir.join(format!(".{base_name}.{}-{}.tmp", std::process::id(), &suffix[..8]));

    let mut content = serde_json::to_string_pretty(data)
        .map_err(|e| WorkspaceError::internal("SERIALIZE_ERROR", e.to_string()))?;
    content.push('\n');

    let write_res: Result<(), std::io::Error> = async {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .await?;
        file.write_all(content.as_bytes()).await?;
        file.sync_all().await?;
        drop(file);
        fs::rename(&tmp_path, target_path).await?;
        Ok(())
    }
    .await;

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(err.into());
    }

    Ok(())
}

pub struct WorkspaceManager {
    config_path: PathBuf,
    fallback_dir: PathBuf,
    active: RwLock<Option<ActiveWorkspace>>,
    write_locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

impl WorkspaceManager {
    pub fn new(options: WorkspaceOptions) -> Self {
        let config_path = options
            .config_path
            .map(|p| resolve_lexical(&p))
            .unwrap_or_else(default_config_path);
        let fallback_dir = options
            .default_dir
            .map(|p| resolve_lexical(&p))
            .unwrap_or_else(default_canvas_dir);

        Self {
            config_path,
            fallback_dir,
            active: RwLock::new(None),
            write_locks: Mutex::new(HashMap::new()),
        }
    }

    async fn lock_for(&self, key: &Path) -> Arc<Mutex<()>> {
        let mut map = self.write_locks.lock().await;
        map.entry(key.to_path_buf())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    async fn read_config(&self) -> ParkingConfig {
        let Ok(raw) = fs::read_to_string(&self.config_path).await else {
            return ParkingConfig::default();
        };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else {
            return ParkingConfig::default();
        };
        let last_folder_path = val
            .get("lastFolderPath")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let recent_folders = val
            .get("recentFolders")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| serde_json::from_value::<RecentFolderEntry>(item.clone()).ok())
                    .collect()
            })
            .unwrap_or_default();

        ParkingConfig {
            last_folder_path,
            recent_folders,
        }
    }

    async fn write_config(&self, config: &ParkingConfig) -> Result<(), WorkspaceError> {
        let lock = self.lock_for(&self.config_path).await;
        let _guard = lock.lock().await;
        atomic_write_json(&self.config_path, config).await
    }

    fn build_workspace(folder_path: &Path) -> ActiveWorkspace {
        let assets_dir = folder_path.join(ASSETS_DIR_NAME);
        let cache_dir = assets_dir.join(CACHE_DIR_NAME);
        ActiveWorkspace {
            folder_path: folder_path.to_string_lossy().to_string(),
            label: folder_label(folder_path),
            canvas_path: folder_path.join(CANVAS_FILE_NAME),
            assets_dir,
            cache_dir,
        }
    }

    async fn ensure_folder_initialized(&self, folder_path: &str) -> Result<ActiveWorkspace, WorkspaceError> {
        let normalized = normalize_folder_path(folder_path)?;

        match fs::metadata(&normalized).await {
            Ok(meta) => {
                if !meta.is_dir() {
                    return Err(WorkspaceError::bad_request(
                        "NOT_A_DIRECTORY",
                        "Target path exists and is not a folder",
                    ));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir_all(&normalized).await?;
            }
            Err(err) => {
                return Err(WorkspaceError::bad_request(
                    "FOLDER_ACCESS_ERROR",
                    format!("Cannot access folder: {err}"),
                ));
            }
        }

        let ws = Self::build_workspace(&normalized);
        fs::create_dir_all(&ws.assets_dir).await?;
        fs::create_dir_all(&ws.cache_dir).await?;

        match fs::read_to_string(&ws.canvas_path).await {
            Ok(existing) => {
                let parsed: Value = serde_json::from_str(&existing).map_err(|_| {
                    WorkspaceError::bad_request(
                        "INVALID_CANVAS_FILE",
                        "Existing canvas.json contains invalid JSON",
                    )
                })?;
                if !is_valid_canvas_document(&parsed) {
                    return Err(WorkspaceError::bad_request(
                        "INVALID_CANVAS_FILE",
                        "Existing canvas.json is invalid or unsupported schema version",
                    ));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                let empty = create_empty_canvas(&ws.label);
                atomic_write_json(&ws.canvas_path, &empty).await?;
            }
            Err(err) => return Err(err.into()),
        }

        Ok(ws)
    }

    async fn record_recent(&self, folder_path: &str) -> Result<(), WorkspaceError> {
        let config = self.read_config().await;
        let now = now_iso_string();
        let normalized = resolve_lexical(Path::new(folder_path));
        let normalized_str = normalized.to_string_lossy().to_string();
        let normalized_lower = normalized_str.to_lowercase();

        let mut updated = Vec::with_capacity(MAX_RECENT_FOLDERS);
        updated.push(RecentFolderEntry {
            path: normalized_str.clone(),
            label: folder_label(&normalized),
            last_opened_at: now,
        });

        for entry in config.recent_folders {
            let entry_norm = resolve_lexical(Path::new(&entry.path))
                .to_string_lossy()
                .to_lowercase();
            if entry_norm != normalized_lower {
                updated.push(entry);
                if updated.len() >= MAX_RECENT_FOLDERS {
                    break;
                }
            }
        }

        self.write_config(&ParkingConfig {
            last_folder_path: Some(normalized_str),
            recent_folders: updated,
        })
        .await
    }

    pub async fn init_workspace(&self, override_dir: Option<&str>) -> Result<ActiveWorkspace, WorkspaceError> {
        if let Some(dir) = override_dir {
            return self.open_folder(dir).await;
        }
        let config = self.read_config().await;
        let target = config
            .last_folder_path
            .unwrap_or_else(|| self.fallback_dir.to_string_lossy().to_string());

        match self.open_folder(&target).await {
            Ok(ws) => Ok(ws),
            Err(_) => {
                let fallback = self.fallback_dir.to_string_lossy().to_string();
                self.open_folder(&fallback).await
            }
        }
    }

    pub async fn get_active_workspace(&self) -> Result<ActiveWorkspace, WorkspaceError> {
        self.active.read().await.clone().ok_or_else(|| {
            WorkspaceError::internal("NOT_INITIALIZED", "Workspace has not been initialized")
        })
    }

    pub async fn open_folder(&self, folder_path: &str) -> Result<ActiveWorkspace, WorkspaceError> {
        let ws = self.ensure_folder_initialized(folder_path).await?;
        {
            let mut active = self.active.write().await;
            *active = Some(ws.clone());
        }
        self.record_recent(&ws.folder_path).await?;
        Ok(ws)
    }

    pub async fn list_recent_folders(&self) -> Result<RecentFoldersResponse, WorkspaceError> {
        let active = self.get_active_workspace().await?;
        let config = self.read_config().await;
        Ok(RecentFoldersResponse {
            active_folder_path: active.folder_path,
            recent_folders: config.recent_folders,
        })
    }

    pub async fn load_canvas(&self) -> Result<CanvasResponse, WorkspaceError> {
        let ws = self.get_active_workspace().await?;
        let raw = fs::read_to_string(&ws.canvas_path).await?;
        let parsed: Value = serde_json::from_str(&raw).map_err(|_| {
            WorkspaceError::bad_request("INVALID_CANVAS_FILE", "canvas.json contains invalid JSON")
        })?;
        if !is_valid_canvas_document(&parsed) {
            return Err(WorkspaceError::bad_request(
                "INVALID_CANVAS_FILE",
                "canvas.json does not match schemaVersion 1",
            ));
        }
        let doc: CanvasDocument = serde_json::from_value(parsed).map_err(|_| {
            WorkspaceError::bad_request("INVALID_CANVAS_FILE", "canvas.json schema error")
        })?;

        Ok(CanvasResponse {
            folder_path: ws.folder_path,
            label: ws.label,
            document: dedupe_z_order(doc),
        })
    }

    pub async fn save_canvas(&self, payload: Value) -> Result<SaveCanvasResponse, WorkspaceError> {
        if !is_valid_canvas_document(&payload) {
            return Err(WorkspaceError::bad_request(
                "INVALID_CANVAS_PAYLOAD",
                "Invalid canvas document payload",
            ));
        }
        let mut doc: CanvasDocument = serde_json::from_value(payload).map_err(|_| {
            WorkspaceError::bad_request("INVALID_CANVAS_PAYLOAD", "Invalid canvas document payload")
        })?;

        let ws = self.get_active_workspace().await?;
        let updated_at = now_iso_string();
        doc.updated_at = updated_at.clone();
        let stamped = dedupe_z_order(doc);

        let lock = self.lock_for(&ws.canvas_path).await;
        let _guard = lock.lock().await;
        atomic_write_json(&ws.canvas_path, &stamped).await?;

        Ok(SaveCanvasResponse {
            ok: true,
            label: ws.label,
            updated_at,
        })
    }
}
