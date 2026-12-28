import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from "react";
import {
  Check,
  ChevronDown,
  Code2,
  Copy,
  Eye,
  FileCode2,
  Link2,
  List,
  Plus,
  Quote,
  X,
} from "lucide-react";
import type { QuickNoteDraft } from "../../shared/canvas";
import { api } from "../lib/api";
import { renderSafeMarkdown } from "../lib/markdown";
import "../styles/quickNote.css";

export const QUICK_NOTE_STORAGE_KEY = "parking.quickNoteDraft";
export const QUICK_NOTE_SAVE_DEBOUNCE_MS = 200;

type StatusKind = "idle" | "saving" | "saved-board" | "error";

export function formatCharacterCount(text: string): string {
  const count = text.length;
  return count === 1 ? "1 character" : `${count} characters`;
}

export function hasQuickNoteContent(title: string, content: string): boolean {
  return title.trim().length > 0 || content.trim().length > 0;
}

export function buildQuickNoteStoragePayload(
  title: string,
  content: string,
  updatedAt = new Date().toISOString()
): QuickNoteDraft {
  return {
    title,
    content,
    updatedAt,
  };
}

export function parseQuickNoteStoragePayload(raw: string | null): QuickNoteDraft | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Partial<QuickNoteDraft>;
    if (typeof candidate.title !== "string" || typeof candidate.content !== "string") {
      return null;
    }
    return {
      title: candidate.title,
      content: candidate.content,
      updatedAt: typeof candidate.updatedAt === "string" ? candidate.updatedAt : "",
    };
  } catch {
    return null;
  }
}

export function pickNewerQuickNoteDraft(
  local: QuickNoteDraft | null,
  remote: QuickNoteDraft | null
): QuickNoteDraft {
  if (!local && !remote) {
    return { title: "", content: "", updatedAt: "" };
  }
  if (!local) return remote!;
  if (!remote) return local;

  const localHas = hasQuickNoteContent(local.title, local.content);
  const remoteHas = hasQuickNoteContent(remote.title, remote.content);

  if (remoteHas && !localHas) return remote;
  if (localHas && !remoteHas) return local;

  const localTs = Date.parse(local.updatedAt);
  const remoteTs = Date.parse(remote.updatedAt);

  if (Number.isFinite(localTs) && Number.isFinite(remoteTs)) {
    return remoteTs > localTs ? remote : local;
  }
  if (Number.isFinite(remoteTs) && !Number.isFinite(localTs)) {
    return remote;
  }
  return local;
}

function readLocalDraft(): QuickNoteDraft | null {
  if (typeof window === "undefined") return null;
  try {
    return parseQuickNoteStoragePayload(window.localStorage.getItem(QUICK_NOTE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeLocalDraft(draft: QuickNoteDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(QUICK_NOTE_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Ignore storage quota or private mode errors
  }
}

function clearLocalDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(QUICK_NOTE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

async function invokeTauriCommand(command: string): Promise<void> {
  if (!isTauriEnvironment()) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke(command);
}

function stopDragPropagation(e: MouseEvent<HTMLElement>): void {
  e.stopPropagation();
}

export function QuickNoteWindow() {
  const initialDraftRef = useRef<QuickNoteDraft | null>(null);
  if (initialDraftRef.current === null) {
    initialDraftRef.current = readLocalDraft() ?? { title: "", content: "", updatedAt: "" };
  }

  const [title, setTitle] = useState<string>(initialDraftRef.current.title);
  const [content, setContent] = useState<string>(initialDraftRef.current.content);
  const [toolbarOpen, setToolbarOpen] = useState<boolean>(false);
  const [previewMode, setPreviewMode] = useState<boolean>(false);
  const [statusText, setStatusText] = useState<string>("Draft saved");
  const [statusKind, setStatusKind] = useState<StatusKind>("idle");
  const [isCommitting, setIsCommitting] = useState<boolean>(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const titleRef = useRef<string>(title);
  const contentRef = useRef<string>(content);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSaveRef = useRef<boolean>(false);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const saveSeqRef = useRef<number>(0);
  const hasEditedSinceMountRef = useRef<boolean>(false);
  const draftRevisionRef = useRef<number>(0);

  titleRef.current = title;
  contentRef.current = content;

  const focusEditor = useCallback(() => {
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }, []);

  const clearScheduledSave = useCallback(() => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const persistDraftRemote = useCallback(async (nextTitle: string, nextContent: string) => {
    const revision = draftRevisionRef.current;
    const seq = ++saveSeqRef.current;
    pendingSaveRef.current = false;
    setStatusText("Saving…");
    setStatusKind("saving");

    const promise = (async () => {
      try {
        const saved = await api.saveQuickNote({ title: nextTitle, content: nextContent });
        if (revision !== draftRevisionRef.current) return;
        writeLocalDraft(
          buildQuickNoteStoragePayload(saved.title, saved.content, saved.updatedAt)
        );
        setStatusText("Draft saved");
        setStatusKind("idle");
      } catch (err) {
        if (revision !== draftRevisionRef.current) return;
        // Still unsaved: the next flush (hide, blur, commit) tries again
        pendingSaveRef.current = true;
        setStatusText(err instanceof Error ? err.message : "Failed to save draft");
        setStatusKind("error");
      } finally {
        if (saveSeqRef.current === seq) {
          inFlightSaveRef.current = null;
        }
      }
    })();

    inFlightSaveRef.current = promise;
    await promise;
  }, []);

  const flushSave = useCallback(async () => {
    clearScheduledSave();
    if (pendingSaveRef.current) {
      await persistDraftRemote(titleRef.current, contentRef.current);
      return;
    }
    if (inFlightSaveRef.current) {
      await inFlightSaveRef.current;
    }
  }, [clearScheduledSave, persistDraftRemote]);

  const scheduleDraftSave = useCallback(
    (nextTitle: string, nextContent: string) => {
      hasEditedSinceMountRef.current = true;
      draftRevisionRef.current += 1;
      pendingSaveRef.current = true;

      writeLocalDraft(buildQuickNoteStoragePayload(nextTitle, nextContent));
      setStatusText("Saving…");
      setStatusKind("saving");

      clearScheduledSave();
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        void persistDraftRemote(titleRef.current, contentRef.current);
      }, QUICK_NOTE_SAVE_DEBOUNCE_MS);
    },
    [clearScheduledSave, persistDraftRemote]
  );

  // Sync from backend on mount without clobbering newer local edits
  useEffect(() => {
    let cancelled = false;
    const localAtMount = readLocalDraft();

    void (async () => {
      try {
        const remote = await api.getQuickNote();
        if (cancelled || hasEditedSinceMountRef.current) return;

        const chosen = pickNewerQuickNoteDraft(localAtMount, remote);
        titleRef.current = chosen.title;
        contentRef.current = chosen.content;
        setTitle(chosen.title);
        setContent(chosen.content);

        if (hasQuickNoteContent(chosen.title, chosen.content)) {
          writeLocalDraft(chosen);
          // If local had unsynced content while remote was empty/older, push it to server
          const remoteHas = hasQuickNoteContent(remote.title, remote.content);
          if (!remoteHas || chosen === localAtMount) {
            void api.saveQuickNote({ title: chosen.title, content: chosen.content }).catch(() => {});
          }
        }
      } catch {
        // Offline / startup fallback: localStorage draft remains active
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-focus textarea on mount, window focus, and Tauri focus event
  useEffect(() => {
    if (!previewMode) {
      focusEditor();
    }
  }, [previewMode, focusEditor]);

  useEffect(() => {
    const onWindowFocus = () => {
      if (!previewMode) {
        focusEditor();
      }
    };
    window.addEventListener("focus", onWindowFocus);
    return () => window.removeEventListener("focus", onWindowFocus);
  }, [previewMode, focusEditor]);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let unlistenFocus: (() => void) | null = null;
    let unlistenBlur: (() => void) | null = null;
    let disposed = false;

    void (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (disposed) return;
        unlistenFocus = await listen("parking://quick-note-focus", () => {
          focusEditor();
        });
        unlistenBlur = await listen("parking://quick-note-blur", () => {
          void flushSave();
        });
      } catch {
        // Ignore if event listener cannot attach
      }
    })();

    return () => {
      disposed = true;
      unlistenFocus?.();
      unlistenBlur?.();
    };
  }, [focusEditor, flushSave]);

  // Cleanup debounce timer on unmount
  useEffect(() => {
    return () => {
      clearScheduledSave();
    };
  }, [clearScheduledSave]);

  const handleClose = useCallback(async () => {
    await flushSave();
    try {
      await invokeTauriCommand("hide_quick_note");
    } catch (err) {
      setStatusText(err instanceof Error ? err.message : "Failed to hide window");
      setStatusKind("error");
    }
  }, [flushSave]);

  const handleOpenMain = useCallback(async () => {
    await flushSave();
    try {
      await invokeTauriCommand("open_main_from_quick_note");
    } catch (err) {
      setStatusText(err instanceof Error ? err.message : "Failed to open board");
      setStatusKind("error");
    }
  }, [flushSave]);

  const handleSaveToBoard = useCallback(async () => {
    const currentTitle = titleRef.current;
    const currentContent = contentRef.current;
    if (!hasQuickNoteContent(currentTitle, currentContent) || isCommitting) {
      return;
    }

    clearScheduledSave();
    pendingSaveRef.current = false;
    draftRevisionRef.current += 1;
    const commitRevision = draftRevisionRef.current;

    setIsCommitting(true);
    setStatusText("Saving…");
    setStatusKind("saving");

    try {
      await api.commitQuickNote({ title: currentTitle, content: currentContent });
      if (commitRevision !== draftRevisionRef.current) return;

      clearLocalDraft();
      titleRef.current = "";
      contentRef.current = "";
      setTitle("");
      setContent("");
      setPreviewMode(false);
      setStatusText("Saved to board");
      setStatusKind("saved-board");
      focusEditor();
    } catch (err) {
      if (commitRevision !== draftRevisionRef.current) return;
      setStatusText(err instanceof Error ? err.message : "Failed to save to board");
      setStatusKind("error");
    } finally {
      setIsCommitting(false);
    }
  }, [clearScheduledSave, focusEditor, isCommitting]);

  const handleNewNote = useCallback(async () => {
    if (isCommitting) return;
    const currentTitle = titleRef.current;
    const currentContent = contentRef.current;

    clearScheduledSave();
    pendingSaveRef.current = false;
    draftRevisionRef.current += 1;
    const actionRevision = draftRevisionRef.current;

    if (hasQuickNoteContent(currentTitle, currentContent)) {
      setIsCommitting(true);
      setStatusText("Saving…");
      setStatusKind("saving");
      try {
        await api.commitQuickNote({ title: currentTitle, content: currentContent });
        if (actionRevision !== draftRevisionRef.current) return;

        clearLocalDraft();
        titleRef.current = "";
        contentRef.current = "";
        setTitle("");
        setContent("");
        setPreviewMode(false);
        await api.saveQuickNote({ title: "", content: "" });
        if (actionRevision !== draftRevisionRef.current) return;

        setStatusText("Saved to board");
        setStatusKind("saved-board");
        focusEditor();
      } catch (err) {
        if (actionRevision !== draftRevisionRef.current) return;
        setStatusText(err instanceof Error ? err.message : "Failed to create new note");
        setStatusKind("error");
      } finally {
        setIsCommitting(false);
      }
      return;
    }

    clearLocalDraft();
    titleRef.current = "";
    contentRef.current = "";
    setTitle("");
    setContent("");
    setPreviewMode(false);
    try {
      await api.saveQuickNote({ title: "", content: "" });
      if (actionRevision !== draftRevisionRef.current) return;
      setStatusText("Draft saved");
      setStatusKind("idle");
    } catch (err) {
      if (actionRevision !== draftRevisionRef.current) return;
      setStatusText(err instanceof Error ? err.message : "Failed to clear draft");
      setStatusKind("error");
    }
    focusEditor();
  }, [clearScheduledSave, focusEditor, isCommitting]);

  const handleDiscard = useCallback(async () => {
    if (!hasQuickNoteContent(titleRef.current, contentRef.current) || isCommitting) {
      return;
    }

    clearScheduledSave();
    pendingSaveRef.current = false;
    draftRevisionRef.current += 1;
    const actionRevision = draftRevisionRef.current;

    clearLocalDraft();
    titleRef.current = "";
    contentRef.current = "";
    setTitle("");
    setContent("");
    setPreviewMode(false);

    try {
      await api.saveQuickNote({ title: "", content: "" });
      if (actionRevision !== draftRevisionRef.current) return;
      setStatusText("Draft saved");
      setStatusKind("idle");
    } catch (err) {
      if (actionRevision !== draftRevisionRef.current) return;
      setStatusText(err instanceof Error ? err.message : "Failed to discard draft");
      setStatusKind("error");
    }
    focusEditor();
  }, [clearScheduledSave, focusEditor, isCommitting]);

  // Global keyboard shortcuts: Escape (flush + hide), Ctrl/Cmd+S or Ctrl/Cmd+Enter (commit)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void handleClose();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "s" || e.key === "Enter")) {
        e.preventDefault();
        void handleSaveToBoard();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleClose, handleSaveToBoard]);

  const handleTitleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const nextTitle = e.target.value;
    setTitle(nextTitle);
    titleRef.current = nextTitle;
    scheduleDraftSave(nextTitle, contentRef.current);
  };

  const handleContentChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const nextContent = e.target.value;
    setContent(nextContent);
    contentRef.current = nextContent;
    scheduleDraftSave(titleRef.current, nextContent);
  };

  const hasContent = hasQuickNoteContent(title, content);

  const renderedPreview = useMemo(() => {
    if (!previewMode) return null;
    return hasQuickNoteContent("", content) ? renderSafeMarkdown(content) : null;
  }, [previewMode, content]);

  const handleTextareaKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key !== "Tab") return;
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const val = ta.value;

      let nextVal: string;
      let nextStart: number;
      let nextEnd: number;

      if (e.shiftKey) {
        const lineStart = val.lastIndexOf("\n", start - 1) + 1;
        if (val.slice(lineStart, lineStart + 2) === "  ") {
          nextVal = val.slice(0, lineStart) + val.slice(lineStart + 2);
          nextStart = Math.max(lineStart, start - 2);
          nextEnd = Math.max(lineStart, end - 2);
        } else {
          return;
        }
      } else {
        nextVal = `${val.slice(0, start)}  ${val.slice(end)}`;
        nextStart = start + 2;
        nextEnd = start + 2;
      }

      setContent(nextVal);
      contentRef.current = nextVal;
      scheduleDraftSave(titleRef.current, nextVal);
      requestAnimationFrame(() => {
        ta.setSelectionRange(nextStart, nextEnd);
      });
    },
    [scheduleDraftSave]
  );

  const applyMarkdownAction = useCallback(
    (kind: "heading" | "bold" | "italic" | "link" | "code" | "codeblock" | "quote" | "list") => {
      setPreviewMode(false);
      const ta = textareaRef.current;
      const val = contentRef.current;
      const start = ta ? ta.selectionStart : val.length;
      const end = ta ? ta.selectionEnd : val.length;
      const selected = val.slice(start, end);

      let nextVal = val;
      let nextStart = start;
      let nextEnd = end;

      const wrap = (prefix: string, suffix: string, placeholder: string) => {
        const inner = selected || placeholder;
        nextVal = `${val.slice(0, start)}${prefix}${inner}${suffix}${val.slice(end)}`;
        nextStart = start + prefix.length;
        nextEnd = nextStart + inner.length;
      };

      const prefixLine = (prefix: string) => {
        const lineStart = val.lastIndexOf("\n", start - 1) + 1;
        nextVal = `${val.slice(0, lineStart)}${prefix}${val.slice(lineStart)}`;
        nextStart = start + prefix.length;
        nextEnd = end + prefix.length;
      };

      switch (kind) {
        case "heading":
          prefixLine("# ");
          break;
        case "bold":
          wrap("**", "**", "bold");
          break;
        case "italic":
          wrap("*", "*", "italic");
          break;
        case "link":
          wrap("[", "](https://)", "link");
          break;
        case "code":
          wrap("`", "`", "code");
          break;
        case "codeblock":
          wrap("```\n", "\n```", "code");
          break;
        case "quote":
          prefixLine("> ");
          break;
        case "list":
          prefixLine("- ");
          break;
      }

      setContent(nextVal);
      contentRef.current = nextVal;
      scheduleDraftSave(titleRef.current, nextVal);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextStart, nextEnd);
      });
    },
    [scheduleDraftSave]
  );

  return (
    <div className="quick-note-shell">
      <header className="qn-header" data-tauri-drag-region>
        <div className="qn-header-left" data-tauri-drag-region="false">
          <button
            type="button"
            className="qn-icon-btn"
            title="Open Main Board"
            aria-label="Open Main Board"
            data-tauri-drag-region="false"
            onMouseDown={stopDragPropagation}
            onClick={() => void handleOpenMain()}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M3.2 3.2L10.2 7.5L3.2 11.8V3.2Z"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinejoin="round"
              />
              <path
                d="M10.2 12.2H13.3"
                stroke="currentColor"
                strokeWidth="1.35"
                strokeLinecap="round"
              />
            </svg>
          </button>

          <button
            type="button"
            className="qn-icon-btn"
            title="Discard Draft"
            aria-label="Discard Draft"
            data-tauri-drag-region="false"
            onMouseDown={stopDragPropagation}
            onClick={() => void handleDiscard()}
            disabled={!hasContent || isCommitting}
          >
            <Copy size={14} strokeWidth={1.6} />
          </button>

          <button
            type="button"
            className="qn-icon-btn"
            title="Save & New Note"
            aria-label="New Note"
            data-tauri-drag-region="false"
            onMouseDown={stopDragPropagation}
            onClick={() => void handleNewNote()}
            disabled={isCommitting}
          >
            <Plus size={16} strokeWidth={1.7} />
          </button>
        </div>

        <input
          type="text"
          className="qn-title-input"
          value={title}
          onChange={handleTitleChange}
          placeholder="Untitled"
          aria-label="Note title"
          data-tauri-drag-region="false"
          onMouseDown={stopDragPropagation}
        />

        <div className="qn-header-right" data-tauri-drag-region="false">
          <button
            type="button"
            className="qn-icon-btn"
            title="Close (Esc)"
            aria-label="Close Quick Note"
            data-tauri-drag-region="false"
            onMouseDown={stopDragPropagation}
            onClick={() => void handleClose()}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      <main className="qn-body">
        {previewMode ? (
          <div className="qn-preview" aria-label="Markdown preview">
            {renderedPreview ?? <p className="qn-preview-empty">Nothing to preview yet.</p>}
          </div>
        ) : (
          <textarea
            ref={textareaRef}
            className="qn-textarea"
            value={content}
            onChange={handleContentChange}
            onKeyDown={handleTextareaKeyDown}
            placeholder="Start writing..."
            aria-label="Quick note content"
            spellCheck
            autoFocus
          />
        )}
      </main>

      <footer className="qn-footer">
        {toolbarOpen ? (
          <>
            <div className="qn-footer-left">
              {hasContent && (
                <button
                  type="button"
                  className="qn-save-btn"
                  onClick={() => void handleSaveToBoard()}
                  disabled={isCommitting}
                  title="Save to board (Ctrl+S or Ctrl+Enter)"
                >
                  <Check size={13} strokeWidth={2.3} />
                  <span>Save</span>
                </button>
              )}
            </div>

            <div className="qn-format-bar" role="toolbar" aria-label="Markdown formatting">
              <button
                type="button"
                className="qn-fmt-btn qn-fmt-btn--wide"
                title="Heading"
                onClick={() => applyMarkdownAction("heading")}
              >
                <span className="qn-fmt-glyph">H</span>
                <ChevronDown size={11} className="qn-fmt-caret" />
              </button>
              <button
                type="button"
                className="qn-fmt-btn qn-fmt-btn--wide"
                title="Bold / Italic"
                onClick={() => applyMarkdownAction("bold")}
              >
                <span className="qn-fmt-glyph qn-fmt-serif">I</span>
                <ChevronDown size={11} className="qn-fmt-caret" />
              </button>
              <button
                type="button"
                className="qn-fmt-btn"
                title="Link"
                onClick={() => applyMarkdownAction("link")}
              >
                <Link2 size={14} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className={`qn-fmt-btn ${previewMode ? "active" : ""}`}
                title="Toggle Markdown preview"
                onClick={() => setPreviewMode((prev) => !prev)}
              >
                <Eye size={14} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="qn-fmt-btn"
                title="Inline code"
                onClick={() => applyMarkdownAction("code")}
              >
                <Code2 size={14} strokeWidth={1.7} />
              </button>
              <span className="qn-fmt-divider" />
              <button
                type="button"
                className="qn-fmt-btn"
                title="Code block"
                onClick={() => applyMarkdownAction("codeblock")}
              >
                <FileCode2 size={14} strokeWidth={1.7} />
              </button>
              <button
                type="button"
                className="qn-fmt-btn"
                title="Quote"
                onClick={() => applyMarkdownAction("quote")}
              >
                <Quote size={13} strokeWidth={1.7} />
              </button>
              <span className="qn-fmt-divider" />
              <button
                type="button"
                className="qn-fmt-btn qn-fmt-btn--wide"
                title="Bullet list"
                onClick={() => applyMarkdownAction("list")}
              >
                <List size={14} strokeWidth={1.7} />
                <ChevronDown size={11} className="qn-fmt-caret" />
              </button>
            </div>

            <div className="qn-footer-right">
              <span className="qn-fmt-divider" />
              <button
                type="button"
                className="qn-collapse-btn"
                title="Hide formatting toolbar"
                aria-label="Hide formatting toolbar"
                onClick={() => {
                  setToolbarOpen(false);
                  setPreviewMode(false);
                }}
              >
                <X size={11} strokeWidth={2.5} />
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="qn-footer-left">
              {hasContent ? (
                <button
                  type="button"
                  className="qn-save-btn"
                  onClick={() => void handleSaveToBoard()}
                  disabled={isCommitting}
                  title="Save to board (Ctrl+S or Ctrl+Enter)"
                >
                  <Check size={13} strokeWidth={2.3} />
                  <span>Save</span>
                </button>
              ) : statusKind === "saved-board" || statusKind === "error" ? (
                <span
                  className={`qn-status ${
                    statusKind === "error" ? "is-error" : "is-success"
                  }`}
                >
                  {statusText}
                </span>
              ) : null}
            </div>

            <span className="qn-char-count">{formatCharacterCount(content)}</span>

            <div className="qn-footer-right">
              <button
                type="button"
                className="qn-preview-btn"
                onClick={() => setToolbarOpen(true)}
                title="Formatting & preview"
                aria-label="Open formatting toolbar"
              >
                T
              </button>
            </div>
          </>
        )}
      </footer>
    </div>
  );
}
