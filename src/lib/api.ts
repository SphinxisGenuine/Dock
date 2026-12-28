import type {
  ApiErrorResponse,
  AssetMeta,
  CanvasDocument,
  CanvasResponse,
  CommitQuickNoteResponse,
  LinkPreviewResponse,
  QuickNoteDraft,
  RecentFoldersResponse,
  SaveCanvasResponse,
} from "../../shared/canvas";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function getApiBase(): string {
  if (typeof window !== "undefined" && typeof window.__PARKING_API_BASE__ === "string") {
    return window.__PARKING_API_BASE__.replace(/\/+$/, "");
  }
  return "";
}

function apiUrl(path: string): string {
  return `${getApiBase()}${path}`;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(url), {
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData)
        ? { "Content-Type": "application/json" }
        : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code: string | undefined;
    try {
      const body = (await res.json()) as Partial<ApiErrorResponse>;
      if (body.error) message = body.error;
      if (body.code) code = body.code;
    } catch {
      // Keep fallback message
    }
    throw new ApiError(message, res.status, code);
  }

  return (await res.json()) as T;
}

export function assetUrl(id: string): string {
  return apiUrl(`/api/assets/${encodeURIComponent(id)}`);
}

export function thumbUrl(id: string, size: "sm" | "md" | "cover" = "sm"): string {
  return apiUrl(`/api/assets/${encodeURIComponent(id)}/thumb?size=${size}`);
}

export const api = {
  getCanvas(): Promise<CanvasResponse> {
    return requestJson<CanvasResponse>("/api/canvas");
  },

  /** `folderPath` is the folder the board was loaded from; the server refuses the save if another is open. */
  saveCanvas(doc: CanvasDocument, folderPath?: string): Promise<SaveCanvasResponse> {
    const query = folderPath ? `?folder=${encodeURIComponent(folderPath)}` : "";
    return requestJson<SaveCanvasResponse>(`/api/canvas${query}`, {
      method: "PUT",
      body: JSON.stringify(doc),
    });
  },

  getRecentFolders(): Promise<RecentFoldersResponse> {
    return requestJson<RecentFoldersResponse>("/api/folders/recent");
  },

  openFolder(path: string): Promise<CanvasResponse> {
    return requestJson<CanvasResponse>("/api/folders/open", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
  },

  uploadAsset(file: File | Blob, fileName?: string): Promise<AssetMeta> {
    const form = new FormData();
    const resolvedName =
      fileName ?? (file instanceof File && file.name ? file.name : "upload.bin");
    form.append("file", file, resolvedName);
    return requestJson<AssetMeta>("/api/assets", {
      method: "POST",
      body: form,
    });
  },

  uploadCover(assetId: string, blob: Blob): Promise<{ ok: true }> {
    return requestJson<{ ok: true }>(`/api/assets/${encodeURIComponent(assetId)}/cover`, {
      method: "POST",
      headers: { "Content-Type": blob.type || "image/webp" },
      body: blob,
    });
  },

  previewLink(url: string): Promise<LinkPreviewResponse> {
    return requestJson<LinkPreviewResponse>("/api/links/preview", {
      method: "POST",
      body: JSON.stringify({ url }),
    });
  },


  updateTextAsset(assetId: string, content: string): Promise<AssetMeta> {
    return requestJson<AssetMeta>(`/api/assets/${encodeURIComponent(assetId)}`, {
      method: "PUT",
      body: JSON.stringify({ content }),
    });
  },

  async getQuickNote(): Promise<QuickNoteDraft> {
    if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<QuickNoteDraft>("quick_note_get");
    }
    return requestJson<QuickNoteDraft>("/api/quick-note");
  },

  async saveQuickNote(draft: { title: string; content: string }): Promise<QuickNoteDraft> {
    if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<QuickNoteDraft>("quick_note_save", {
        title: draft.title,
        content: draft.content,
      });
    }
    return requestJson<QuickNoteDraft>("/api/quick-note", {
      method: "PUT",
      body: JSON.stringify(draft),
    });
  },

  async commitQuickNote(draft: { title: string; content: string }): Promise<CommitQuickNoteResponse> {
    if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<CommitQuickNoteResponse>("quick_note_commit", {
        title: draft.title,
        content: draft.content,
      });
    }
    return requestJson<CommitQuickNoteResponse>("/api/quick-note/commit", {
      method: "POST",
      body: JSON.stringify(draft),
    });
  },
};
