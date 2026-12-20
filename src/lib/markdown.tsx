import { Fragment, type ReactNode } from "react";

/**
 * Tiny safe Markdown renderer producing React nodes directly (zero raw HTML execution).
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s)]+)/g;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let i = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const raw = match[0];
    const key = `${keyPrefix}-${i++}`;

    if (raw.startsWith("**") && raw.endsWith("**")) {
      nodes.push(<strong key={key}>{raw.slice(2, -2)}</strong>);
    } else if (raw.startsWith("`") && raw.endsWith("`")) {
      nodes.push(
        <code
          key={key}
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: "0.9em",
            padding: "1px 4px",
            borderRadius: 4,
            background: "rgba(127,127,127,0.16)",
          }}
        >
          {raw.slice(1, -1)}
        </code>
      );
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      nodes.push(<em key={key}>{raw.slice(1, -1)}</em>);
    } else if (match[2] && match[3]) {
      nodes.push(
        <a
          key={key}
          href={match[3]}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "var(--accent)", textDecoration: "underline" }}
        >
          {match[2]}
        </a>
      );
    } else if (raw.startsWith("http://") || raw.startsWith("https://")) {
      nodes.push(
        <a
          key={key}
          href={raw}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "var(--accent)", textDecoration: "underline", wordBreak: "break-all" }}
        >
          {raw}
        </a>
      );
    } else {
      nodes.push(raw);
    }
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export function renderSafeMarkdown(source: string): ReactNode[] {
  const lines = source.split(/\r?\n/);
  const blocks: ReactNode[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed) {
      blocks.push(<div key={`sp-${i}`} style={{ height: 6 }} />);
      continue;
    }

    if (trimmed.startsWith("### ")) {
      blocks.push(
        <h4 key={`h3-${i}`} style={{ margin: "4px 0 2px", fontSize: 13.5, fontWeight: 700 }}>
          {renderInline(trimmed.slice(4), `h3-${i}`)}
        </h4>
      );
    } else if (trimmed.startsWith("## ")) {
      blocks.push(
        <h3 key={`h2-${i}`} style={{ margin: "4px 0 2px", fontSize: 14.5, fontWeight: 700 }}>
          {renderInline(trimmed.slice(3), `h2-${i}`)}
        </h3>
      );
    } else if (trimmed.startsWith("# ")) {
      blocks.push(
        <h2 key={`h1-${i}`} style={{ margin: "4px 0 3px", fontSize: 16, fontWeight: 700 }}>
          {renderInline(trimmed.slice(2), `h1-${i}`)}
        </h2>
      );
    } else if (trimmed.startsWith("> ")) {
      blocks.push(
        <blockquote
          key={`q-${i}`}
          style={{
            margin: "2px 0",
            paddingLeft: 8,
            borderLeft: "2.5px solid rgba(127,127,127,0.45)",
            opacity: 0.85,
          }}
        >
          {renderInline(trimmed.slice(2), `q-${i}`)}
        </blockquote>
      );
    } else if (/^[-*]\s+/.test(trimmed)) {
      blocks.push(
        <div key={`li-${i}`} style={{ display: "flex", gap: 6, margin: "1px 0" }}>
          <span style={{ opacity: 0.65 }}>•</span>
          <span>{renderInline(trimmed.replace(/^[-*]\s+/, ""), `li-${i}`)}</span>
        </div>
      );
    } else if (/^\d+\.\s+/.test(trimmed)) {
      const m = /^(\d+\.)\s+(.*)$/.exec(trimmed);
      blocks.push(
        <div key={`ol-${i}`} style={{ display: "flex", gap: 6, margin: "1px 0" }}>
          <span style={{ opacity: 0.7 }}>{m?.[1]}</span>
          <span>{renderInline(m?.[2] ?? "", `ol-${i}`)}</span>
        </div>
      );
    } else {
      blocks.push(
        <Fragment key={`p-${i}`}>
          <div style={{ margin: "1px 0" }}>{renderInline(line, `p-${i}`)}</div>
        </Fragment>
      );
    }
  }

  return blocks;
}
