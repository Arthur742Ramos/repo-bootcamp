/**
 * Output Format Converter
 *
 * Converts generated markdown documents to HTML or PDF format.
 * PDF generation wraps the HTML output in a minimal page suitable
 * for rendering with a headless browser (e.g. Puppeteer / Chrome).
 */

import { posix } from "node:path";

import { getHeadingAnchor } from "./heading-anchors.js";

/** Supported output formats */
export type OutputFormat = "markdown" | "html" | "pdf";

/**
 * Escape HTML special characters
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Preserve carriage returns that the HTML parser would otherwise normalize. */
function escapeCodeHtml(text: string): string {
  return escapeHtml(text).replace(/\r/g, "&#13;");
}

/**
 * Convert a fenced code block to an HTML <pre><code> block.
 */
function convertCodeBlock(code: string, language: string): string {
  if (language === "mermaid") {
    return `<div class="mermaid">\n${escapeCodeHtml(code)}\n</div>`;
  }
  const cls = language ? ` class="language-${escapeHtml(language)}"` : "";
  return `<pre tabindex="0" role="region" aria-label="Code block"><code${cls}>${escapeCodeHtml(code)}</code></pre>`;
}

interface CodeRun {
  length: number;
  close: number;
}

/** Index equal-length maximal backtick runs once, including unmatched runs. */
function indexCodeRuns(source: string): Map<number, CodeRun> {
  const runs: { start: number; length: number }[] = [];
  for (let cursor = 0; cursor < source.length;) {
    if (source[cursor] !== "`") {
      cursor++;
      continue;
    }
    const start = cursor;
    while (source[cursor] === "`") cursor++;
    runs.push({ start, length: cursor - start });
  }
  const nearest = new Map<number, number>();
  const index = new Map<number, CodeRun>();
  for (let cursor = runs.length - 1; cursor >= 0; cursor--) {
    const { start, length } = runs[cursor];
    index.set(start, { length, close: nearest.get(length) ?? -1 });
    nearest.set(length, start);
  }
  return index;
}

function getMermaidRuntime(body: string): string {
  if (!body.includes('class="mermaid"')) return "";
  return `
<script type="module">
  import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
  mermaid.initialize({ startOnLoad: true });
</script>`;
}

/**
 * Convert inline markdown formatting to HTML.
 */
function convertInlineFormatting(line: string, linkedFiles: ReadonlySet<string>): string {
  const isSafeUrl = (value: string, allowRelative: boolean): boolean => {
    const trimmed = value.trim();
    if (/^https?:\/\//i.test(trimmed)) return true;
    if (!allowRelative) return false;
    if (trimmed.startsWith("#") || trimmed.startsWith("./") || trimmed.startsWith("../"))
      return true;
    // Follow-up answers may name a generated Markdown file without ./.
    // Opt in only to exact available basenames, never schemes or arbitrary paths.
    const file = trimmed.match(/^([A-Za-z0-9][A-Za-z0-9._-]*\.md)(?:#[^\s]*)?$/)?.[1];
    return Boolean(file && linkedFiles.has(file));
  };

  // Render protected inline constructs as output fragments while walking the
  // source. This avoids textual placeholders entirely: user content can never
  // be mistaken for an internal token during restoration.
  const render = (source: string, allowLinks = true): string => {
    let output = "";
    let index = 0;

    // Index delimiters and memoize labels: unmatched brackets must not rescan
    // each suffix. Find labels on demand so consumed URLs cannot start code
    // spans that hide subsequent links.
    const codeRuns = indexCodeRuns(source);
    const nextParen = new Int32Array(source.length);
    let paren = -1;
    for (let cursor = source.length - 1; cursor >= 0; cursor--) {
      nextParen[cursor] = paren;
      if (source[cursor] === ")") paren = cursor;
    }
    const labelEnds = new Map<number, number | null>();
    const findLabelEnd = (start: number): number | null => {
      if (source[start] !== "[") return null;
      if (labelEnds.has(start)) return labelEnds.get(start)!;
      const labelStarts = [start];
      for (let cursor = start + 1; cursor < source.length; cursor++) {
        const codeRun = codeRuns.get(cursor);
        if (codeRun && codeRun.close >= 0) {
          cursor = codeRun.close + codeRun.length - 1;
        } else if (source[cursor] === "[") {
          if (labelEnds.has(cursor)) {
            const knownEnd = labelEnds.get(cursor);
            if (knownEnd === null) break;
            cursor = knownEnd!;
          } else {
            labelStarts.push(cursor);
          }
        } else if (source[cursor] === "]") {
          labelEnds.set(labelStarts.pop()!, cursor);
          if (!labelStarts.length) return cursor;
        }
      }
      for (const unmatched of labelStarts) labelEnds.set(unmatched, null);
      return null;
    };
    const readLink = (
      start: number,
      allowEmptyLabel = false
    ): { text: string; url: string; length: number } | null => {
      const close = findLabelEnd(start);
      if (
        close === null ||
        (!allowEmptyLabel && close === start + 1) ||
        source[close + 1] !== "("
      ) {
        return null;
      }
      const end = nextParen[close + 1];
      if (end <= close + 2) return null;
      return {
        text: source.slice(start + 1, close),
        url: source.slice(close + 2, end),
        length: end - start + 1,
      };
    };

    while (index < source.length) {
      const remainder = source.slice(index);

      // Images must be checked before links so the leading `!` is not treated
      // as ordinary text. Unsafe image URLs are rendered as escaped alt text.
      const imageMatch = source[index] === "!" ? readLink(index + 1, true) : null;
      if (imageMatch) {
        const { text: alt, url, length } = imageMatch;
        output += isSafeUrl(url, false)
          ? `<img src="${escapeHtml(url.trim())}" alt="${escapeHtml(alt)}" />`
          : escapeHtml(alt);
        index += length + 1;
        continue;
      }

      const linkMatch = allowLinks ? readLink(index) : null;
      if (linkMatch) {
        const { text, url, length } = linkMatch;
        output += isSafeUrl(url, true)
          ? `<a href="${escapeHtml(url.trim())}">${render(text, false)}</a>`
          : render(text, false);
        index += length;
        continue;
      }

      const codeRun = codeRuns.get(index);
      if (codeRun) {
        if (codeRun.close < 0) {
          output += "`".repeat(codeRun.length);
          index += codeRun.length;
          continue;
        }
        let code = source.slice(index + codeRun.length, codeRun.close);
        // Markdown strips one padding space only when both ends are spaces
        // and the payload contains something other than spaces.
        if (code.startsWith(" ") && code.endsWith(" ") && /[^ ]/.test(code)) {
          code = code.slice(1, -1);
        }
        output += `<code>${escapeCodeHtml(code)}</code>`;
        index = codeRun.close + codeRun.length;
        continue;
      }

      const boldMatch = remainder.match(/^\*\*(.+?)\*\*/);
      if (boldMatch) {
        output += `<strong>${render(boldMatch[1], allowLinks)}</strong>`;
        index += boldMatch[0].length;
        continue;
      }

      const italicMatch = remainder.match(/^\*(.+?)\*/);
      if (italicMatch) {
        output += `<em>${render(italicMatch[1], allowLinks)}</em>`;
        index += italicMatch[0].length;
        continue;
      }

      output += escapeHtml(source[index]);
      index += 1;
    }

    return output;
  };

  return render(line);
}

/** Split table cells without treating escaped pipes as column separators. */
function readTableCells(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let codeEnd = -1;
  const codeRuns = indexCodeRuns(line);
  let endedWithSeparator = true;
  for (let index = 1; index < line.length; index++) {
    const character = line[index];
    const codeRun = codeRuns.get(index);
    if (codeRun && codeRun.close >= 0 && index >= codeEnd) {
      codeEnd = codeRun.close + codeRun.length;
    }
    if (
      character === "\\" &&
      (line[index + 1] === "|" || (line[index + 1] === "\\" && index >= codeEnd))
    ) {
      const escaped = line[++index];
      // Inside code, backslashes remain literal except the table pipe escape.
      // Consuming a pair there would expose a following pipe for odd payload
      // backslash counts. Plain Markdown still decodes pairs as before.
      cell += escaped;
      endedWithSeparator = false;
    } else if (character === "|") {
      cells.push(cell.trim());
      cell = "";
      codeEnd = -1;
      endedWithSeparator = true;
    } else {
      cell += character;
      endedWithSeparator = false;
    }
  }
  if (!endedWithSeparator || cells.length === 0) cells.push(cell.trim());
  return cells;
}

/**
 * Convert a simple markdown string to HTML.
 *
 * Handles the subset of markdown produced by the generator: headings,
 * lists, tables, code blocks, blockquotes, inline formatting, HTML
 * passthrough, and horizontal rules.
 */
export function markdownToHtml(
  md: string,
  { linkedFiles = [] }: { linkedFiles?: readonly string[] } = {}
): string {
  const availableLinks = new Set(linkedFiles);
  const lines = md.split("\n");
  const html: string[] = [];
  const headingCounts = new Map<string, number>();
  const headingAnchors = new Set<string>();
  let inList = false;
  let inOrderedList = false;
  let inTable = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Fence delimiters occupy their own lines. Runs within commands, a shorter
    // delimiter, or trailing literal text cannot close the block.
    const fence = line.match(/^( {0,3})(`{3,}|~{3,})(.*)$/);
    if (fence && !(fence[2][0] === "`" && fence[3].includes("`"))) {
      const code: string[] = [];
      const indentation = fence[1].length;
      let end = i + 1;
      for (; end < lines.length; end++) {
        const closing = lines[end].match(/^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/);
        if (closing && closing[1][0] === fence[2][0] && closing[1].length >= fence[2].length) {
          break;
        }
        const leadingSpaces = lines[end].match(/^ */)![0].length;
        code.push(lines[end].slice(Math.min(indentation, leadingSpaces)));
      }
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (inOrderedList) {
        html.push("</ol>");
        inOrderedList = false;
      }
      if (inTable) {
        html.push("</table></div>");
        inTable = false;
      }
      const language = fence[3].trim().split(/\s+/)[0];
      html.push(convertCodeBlock(code.join("\n"), language));
      i = end;
      continue;
    }

    // Preserve only the disclosure tags emitted by the generator. Other raw
    // HTML is escaped so a repository-derived document cannot execute scripts
    // when opened through the HTML/PDF output formats.
    if (/^\s*</.test(line)) {
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (inOrderedList) {
        html.push("</ol>");
        inOrderedList = false;
      }
      if (inTable) {
        html.push("</table></div>");
        inTable = false;
      }
      const trimmedLine = line.trim();
      const summaryMatch = trimmedLine.match(/^<summary>([\s\S]*)<\/summary>$/i);
      html.push(
        /^<\/?details>$/i.test(trimmedLine)
          ? trimmedLine
          : summaryMatch
            ? `<summary>${escapeHtml(summaryMatch[1])}</summary>`
            : escapeHtml(line)
      );
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,6})\s+(.*)/);
    if (headingMatch) {
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (inOrderedList) {
        html.push("</ol>");
        inOrderedList = false;
      }
      if (inTable) {
        html.push("</table></div>");
        inTable = false;
      }
      const level = headingMatch[1].length;
      const headingHtml = convertInlineFormatting(headingMatch[2], availableLinks);
      // Match the textContent used by the reader: remove renderer-owned tags
      // before decoding escaped text, so source HTML cannot become markup.
      const headingText = headingHtml
        .replace(/<[^>]*>/g, "")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
      const anchor = getHeadingAnchor(headingText, headingCounts, headingAnchors);
      html.push(`<h${level} id="${escapeHtml(anchor)}">${headingHtml}</h${level}>`);
      continue;
    }

    // Horizontal rule
    if (/^---+\s*$/.test(line)) {
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (inOrderedList) {
        html.push("</ol>");
        inOrderedList = false;
      }
      if (inTable) {
        html.push("</table></div>");
        inTable = false;
      }
      html.push("<hr />");
      continue;
    }

    // Blockquote
    if (/^>\s*(.*)/.test(line)) {
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (inOrderedList) {
        html.push("</ol>");
        inOrderedList = false;
      }
      if (inTable) {
        html.push("</table></div>");
        inTable = false;
      }
      const text = line.replace(/^>\s*/, "");
      html.push(`<blockquote>${convertInlineFormatting(text, availableLinks)}</blockquote>`);
      continue;
    }

    // Table row
    if (/^\|/.test(line)) {
      const tableLine = line.trimEnd();
      // Skip separator rows (e.g. |---|---|)
      if (/^\|[\s-:|]+\|$/.test(tableLine)) continue;

      const cells = readTableCells(tableLine);
      if (!inTable) {
        html.push(
          '<div class="table-scroll" tabindex="0" role="region" aria-label="Scrollable table"><table>'
        );
        inTable = true;
        html.push(
          "<tr>" +
            cells.map((c) => `<th>${convertInlineFormatting(c, availableLinks)}</th>`).join("") +
            "</tr>"
        );
      } else {
        html.push(
          "<tr>" +
            cells.map((c) => `<td>${convertInlineFormatting(c, availableLinks)}</td>`).join("") +
            "</tr>"
        );
      }
      continue;
    } else if (inTable) {
      html.push("</table></div>");
      inTable = false;
    }

    // Unordered list item
    const ulMatch = line.match(/^(\s*)[-*]\s+(.+)/);
    if (ulMatch) {
      if (inOrderedList) {
        html.push("</ol>");
        inOrderedList = false;
      }
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      let content = ulMatch[2];
      content = content.replace(/^\[x\]\s*/i, "☑ ").replace(/^\[ \]\s*/, "☐ ");
      html.push(`<li>${convertInlineFormatting(content, availableLinks)}</li>`);
      continue;
    }

    // Ordered list item
    const olMatch = line.match(/^\s*\d+\.\s+(.*)/);
    if (olMatch) {
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (!inOrderedList) {
        html.push("<ol>");
        inOrderedList = true;
      }
      html.push(`<li>${convertInlineFormatting(olMatch[1], availableLinks)}</li>`);
      continue;
    }

    // Close open lists on non-list lines
    if (inList) {
      html.push("</ul>");
      inList = false;
    }
    if (inOrderedList) {
      html.push("</ol>");
      inOrderedList = false;
    }

    // Blank line
    if (line.trim() === "") continue;

    // Paragraph
    html.push(`<p>${convertInlineFormatting(line, availableLinks)}</p>`);
  }

  // Close any open lists/tables
  if (inList) html.push("</ul>");
  if (inOrderedList) html.push("</ol>");
  if (inTable) html.push("</table></div>");

  return html.join("\n");
}

/**
 * Wrap HTML body content in a full HTML page with basic styling.
 */
export function wrapHtmlPage(body: string, title: string): string {
  const mermaidRuntime = getMermaidRuntime(body);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; max-width: 900px; margin: 2rem auto; padding: 0 1rem; color: #24292f; line-height: 1.6; overflow-wrap: anywhere; }
  h1, h2, h3, h4 { margin-top: 1.5em; }
  pre { background: #f6f8fa; padding: 1em; border-radius: 6px; overflow-x: auto; }
  code { font-family: "SFMono-Regular", Consolas, monospace; font-size: 0.9em; }
  :not(pre) > code { white-space: pre-wrap; background: #f6f8fa; padding: 0.2em 0.4em; border-radius: 3px; }
  .table-scroll { max-width: 100%; overflow-x: auto; margin: 1em 0; }
  table { border-collapse: collapse; width: 100%; overflow-wrap: normal; }
  pre:focus-visible, .table-scroll:focus-visible { outline: 2px solid #0969da; outline-offset: 2px; }
  th, td { border: 1px solid #d0d7de; padding: 0.5em 1em; text-align: left; }
  th { background: #f6f8fa; }
  blockquote { border-left: 4px solid #d0d7de; margin: 1em 0; padding: 0.5em 1em; color: #57606a; }
  hr { border: none; border-top: 1px solid #d0d7de; margin: 2em 0; }
  a { color: #0969da; text-decoration: none; }
  a:hover { text-decoration: underline; }
  img { max-width: 100%; }
  .mermaid { overflow-x: auto; }
  details { margin: 0.5em 0; }
  summary { cursor: pointer; }
  @media print {
    .table-scroll { overflow: visible; }
    table { table-layout: fixed; }
    th, td { overflow-wrap: anywhere; }
    pre { white-space: pre-wrap; overflow: visible; }
  }
</style>
</head>
<body>
${body}
${mermaidRuntime}
</body>
</html>`;
}

/**
 * Convert a markdown document to a full HTML page.
 */
export function convertToHtml(markdown: string, title: string): string {
  return wrapHtmlPage(markdownToHtml(markdown), title);
}

/**
 * Convert a markdown document to a PDF-ready HTML page.
 *
 * Returns HTML with print-optimised styles. The caller can write this
 * to a `.html` file and use a headless browser to produce the
 * actual PDF, or pipe it directly.
 */
export function convertToPdf(markdown: string, title: string): string {
  const body = markdownToHtml(markdown);
  const mermaidRuntime = getMermaidRuntime(body);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  @page { size: A4; margin: 2cm; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; max-width: 100%; color: #24292f; line-height: 1.6; font-size: 11pt; }
  h1, h2, h3, h4 { margin-top: 1.5em; page-break-after: avoid; }
  pre { background: #f6f8fa; padding: 1em; border-radius: 6px; overflow-x: auto; page-break-inside: avoid; }
  code { font-family: "SFMono-Regular", Consolas, monospace; font-size: 0.9em; }
  :not(pre) > code { white-space: pre-wrap; background: #f6f8fa; padding: 0.2em 0.4em; border-radius: 3px; }
  table { border-collapse: collapse; width: 100%; margin: 1em 0; page-break-inside: avoid; }
  th, td { border: 1px solid #d0d7de; padding: 0.5em 1em; text-align: left; }
  th { background: #f6f8fa; }
  blockquote { border-left: 4px solid #d0d7de; margin: 1em 0; padding: 0.5em 1em; color: #57606a; }
  hr { border: none; border-top: 1px solid #d0d7de; margin: 2em 0; }
  a { color: #0969da; text-decoration: none; }
  img { max-width: 100%; }
  .mermaid { overflow-x: auto; }
  @media screen {
    .table-scroll { max-width: 100%; overflow-x: auto; }
    .table-scroll:focus-visible { outline: 2px solid #0969da; outline-offset: 2px; }
  }
</style>
</head>
<body>
${body}
${mermaidRuntime}
</body>
</html>`;
}

/**
 * Derive the output file extension for the chosen format.
 */
export function getFileExtension(format: OutputFormat): string {
  switch (format) {
    case "html":
      return ".html";
    case "pdf":
      return ".html";
    default:
      return "";
  }
}

/**
 * Coding-agent context files must remain Markdown regardless of presentation format
 * so agents can consume them directly as repository instructions.
 */
const PRESERVED_MARKDOWN_FILES = new Set(["AGENTS.md", "copilot-instructions.md", "CLAUDE.md"]);

function isPreservedMarkdownFile(name: string): boolean {
  return PRESERVED_MARKDOWN_FILES.has(posix.basename(name));
}

/**
 * Replace the original file extension with the format-appropriate one.
 * For markdown format, returns the name unchanged.
 */
export function formatFileName(originalName: string, format: OutputFormat): string {
  if (format === "markdown") return originalName;

  // Don't convert non-markdown files (JSON, mermaid) or agent instruction files
  if (!originalName.endsWith(".md") || isPreservedMarkdownFile(originalName)) {
    return originalName;
  }

  const baseName = originalName.replace(/\.md$/, "");
  return baseName + getFileExtension(format);
}

/**
 * Convert document content based on the chosen format.
 * Non-markdown files (JSON, mermaid) and agent instruction files are returned unchanged.
 */
export function formatContent(content: string, originalName: string, format: OutputFormat): string {
  if (format === "markdown") return content;

  // Don't convert non-markdown files or agent instruction files
  if (!originalName.endsWith(".md") || isPreservedMarkdownFile(originalName)) {
    return content;
  }

  const title = originalName.replace(/\.md$/, "");
  if (format === "html") return convertToHtml(content, title);
  if (format === "pdf") return convertToPdf(content, title);
  return content;
}

export function formatDocName(name: string, format: OutputFormat): string {
  if (format === "markdown" || !name.endsWith(".md")) return name;
  return formatFileName(name, format);
}

export function applyOutputFormat(
  documents: { name: string; content: string }[],
  format: OutputFormat
): { name: string; content: string }[] {
  if (format === "markdown") return documents;
  // Convert references only when their target is part of this output kit.
  // Rewriting Markdown would also alter examples and fenced code blocks; use
  // the escaped href attributes emitted by our HTML renderer instead.
  const documentUrl = (name: string): URL =>
    new URL(name.split("/").map(encodeURIComponent).join("/"), "https://kit.invalid/");
  const convertedPaths = new Map(
    documents
      .filter((doc) => doc.name.endsWith(".md") && !isPreservedMarkdownFile(doc.name))
      .map((doc) => [
        documentUrl(doc.name).pathname,
        documentUrl(formatFileName(doc.name, format)).pathname,
      ])
  );
  return documents.map((doc) => {
    if (!doc.name.endsWith(".md") || isPreservedMarkdownFile(doc.name)) return doc;
    return {
      name: formatFileName(doc.name, format),
      content: formatContent(doc.content, doc.name, format).replace(
        /<a href="([^"]*)"/g,
        (anchor, escapedHref: string) => {
          const href = escapedHref
            .replace(/&quot;/g, '"')
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&amp;/g, "&");
          if (!href.startsWith("./") && !href.startsWith("../")) return anchor;
          let target: URL;
          try {
            target = new URL(href, documentUrl(doc.name));
          } catch {
            return anchor;
          }
          let pathname: string;
          try {
            pathname = target.pathname
              .split("/")
              .map((segment) => encodeURIComponent(decodeURIComponent(segment)))
              .join("/");
          } catch {
            return anchor;
          }
          const converted = convertedPaths.get(pathname);
          if (!converted || target.origin !== "https://kit.invalid") return anchor;
          const relative = posix.relative(posix.dirname(documentUrl(doc.name).pathname), converted);
          const path = relative.startsWith(".") ? relative : "./" + relative;
          return `<a href="${escapeHtml(path + target.search + target.hash)}"`;
        }
      ),
    };
  });
}
