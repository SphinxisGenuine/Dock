import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, File, Frame, Link2, Quote, Search, StickyNote, Type, X } from "lucide-react";
import type { CanvasElement } from "../../shared/canvas";

export interface SearchResultItem {
  id: string;
  type: CanvasElement["type"];
  title: string;
  subtitle: string;
  searchText: string;
}

export function buildSearchIndex(elements: Record<string, CanvasElement>): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  const memberCounts = new Map<string, number>();
  for (const el of Object.values(elements)) {
    if (el.frameId) memberCounts.set(el.frameId, (memberCounts.get(el.frameId) ?? 0) + 1);
  }
  for (const el of Object.values(elements)) {
    if (el.type === "frame") {
      // Frames are listed first so typing a section name jumps straight to it
      const title = el.title.trim() || "Untitled frame";
      const count = memberCounts.get(el.id) ?? 0;
      items.unshift({
        id: el.id,
        type: el.type,
        title,
        subtitle: `Frame · ${count} item${count === 1 ? "" : "s"}${el.collapsed ? " · collapsed" : ""}`,
        searchText: `${title} frame section`.toLowerCase(),
      });
    } else if (el.type === "excerpt") {
      items.push({
        id: el.id,
        type: el.type,
        title: (el.text || "Figure snip").slice(0, 90),
        subtitle: `Excerpt · ${el.sourceTitle} · p. ${el.page}`,
        searchText: `${el.text} ${el.note ?? ""} ${el.sourceTitle}`.toLowerCase(),
      });
    } else if (el.type === "text") {
      const label = el.text.trim() || "Empty text";
      items.push({
        id: el.id,
        type: el.type,
        title: label.slice(0, 80),
        subtitle: "Text",
        searchText: label.toLowerCase(),
      });
    } else if (el.type === "note") {
      const firstLine = el.content.split(/\r?\n/)[0]?.trim() || "Empty note";
      items.push({
        id: el.id,
        type: el.type,
        title: firstLine.slice(0, 80),
        subtitle: "Sticky note",
        searchText: el.content.toLowerCase(),
      });
    } else if (el.type === "link") {
      const title = el.title || el.subtitle || el.url;
      const subParts = [el.platform.toUpperCase(), el.subtitle, el.url].filter(Boolean);
      items.push({
        id: el.id,
        type: el.type,
        title: title.slice(0, 90),
        subtitle: subParts.slice(0, 2).join(" · "),
        searchText: [
          el.title,
          el.subtitle,
          el.description,
          el.url,
          el.platform,
          el.platformMeta?.subreddit ? `r/${el.platformMeta.subreddit}` : "",
          el.platformMeta?.handle ? `@${el.platformMeta.handle}` : "",
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase(),
      });
    } else if (el.type === "pdf") {
      const title = el.title || el.fileName;
      items.push({
        id: el.id,
        type: el.type,
        title,
        subtitle: `PDF · ${el.pageCount} pages`,
        searchText: `${el.title ?? ""} ${el.fileName}`.toLowerCase(),
      });
    } else if (el.type === "file") {
      items.push({
        id: el.id,
        type: el.type,
        title: el.fileName,
        subtitle: "File",
        searchText: el.fileName.toLowerCase(),
      });
    }
  }
  return items;
}

interface SearchPaletteProps {
  open: boolean;
  elements: Record<string, CanvasElement>;
  onClose: () => void;
  onSelect: (id: string) => void;
}

export function SearchPalette({ open, elements, onClose, onSelect }: SearchPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const index = useMemo(() => (open ? buildSearchIndex(elements) : []), [open, elements]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return index.slice(0, 30);
    return index.filter((item) => item.searchText.includes(q)).slice(0, 30);
  }, [index, query]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  useEffect(() => {
    if (activeIndex >= filtered.length) setActiveIndex(0);
  }, [filtered.length, activeIndex]);

  if (!open) return null;

  const commit = (id: string) => {
    onSelect(id);
    onClose();
  };

  const renderIcon = (type: CanvasElement["type"]) => {
    switch (type) {
      case "pdf":
        return <BookOpen size={15} />;
      case "link":
        return <Link2 size={15} />;
      case "note":
        return <StickyNote size={15} />;
      case "text":
        return <Type size={15} />;
      case "frame":
        return <Frame size={15} />;
      case "excerpt":
        return <Quote size={15} />;
      default:
        return <File size={15} />;
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} style={{ alignItems: "flex-start", paddingTop: "12vh" }}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="Search canvas"
        onClick={(e) => e.stopPropagation()}
        style={{ padding: 0, gap: 0, overflow: "hidden", width: "min(560px, 100%)" }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "12px 14px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <Search size={16} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) =>
                  filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                const picked = filtered[activeIndex];
                if (picked) commit(picked.id);
              }
            }}
            placeholder="Jump to text, notes, YouTube/Reddit/X links, or PDFs…"
            style={{
              flex: 1,
              border: "none",
              outline: "none",
              background: "transparent",
              fontSize: 14,
              color: "var(--text-primary)",
            }}
          />
          <button className="icon-btn" onClick={onClose} aria-label="Close search">
            <X size={15} />
          </button>
        </div>

        <div style={{ maxHeight: 340, overflowY: "auto", padding: 6 }}>
          {filtered.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", fontSize: 13, color: "var(--text-muted)" }}>
              No matching items on this canvas.
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => commit(item.id)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "9px 10px",
                  borderRadius: 8,
                  border: "none",
                  background: idx === activeIndex ? "var(--bg-active)" : "transparent",
                  color: "var(--text-primary)",
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <span style={{ color: "var(--accent)", display: "flex", flexShrink: 0 }}>
                  {renderIcon(item.type)}
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span
                    style={{
                      display: "block",
                      fontSize: 13,
                      fontWeight: 500,
                      overflow: "hidden",
                      whiteSpace: "nowrap",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {item.title}
                  </span>
                  <span
                    style={{
                      display: "block",
                      fontSize: 11.5,
                      color: "var(--text-muted)",
                      overflow: "hidden",
                      whiteSpace: "nowrap",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {item.subtitle}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
