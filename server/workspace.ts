import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createEmptyCanvas,
  type CanvasDocument,
  type CanvasResponse,
  type RecentFolderEntry,
  type RecentFoldersResponse,
  type SaveCanvasResponse,
} from "../shared/canvas";

const CONFIG_DIR_NAME = ".parking";
const CONFIG_FILE_NAME = "config.json";
const CANVAS_FILE_NAME = "canvas.json";
const ASSETS_DIR_NAME = "assets";
const CACHE_DIR_NAME = ".cache";
const MAX_RECENT_FOLDERS = 15;

export class WorkspaceError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status = 400, code = "WORKSPACE_ERROR") {
    super(message);
    this.name = "WorkspaceError";
    this.status = status;
    this.code = code;
  }
}

interface ParkingConfig {
  lastFolderPath?: string;
  recentFolders: RecentFolderEntry[];
}

export interface ActiveWorkspace {
  folderPath: string;
  label: string;
  canvasPath: string;
  assetsDir: string;
  cacheDir: string;
}

export interface WorkspaceOptions {
  configPath?: string;
  defaultDir?: string;
}

function defaultConfigPath(): string {
  if (process.env.PARKING_CONFIG) {
    return path.resolve(process.env.PARKING_CONFIG);
  }
  return path.join(os.homedir(), CONFIG_DIR_NAME, CONFIG_FILE_NAME);
}

function defaultCanvasDir(): string {
  return path.join(os.homedir(), "Parking");
}

function folderLabel(folderPath: string): string {
  const base = path.basename(folderPath);
  return base.length > 0 ? base : folderPath;
}

function normalizeFolderPath(rawPath: string): string {
  if (typeof rawPath !== "string") {
    throw new WorkspaceError("Folder path must be a string", 400, "INVALID_PATH");
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new WorkspaceError("Invalid folder path", 400, "INVALID_PATH");
  }
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
  return path.resolve(expanded);
}

function isSafeHttpUrl(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidCanvasDocument(value: unknown): value is CanvasDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const doc = value as Record<string, unknown>;
  if (doc.schemaVersion !== 1) return false;
  if (typeof doc.title !== "string") return false;
  if (typeof doc.updatedAt !== "string") return false;
  if (!doc.camera || typeof doc.camera !== "object") return false;
  const cam = doc.camera as Record<string, unknown>;
  if (
    typeof cam.x !== "number" ||
    !Number.isFinite(cam.x) ||
    typeof cam.y !== "number" ||
    !Number.isFinite(cam.y) ||
    typeof cam.zoom !== "number" ||
    !Number.isFinite(cam.zoom) ||
    cam.zoom <= 0
  ) {
    return false;
  }
  if (!doc.preferences || typeof doc.preferences !== "object") return false;
  if (!doc.elements || typeof doc.elements !== "object" || Array.isArray(doc.elements)) return false;
  if (!Array.isArray(doc.zOrder) || !doc.zOrder.every((id) => typeof id === "string")) return false;
  // Validate individual element shapes & reject dangerous link URL schemes
  const elements = doc.elements as Record<string, unknown>;
  for (const rawEl of Object.values(elements)) {
    if (!rawEl || typeof rawEl !== "object" || Array.isArray(rawEl)) return false;
    const el = rawEl as Record<string, unknown>;
    if (typeof el.id !== "string" || typeof el.type !== "string") return false;
    if (el.type === "link" && !isSafeHttpUrl(el.url)) return false;
  }
  if (!doc.assets || typeof doc.assets !== "object" || Array.isArray(doc.assets)) return false;
  if (
    !doc.pdfReadingState ||
    typeof doc.pdfReadingState !== "object" ||
    Array.isArray(doc.pdfReadingState)
  ) {
    return false;
  }
  return true;
}

function dedupeZOrder(doc: CanvasDocument): CanvasDocument {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of doc.zOrder) {
    if (!seen.has(id) && doc.elements[id] !== undefined) {
      seen.add(id);
      clean.push(id);
    }
  }
  return clean.length === doc.zOrder.length ? doc : { ...doc, zOrder: clean };
}

/**
 * Atomic file write: write to temp file in same directory -> fsync -> rename.
 * Ensures canvas.json and config.json are never partially written on crash.
 */
async function atomicWriteJson(targetPath: string, data: unknown): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const uniqueSuffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${uniqueSuffix}.tmp`);
  const content = `${JSON.stringify(data, null, 2)}\n`;

  const handle = await fs.open(tmpPath, "w");
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => undefined);
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
  await handle.close();

  try {
    await renameWithRetry(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

/** Windows refuses a rename onto a file an indexer/antivirus briefly holds open; retry a few times. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 6 || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw err;
      await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
    }
  }
}

export function canvasBackupPath(canvasPath: string): string {
  return `${canvasPath}.bak`;
}

async function readCanvasFile(filePath: string): Promise<CanvasDocument> {
  const raw = await fs.readFile(filePath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new WorkspaceError("canvas.json contains invalid JSON", 400, "INVALID_CANVAS_FILE");
  }
  if (!isValidCanvasDocument(parsed)) {
    throw new WorkspaceError("canvas.json does not match schemaVersion 1", 400, "INVALID_CANVAS_FILE");
  }
  return parsed;
}

/**
 * Read canvas.json; if it is damaged, set it aside and restore the last good copy
 * (canvas.json.bak, written before every save) so a bad write never costs the board.
 */
async function readCanvasWithRecovery(canvasPath: string): Promise<CanvasDocument> {
  try {
    return await readCanvasFile(canvasPath);
  } catch (err) {
    if (!(err instanceof WorkspaceError) || err.code !== "INVALID_CANVAS_FILE") throw err;
    let good: CanvasDocument;
    try {
      good = await readCanvasFile(canvasBackupPath(canvasPath));
    } catch {
      throw err;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await fs.copyFile(canvasPath, `${canvasPath}.corrupt-${stamp}`).catch(() => undefined);
    await atomicWriteJson(canvasPath, good);
    console.warn(`Recovered ${canvasPath} from its backup`);
    return good;
  }
}

/** Keep the current canvas.json as canvas.json.bak before it is replaced. */
async function backupCanvas(canvasPath: string): Promise<void> {
  const bak = canvasBackupPath(canvasPath);
  const tmp = `${bak}.tmp`;
  try {
    await fs.copyFile(canvasPath, tmp);
    await renameWithRetry(tmp, bak);
  } catch {
    await fs.unlink(tmp).catch(() => undefined);
  }
}

export class WorkspaceManager {
  private readonly configPath: string;
  private readonly fallbackDir: string;
  private active: ActiveWorkspace | null = null;
  private readonly writeQueues = new Map<string, Promise<unknown>>();

  constructor(options: WorkspaceOptions = {}) {
    this.configPath = options.configPath ? path.resolve(options.configPath) : defaultConfigPath();
    this.fallbackDir = options.defaultDir ? path.resolve(options.defaultDir) : defaultCanvasDir();
  }

  private enqueueWrite<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.writeQueues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.writeQueues.set(key, next);
    next.finally(() => {
      if (this.writeQueues.get(key) === next) {
        this.writeQueues.delete(key);
      }
    });
    return next;
  }

  private async readConfig(): Promise<ParkingConfig> {
    try {
      const raw = await fs.readFile(this.configPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<ParkingConfig>;
      const recentFolders = Array.isArray(parsed.recentFolders)
        ? parsed.recentFolders.filter(
            (item): item is RecentFolderEntry =>
              Boolean(item) &&
              typeof item.path === "string" &&
              typeof item.label === "string" &&
              typeof item.lastOpenedAt === "string"
          )
        : [];
      return {
        lastFolderPath: typeof parsed.lastFolderPath === "string" ? parsed.lastFolderPath : undefined,
        recentFolders,
      };
    } catch {
      return { recentFolders: [] };
    }
  }

  private async writeConfig(config: ParkingConfig): Promise<void> {
    await this.enqueueWrite(this.configPath, () => atomicWriteJson(this.configPath, config));
  }

  private buildWorkspace(folderPath: string): ActiveWorkspace {
    const assetsDir = path.join(folderPath, ASSETS_DIR_NAME);
    return {
      folderPath,
      label: folderLabel(folderPath),
      canvasPath: path.join(folderPath, CANVAS_FILE_NAME),
      assetsDir,
      cacheDir: path.join(assetsDir, CACHE_DIR_NAME),
    };
  }

  private async ensureFolderInitialized(folderPath: string): Promise<ActiveWorkspace> {
    const normalized = normalizeFolderPath(folderPath);
    try {
      const stat = await fs.stat(normalized);
      if (!stat.isDirectory()) {
        throw new WorkspaceError("Target path exists and is not a folder", 400, "NOT_A_DIRECTORY");
      }
    } catch (err) {
      if (err instanceof WorkspaceError) throw err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        await fs.mkdir(normalized, { recursive: true });
      } else {
        throw new WorkspaceError(`Cannot access folder: ${(err as Error).message}`, 400, "FOLDER_ACCESS_ERROR");
      }
    }

    const ws = this.buildWorkspace(normalized);
    await fs.mkdir(ws.assetsDir, { recursive: true });
    await fs.mkdir(ws.cacheDir, { recursive: true });

    let exists = true;
    try {
      await fs.access(ws.canvasPath);
    } catch {
      exists = false;
    }
    if (exists) {
      await this.enqueueWrite(ws.canvasPath, () => readCanvasWithRecovery(ws.canvasPath));
    } else {
      // A lost canvas.json with a surviving backup is restored, not replaced by an empty board
      const restored = await readCanvasFile(canvasBackupPath(ws.canvasPath)).catch(() => null);
      await atomicWriteJson(ws.canvasPath, restored ?? createEmptyCanvas(ws.label));
    }

    return ws;
  }

  private async recordRecent(folderPath: string): Promise<void> {
    const config = await this.readConfig();
    const now = new Date().toISOString();
    const normalized = path.resolve(folderPath);
    const filtered = config.recentFolders.filter(
      (entry) => path.resolve(entry.path).toLowerCase() !== normalized.toLowerCase()
    );
    const updated: RecentFolderEntry[] = [
      { path: normalized, label: folderLabel(normalized), lastOpenedAt: now },
      ...filtered,
    ].slice(0, MAX_RECENT_FOLDERS);

    await this.writeConfig({
      lastFolderPath: normalized,
      recentFolders: updated,
    });
  }

  async initWorkspace(overrideDir?: string): Promise<ActiveWorkspace> {
    if (overrideDir) {
      return this.openFolder(overrideDir);
    }
    const config = await this.readConfig();
    const target = config.lastFolderPath ?? this.fallbackDir;
    try {
      return await this.openFolder(target);
    } catch {
      return this.openFolder(this.fallbackDir);
    }
  }

  getActiveWorkspace(): ActiveWorkspace {
    if (!this.active) {
      throw new WorkspaceError("Workspace has not been initialized", 500, "NOT_INITIALIZED");
    }
    return this.active;
  }

  async openFolder(folderPath: string): Promise<ActiveWorkspace> {
    const ws = await this.ensureFolderInitialized(folderPath);
    this.active = ws;
    await this.recordRecent(ws.folderPath);
    return ws;
  }

  async listRecentFolders(): Promise<RecentFoldersResponse> {
    const active = this.getActiveWorkspace();
    const config = await this.readConfig();
    return {
      activeFolderPath: active.folderPath,
      recentFolders: config.recentFolders,
    };
  }

  async loadCanvas(): Promise<CanvasResponse> {
    const ws = this.getActiveWorkspace();
    const parsed = await this.enqueueWrite(ws.canvasPath, () => readCanvasWithRecovery(ws.canvasPath));
    return {
      folderPath: ws.folderPath,
      label: ws.label,
      document: dedupeZOrder(parsed),
    };
  }

  /**
   * Save the board. `expectedFolder` is the folder the client loaded the board from: if the
   * active folder changed since, the save is refused so one board never overwrites another.
   */
  async saveCanvas(document: unknown, expectedFolder?: string): Promise<SaveCanvasResponse> {
    if (!isValidCanvasDocument(document)) {
      throw new WorkspaceError("Invalid canvas document payload", 400, "INVALID_CANVAS_PAYLOAD");
    }
    const ws = this.getActiveWorkspace();
    if (
      expectedFolder !== undefined &&
      path.resolve(expectedFolder).toLowerCase() !== ws.folderPath.toLowerCase()
    ) {
      throw new WorkspaceError("This board belongs to a folder that is no longer open", 409, "FOLDER_MISMATCH");
    }
    const updatedAt = new Date().toISOString();
    const stamped = dedupeZOrder({
      ...document,
      updatedAt,
    });
    await this.enqueueWrite(ws.canvasPath, async () => {
      await backupCanvas(ws.canvasPath);
      await atomicWriteJson(ws.canvasPath, stamped);
    });
    return {
      ok: true,
      label: ws.label,
      updatedAt,
    };
  }
}

/* Default singleton convenience exports (small public interface) */
const defaultManager = new WorkspaceManager();

export const initWorkspace = (dir?: string) => defaultManager.initWorkspace(dir);
export const getActiveWorkspace = () => defaultManager.getActiveWorkspace();
export const openFolder = (folderPath: string) => defaultManager.openFolder(folderPath);
export const listRecentFolders = () => defaultManager.listRecentFolders();
export const loadCanvas = () => defaultManager.loadCanvas();
export const saveCanvas = (doc: unknown, expectedFolder?: string) =>
  defaultManager.saveCanvas(doc, expectedFolder);
