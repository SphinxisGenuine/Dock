import { Fragment, type ReactNode } from "react";
import { isSafeExternalUrl } from "./urlParser";

/**
 * Clean GitHub-Flavored Markdown renderer producing React nodes directly
 * (zero raw HTML execution). Supports headings w/ dividers, fenced code blocks,
 * tables, task checkboxes, strikethrough, bold, italic, inline code, links,
 * images, blockquotes, horizontal rules, and ordered/unordered lists.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const tokenRe =
    /(!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)|\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s)]+)/g;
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

    if (match[3] && isSafeExternalUrl(match[3])) {
      nodes.push(
        <img
          key={key}
          src={match[3]}
          alt={match[2] ?? ""}
          loading="lazy"
          style={{
            maxWidth: "100%",
            borderRadius: 6,
            display: "block",
            margin: "8px 0",
          }}
        />
      );
    } else if (raw.startsWith("**") && raw.endsWith("**")) {
      nodes.push(<strong key={key}>{raw.slice(2, -2)}</strong>);
    } else if (raw.startsWith("~~") && raw.endsWith("~~")) {
      nodes.push(<del key={key} style={{ opacity: 0.72 }}>{raw.slice(2, -2)}</del>);
    } else if (raw.startsWith("`") && raw.endsWith("`")) {
      nodes.push(
        <code
          key={key}
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: "0.88em",
            padding: "1.5px 5px",
            borderRadius: 4,
            background: "rgba(127,127,127,0.16)",
          }}
        >
          {raw.slice(1, -1)}
        </code>
      );
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      nodes.push(<em key={key}>{raw.slice(1, -1)}</em>);
    } else if (match[4] && match[5] && isSafeExternalUrl(match[5])) {
      nodes.push(
        <a
          key={key}
          href={match[5]}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "var(--accent)", textDecoration: "underline" }}
        >
          {match[4]}
        </a>
      );
    } else if (isSafeExternalUrl(raw)) {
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

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim());
}

export function renderSafeMarkdown(source: string): ReactNode[] {
  const lines = source.split(/\r?\n/);
  const blocks: ReactNode[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    // Fenced code blocks
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      i += 1; // skip closing fence
      blocks.push(
        <div
          key={`code-${i}`}
          style={{
            margin: "10px 0",
            borderRadius: 8,
            background: "rgba(127,127,127,0.12)",
            border: "1px solid rgba(127,127,127,0.18)",
            overflow: "hidden",
          }}
        >
          {lang && (
            <div
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                textTransform: "uppercase",
                letterSpacing: "0.04em",
                padding: "4px 10px",
                borderBottom: "1px solid rgba(127,127,127,0.14)",
                opacity: 0.65,
              }}
            >
              {lang}
            </div>
          )}
          <pre
            style={{
              margin: 0,
              padding: "10px 12px",
              overflowX: "auto",
              fontFamily: "var(--font-mono)",
              fontSize: "0.86em",
              lineHeight: 1.55,
            }}
          >
            <code>{codeLines.join("\n")}</code>
          </pre>
        </div>
      );
      continue;
    }

    // GFM tables
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? "")) {
      const headers = splitTableRow(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && (lines[i] ?? "").trim().includes("|")) {
        rows.push(splitTableRow(lines[i] ?? ""));
        i += 1;
      }
      blocks.push(
        <div key={`tbl-${i}`} style={{ overflowX: "auto", margin: "10px 0" }}>
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              fontSize: "0.92em",
            }}
          >
            <thead>
              <tr>
                {headers.map((h, ci) => (
                  <th
                    key={ci}
                    style={{
                      textAlign: "left",
                      padding: "6px 10px",
                      border: "1px solid rgba(127,127,127,0.28)",
                      background: "rgba(127,127,127,0.1)",
                      fontWeight: 600,
                    }}
                  >
                    {renderInline(h, `th-${i}-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td
                      key={ci}
                      style={{
                        padding: "6px 10px",
                        border: "1px solid rgba(127,127,127,0.22)",
                      }}
                    >
                      {renderInline(r[ci] ?? "", `td-${i}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (!trimmed) {
      blocks.push(<div key={`sp-${i}`} style={{ height: 8 }} />);
      i += 1;
      continue;
    }

    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
      blocks.push(
        <hr
          key={`hr-${i}`}
          style={{
            border: "none",
            borderTop: "1px solid rgba(127,127,127,0.28)",
            margin: "14px 0",
          }}
        />
      );
    } else if (trimmed.startsWith("# ")) {
      blocks.push(
        <h1
          key={`h1-${i}`}
          style={{
            margin: "14px 0 8px",
            paddingBottom: 6,
            borderBottom: "1px solid rgba(127,127,127,0.22)",
            fontSize: "1.65em",
            fontWeight: 700,
            lineHeight: 1.25,
          }}
        >
          {renderInline(trimmed.slice(2), `h1-${i}`)}
        </h1>
      );
    } else if (trimmed.startsWith("## ")) {
      blocks.push(
        <h2
          key={`h2-${i}`}
          style={{
            margin: "12px 0 6px",
            paddingBottom: 4,
            borderBottom: "1px solid rgba(127,127,127,0.16)",
            fontSize: "1.32em",
            fontWeight: 700,
            lineHeight: 1.3,
          }}
        >
          {renderInline(trimmed.slice(3), `h2-${i}`)}
        </h2>
      );
    } else if (trimmed.startsWith("### ")) {
      blocks.push(
        <h3 key={`h3-${i}`} style={{ margin: "10px 0 4px", fontSize: "1.12em", fontWeight: 700 }}>
          {renderInline(trimmed.slice(4), `h3-${i}`)}
        </h3>
      );
    } else if (/^#{4,6}\s+/.test(trimmed)) {
      blocks.push(
        <h4 key={`h4-${i}`} style={{ margin: "8px 0 4px", fontSize: "1em", fontWeight: 700 }}>
          {renderInline(trimmed.replace(/^#{4,6}\s+/, ""), `h4-${i}`)}
        </h4>
      );
    } else if (trimmed.startsWith("> ")) {
      blocks.push(
        <blockquote
          key={`q-${i}`}
          style={{
            margin: "6px 0",
            padding: "4px 12px",
            borderLeft: "3px solid rgba(127,127,127,0.45)",
            opacity: 0.86,
          }}
        >
          {renderInline(trimmed.slice(2), `q-${i}`)}
        </blockquote>
      );
    } else if (/^[-*]\s+\[([ xX])\]\s+/.test(trimmed)) {
      const m = /^[-*]\s+\[([ xX])\]\s+(.*)$/.exec(trimmed);
      const checked = (m?.[1] ?? " ").toLowerCase() === "x";
      blocks.push(
        <div key={`chk-${i}`} style={{ display: "flex", alignItems: "center", gap: 8, margin: "3px 0" }}>
          <input type="checkbox" checked={checked} readOnly style={{ pointerEvents: "none" }} />
          <span style={{ opacity: checked ? 0.65 : 1, textDecoration: checked ? "line-through" : "none" }}>
            {renderInline(m?.[2] ?? "", `chk-${i}`)}
          </span>
        </div>
      );
    } else if (/^[-*]\s+/.test(trimmed)) {
      blocks.push(
        <div key={`li-${i}`} style={{ display: "flex", gap: 8, margin: "2px 0", paddingLeft: 4 }}>
          <span style={{ opacity: 0.65 }}>•</span>
          <span>{renderInline(trimmed.replace(/^[-*]\s+/, ""), `li-${i}`)}</span>
        </div>
      );
    } else if (/^\d+\.\s+/.test(trimmed)) {
      const m = /^(\d+\.)\s+(.*)$/.exec(trimmed);
      blocks.push(
        <div key={`ol-${i}`} style={{ display: "flex", gap: 8, margin: "2px 0", paddingLeft: 4 }}>
          <span style={{ opacity: 0.7 }}>{m?.[1]}</span>
          <span>{renderInline(m?.[2] ?? "", `ol-${i}`)}</span>
        </div>
      );
    } else {
      blocks.push(
        <Fragment key={`p-${i}`}>
          <div style={{ margin: "2px 0", lineHeight: 1.65 }}>{renderInline(line, `p-${i}`)}</div>
        </Fragment>
      );
    }
    i += 1;
  }

  return blocks;
}
