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
        create_empty_canvas, now_iso_string, CanvasDocument, CanvasResponse,
        CommitQuickNoteResponse, QuickNoteDraft, RecentFolderEntry, RecentFoldersResponse,
        SaveCanvasResponse,
    },
};

const CONFIG_DIR_NAME: &str = ".parking";
const CONFIG_FILE_NAME: &str = "config.json";
const QUICK_NOTE_FILE_NAME: &str = "quick-note.json";
const CANVAS_FILE_NAME: &str = "canvas.json";
const ASSETS_DIR_NAME: &str = "assets";
const CACHE_DIR_NAME: &str = ".cache";
const MAX_RECENT_FOLDERS: usize = 15;
const QUICK_NOTE_WIDTH: f64 = 280.0;
const QUICK_NOTE_MIN_HEIGHT: f64 = 160.0;
const QUICK_NOTE_MAX_HEIGHT: f64 = 380.0;
const PLACEMENT_STEP: f64 = 32.0;
const PLACEMENT_PADDING: f64 = 24.0;
const PLACEMENT_MAX_RINGS: i32 = 200;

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
        rename_with_retry(&tmp_path, target_path).await

    }
    .await;

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(err.into());
    }

    Ok(())
}

/// On Windows a rename onto a file that an indexer or antivirus has open briefly fails with
/// "access denied"; retry a few times before giving up.
pub(crate) async fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut attempt = 0u64;
    loop {
        match fs::rename(from, to).await {
            Ok(()) => return Ok(()),
            Err(err) if attempt < 6 && err.kind() == std::io::ErrorKind::PermissionDenied => {
                attempt += 1;
                tokio::time::sleep(std::time::Duration::from_millis(40 * attempt)).await;
            }
            Err(err) => return Err(err),
        }
    }
}

fn backup_path(canvas_path: &Path) -> PathBuf {
    let mut name = canvas_path.file_name().map(|s| s.to_os_string()).unwrap_or_default();
    name.push(".bak");
    canvas_path.with_file_name(name)
}

/// Read and validate a canvas file.
async fn read_canvas_file(path: &Path) -> Result<Value, WorkspaceError> {
    let raw = fs::read_to_string(path).await?;
    let parsed: Value = serde_json::from_str(&raw).map_err(|_| {
        WorkspaceError::bad_request("INVALID_CANVAS_FILE", "canvas.json contains invalid JSON")
    })?;
    if !is_valid_canvas_document(&parsed) {
        return Err(WorkspaceError::bad_request(
            "INVALID_CANVAS_FILE",
            "canvas.json does not match schemaVersion 1",
        ));
    }
    Ok(parsed)
}

/// Read canvas.json; if it is damaged, set it aside and restore the last good copy
/// (canvas.json.bak, written before every save) so a bad write never costs the board.
async fn read_canvas_with_recovery(canvas_path: &Path) -> Result<Value, WorkspaceError> {
    match read_canvas_file(canvas_path).await {
        Ok(v) => Ok(v),
        Err(err) if err.code == "INVALID_CANVAS_FILE" => {
            let bak = backup_path(canvas_path);
            let Ok(good) = read_canvas_file(&bak).await else {
                return Err(err);
            };
            let stamp = now_iso_string().replace([':', '.'], "-");
            let mut corrupt_name = canvas_path.file_name().map(|s| s.to_os_string()).unwrap_or_default();
            corrupt_name.push(format!(".corrupt-{stamp}"));
            let _ = fs::copy(canvas_path, canvas_path.with_file_name(corrupt_name)).await;
            atomic_write_json(canvas_path, &good).await?;
            eprintln!("Recovered {} from its backup", canvas_path.display());
            Ok(good)
        }
        Err(err) => Err(err),
    }
}

/// Keep the current canvas.json as canvas.json.bak before it is replaced.
async fn backup_canvas(canvas_path: &Path) {
    let bak = backup_path(canvas_path);
    let mut tmp_name = bak.file_name().map(|s| s.to_os_string()).unwrap_or_default();
    tmp_name.push(".tmp");
    let tmp = bak.with_file_name(tmp_name);
    if fs::copy(canvas_path, &tmp).await.is_ok() && rename_with_retry(&tmp, &bak).await.is_err() {
        let _ = fs::remove_file(&tmp).await;
    }
}

#[derive(Debug, Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Rect {
    fn overlaps_padded(self, other: Rect, padding: f64) -> bool {
        self.x < other.x + other.w + padding
            && self.x + self.w + padding > other.x
            && self.y < other.y + other.h + padding
            && self.y + self.h + padding > other.y
    }
}

fn estimate_note_dimensions(markdown: &str) -> (f64, f64) {
    let mut visual_lines = 0.0_f64;
    for line in markdown.lines() {
        let char_count = line.chars().count();
        if char_count == 0 {
            visual_lines += 0.75;
        } else {
            let chars_per_line = if line.starts_with('#') { 22.0 } else { 30.0 };
            visual_lines += ((char_count as f64) / chars_per_line).ceil().max(1.0);
        }
    }
    let estimated_height = (36.0 + visual_lines * 22.0)
        .round()
        .clamp(QUICK_NOTE_MIN_HEIGHT, QUICK_NOTE_MAX_HEIGHT);
    (QUICK_NOTE_WIDTH, estimated_height)
}

fn find_non_overlapping_position(
    doc: &CanvasDocument,
    width: f64,
    height: f64,
) -> (f64, f64) {
    let boxes: Vec<Rect> = doc
        .elements
        .values()
        .filter_map(|val| {
            let x = val.get("x").and_then(Value::as_f64)?;
            let y = val.get("y").and_then(Value::as_f64)?;
            let w = val.get("width").and_then(Value::as_f64)?;
            let h = val.get("height").and_then(Value::as_f64)?;
            if !x.is_finite() || !y.is_finite() || !w.is_finite() || !h.is_finite() {
                return None;
            }
            Some(Rect {
                x: if w < 0.0 { x + w } else { x },
                y: if h < 0.0 { y + h } else { y },
                w: w.abs(),
                h: h.abs(),
            })
        })
        .collect();

    let (anchor_cx, anchor_cy) = if boxes.is_empty() {
        (doc.camera.x, doc.camera.y)
    } else {
        let count = boxes.len() as f64;
        let sum_cx: f64 = boxes.iter().map(|b| b.x + b.w / 2.0).sum();
        let sum_cy: f64 = boxes.iter().map(|b| b.y + b.h / 2.0).sum();
        (sum_cx / count, sum_cy / count)
    };

    let base_x = (anchor_cx - width / 2.0).round();
    let base_y = (anchor_cy - height / 2.0).round();

    let fits = |cand_x: f64, cand_y: f64| -> bool {
        let cand = Rect {
            x: cand_x,
            y: cand_y,
            w: width,
            h: height,
        };
        !boxes
            .iter()
            .any(|existing| cand.overlaps_padded(*existing, PLACEMENT_PADDING))
    };

    if fits(base_x, base_y) {
        return (base_x, base_y);
    }

    for ring in 1..=PLACEMENT_MAX_RINGS {
        let mut offsets: Vec<(i32, i32)> = Vec::with_capacity((ring as usize) * 8);
        for gx in -ring..=ring {
            for gy in -ring..=ring {
                if gx.abs() == ring || gy.abs() == ring {
                    offsets.push((gx, gy));
                }
            }
        }
        offsets.sort_by_key(|&(gx, gy)| (gx * gx + gy * gy, gy.abs(), gx.abs(), gy, gx));

        for (gx, gy) in offsets {
            let cand_x = base_x + (gx as f64) * PLACEMENT_STEP;
            let cand_y = base_y + (gy as f64) * PLACEMENT_STEP;
            if fits(cand_x, cand_y) {
                return (cand_x, cand_y);
            }
        }
    }

    let max_right = boxes
        .iter()
        .map(|b| b.x + b.w)
        .fold(base_x, f64::max);
    (max_right + PLACEMENT_PADDING, base_y)
}

pub struct WorkspaceManager {
    config_path: PathBuf,
    quick_note_path: PathBuf,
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
        let quick_note_path = config_path
            .parent()
            .map(|dir| dir.join(QUICK_NOTE_FILE_NAME))
            .unwrap_or_else(|| PathBuf::from(QUICK_NOTE_FILE_NAME));
        let fallback_dir = options
            .default_dir
            .map(|p| resolve_lexical(&p))
            .unwrap_or_else(default_canvas_dir);

        Self {
            config_path,
            quick_note_path,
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

        match fs::metadata(&ws.canvas_path).await {
            Ok(_) => {
                let lock = self.lock_for(&ws.canvas_path).await;
                let _guard = lock.lock().await;
                read_canvas_with_recovery(&ws.canvas_path).await?;
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                // A lost canvas.json with a surviving backup is restored, not replaced by an empty board
                let bak = backup_path(&ws.canvas_path);
                match read_canvas_file(&bak).await {
                    Ok(good) => atomic_write_json(&ws.canvas_path, &good).await?,
                    Err(_) => {
                        let empty = create_empty_canvas(&ws.label);
                        atomic_write_json(&ws.canvas_path, &empty).await?;
                    }
                }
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
        let parsed = {
            let lock = self.lock_for(&ws.canvas_path).await;
            let _guard = lock.lock().await;
            read_canvas_with_recovery(&ws.canvas_path).await?
        };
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
        self.save_canvas_for(payload, None).await
    }

    /// Save the board. `expected_folder` is the folder the client loaded the board from: if the
    /// active folder changed since, the save is refused so one board never overwrites another.
    pub async fn save_canvas_for(
        &self,
        payload: Value,
        expected_folder: Option<&str>,
    ) -> Result<SaveCanvasResponse, WorkspaceError> {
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
        if let Some(expected) = expected_folder {
            let expected_norm = normalize_folder_path(expected)?.to_string_lossy().to_lowercase();
            if expected_norm != ws.folder_path.to_lowercase() {
                return Err(WorkspaceError::new(
                    axum::http::StatusCode::CONFLICT,
                    "FOLDER_MISMATCH",
                    "This board belongs to a folder that is no longer open",
                ));
            }
        }
        let updated_at = now_iso_string();
        doc.updated_at = updated_at.clone();
        let stamped = dedupe_z_order(doc);

        let lock = self.lock_for(&ws.canvas_path).await;
        let _guard = lock.lock().await;
        backup_canvas(&ws.canvas_path).await;
        atomic_write_json(&ws.canvas_path, &stamped).await?;

        Ok(SaveCanvasResponse {
            ok: true,
            label: ws.label,
            updated_at,
        })
    }

    pub async fn load_quick_note(&self) -> Result<QuickNoteDraft, WorkspaceError> {
        let empty = || QuickNoteDraft {
            title: String::new(),
            content: String::new(),
            updated_at: now_iso_string(),
        };

        let lock = self.lock_for(&self.quick_note_path).await;
        let _guard = lock.lock().await;

        let Ok(raw) = fs::read_to_string(&self.quick_note_path).await else {
            return Ok(empty());
        };
        match serde_json::from_str::<QuickNoteDraft>(&raw) {
            Ok(draft) => Ok(draft),
            Err(_) => Ok(empty()),
        }
    }

    pub async fn save_quick_note(
        &self,
        title: &str,
        content: &str,
    ) -> Result<QuickNoteDraft, WorkspaceError> {
        let draft = QuickNoteDraft {
            title: title.to_string(),
            content: content.to_string(),
            updated_at: now_iso_string(),
        };

        let lock = self.lock_for(&self.quick_note_path).await;
        let _guard = lock.lock().await;
        atomic_write_json(&self.quick_note_path, &draft).await?;

        Ok(draft)
    }

    pub async fn commit_quick_note(
        &self,
        title: &str,
        content: &str,
    ) -> Result<CommitQuickNoteResponse, WorkspaceError> {
        let trimmed_title = title.trim();
        let trimmed_content = content.trim();
        let has_title =
            !trimmed_title.is_empty() && !trimmed_title.eq_ignore_ascii_case("untitled");
        let has_content = !trimmed_content.is_empty();

        if !has_title && !has_content {
            return Err(WorkspaceError::bad_request(
                "EMPTY_QUICK_NOTE",
                "Quick note is empty",
            ));
        }

        let markdown = if has_title {
            if has_content {
                format!("# {trimmed_title}\n\n{trimmed_content}")
            } else {
                format!("# {trimmed_title}")
            }
        } else {
            trimmed_content.to_string()
        };

        let (width, height) = estimate_note_dimensions(&markdown);
        let ws = self.get_active_workspace().await?;
        let element_id = format!("note-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let now = now_iso_string();

        {
            let lock = self.lock_for(&ws.canvas_path).await;
            let _guard = lock.lock().await;

            let parsed = read_canvas_with_recovery(&ws.canvas_path).await?;
            let mut doc: CanvasDocument = serde_json::from_value(parsed).map_err(|_| {
                WorkspaceError::bad_request("INVALID_CANVAS_FILE", "canvas.json schema error")
            })?;

            let (x, y) = find_non_overlapping_position(&doc, width, height);
            let note_element = serde_json::json!({
                "id": element_id,
                "type": "note",
                "x": x,
                "y": y,
                "width": width,
                "height": height,
                "opacity": 1.0,
                "content": markdown,
                "backgroundColor": "#1f2433",
                "textColor": "#eef2ff",
                "createdAt": now,
                "updatedAt": now,
            });

            doc.elements.insert(element_id.clone(), note_element);
            doc.z_order.push(element_id.clone());
            doc.updated_at = now.clone();

            let stamped = dedupe_z_order(doc);
            backup_canvas(&ws.canvas_path).await;
            atomic_write_json(&ws.canvas_path, &stamped).await?;
        }

        self.save_quick_note("", "").await?;

        Ok(CommitQuickNoteResponse {
            ok: true,
            element_id,
            updated_at: now,
        })
    }
}

#[cfg(test)]
mod durability_tests {
    use super::*;
    use tempfile::TempDir;

    async fn setup() -> (TempDir, WorkspaceManager, PathBuf) {
        let tmp = TempDir::new().expect("tempdir");
        let board = tmp.path().join("Board");
        let manager = WorkspaceManager::new(WorkspaceOptions {
            config_path: Some(tmp.path().join("config.json")),
            default_dir: Some(board.clone()),
        });
        manager.init_workspace(None).await.expect("init");
        (tmp, manager, board.join(CANVAS_FILE_NAME))
    }

    fn doc(title: &str) -> Value {
        serde_json::to_value(create_empty_canvas(title)).unwrap()
    }

    #[tokio::test]
    async fn keeps_previous_version_as_backup_and_recovers_from_corruption() {
        let (_tmp, manager, canvas_path) = setup().await;
        manager.save_canvas(doc("first")).await.unwrap();
        manager.save_canvas(doc("second")).await.unwrap();
        let bak: Value = serde_json::from_str(&fs::read_to_string(backup_path(&canvas_path)).await.unwrap()).unwrap();
        assert_eq!(bak["title"], "first");

        fs::write(&canvas_path, "{\"schemaVersion\": 1, \"tit").await.unwrap();
        let loaded = manager.load_canvas().await.expect("recovered");
        assert_eq!(loaded.document.title, "first");
        let mut entries = fs::read_dir(canvas_path.parent().unwrap()).await.unwrap();
        let mut saw_corrupt_copy = false;
        while let Some(e) = entries.next_entry().await.unwrap() {
            saw_corrupt_copy |= e.file_name().to_string_lossy().starts_with("canvas.json.corrupt-");
        }
        assert!(saw_corrupt_copy);
    }

    #[tokio::test]
    async fn refuses_save_for_a_folder_that_is_no_longer_open() {
        let (tmp, manager, _) = setup().await;
        let other = tmp.path().join("Other").to_string_lossy().to_string();
        let err = manager.save_canvas_for(doc("x"), Some(&other)).await.unwrap_err();
        assert_eq!(err.code, "FOLDER_MISMATCH");
        let active = manager.get_active_workspace().await.unwrap().folder_path;
        manager.save_canvas_for(doc("y"), Some(&active)).await.expect("same folder saves");
    }
}
