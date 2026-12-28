import { el } from "./dom.js";
import { lineNumberAt } from "./graph.js";

const keywords = new Set([
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "chan",
  "class",
  "const",
  "continue",
  "crate",
  "def",
  "default",
  "defer",
  "del",
  "delete",
  "do",
  "elif",
  "else",
  "enum",
  "except",
  "export",
  "extends",
  "False",
  "false",
  "finally",
  "fn",
  "for",
  "from",
  "func",
  "function",
  "go",
  "if",
  "impl",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "is",
  "lambda",
  "let",
  "loop",
  "map",
  "match",
  "mod",
  "mut",
  "new",
  "None",
  "not",
  "null",
  "of",
  "or",
  "package",
  "pass",
  "private",
  "protected",
  "pub",
  "public",
  "raise",
  "range",
  "readonly",
  "return",
  "satisfies",
  "select",
  "self",
  "static",
  "struct",
  "super",
  "switch",
  "this",
  "throw",
  "trait",
  "True",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "unsafe",
  "use",
  "var",
  "void",
  "where",
  "while",
  "with",
  "yield",
]);

const tokenPattern =
  /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|#[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b/g;

export function highlightTokens(container: HTMLElement, snippet: string) {
  let last = 0;
  tokenPattern.lastIndex = 0;
  let match = tokenPattern.exec(snippet);
  while (match) {
    const start = match.index;
    const raw = match[0];
    if (start > last) container.append(snippet.slice(last, start));
    let cls = "";
    if (raw.startsWith("//") || raw.startsWith("/*") || raw.startsWith("#")) cls = "tok-comment";
    else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith("`")) cls = "tok-string";
    else if (/^\d/.test(raw)) cls = "tok-number";
    else if (keywords.has(raw)) cls = "tok-keyword";
    else if (/^[A-Z]/.test(raw)) cls = "tok-type";
    if (cls) container.append(el("span", cls, raw));
    else container.append(raw);
    last = start + raw.length;
    match = tokenPattern.exec(snippet);
  }
  if (last < snippet.length) container.append(snippet.slice(last));
}

export function renderCodeLines(
  text: string,
  from: number,
  to: number,
  highlightStart?: number,
  highlightEnd?: number,
) {
  const lineStart = from > 0 ? text.lastIndexOf("\n", from - 1) + 1 : 0;
  const lineEnd = to < text.length ? text.indexOf("\n", to) : text.length;
  const sliceEnd = lineEnd === -1 ? text.length : lineEnd;
  const firstLine = lineNumberAt(text, lineStart);
  const fragment = document.createDocumentFragment();
  let cursor = lineStart;
  let lineNo = firstLine;
  const hasMark =
    highlightStart !== undefined && highlightEnd !== undefined && highlightEnd > highlightStart;

  while (cursor <= sliceEnd) {
    let nextBreak = text.indexOf("\n", cursor);
    if (nextBreak === -1 || nextBreak > sliceEnd) nextBreak = sliceEnd;
    const rawLine = text.slice(cursor, nextBreak).replace(/\r$/, "");
    const rowEnd = cursor + rawLine.length;
    const active = hasMark && highlightStart < rowEnd && highlightEnd > cursor;
    const row = el("div", active ? "code-line active" : "code-line");
    row.append(el("span", "code-gutter", String(lineNo)));
    const content = el("span", "code-text");
    if (active) {
      const mStart = Math.max(0, highlightStart - cursor);
      const mEnd = Math.min(rawLine.length, highlightEnd - cursor);
      if (mStart > 0) highlightTokens(content, rawLine.slice(0, mStart));
      const mark = el("mark");
      highlightTokens(mark, rawLine.slice(mStart, mEnd));
      content.append(mark);
      if (mEnd < rawLine.length) highlightTokens(content, rawLine.slice(mEnd));
    } else {
      highlightTokens(content, rawLine || " ");
    }
    row.append(content);
    fragment.append(row);
    if (nextBreak >= sliceEnd) break;
    cursor = nextBreak + 1;
    lineNo++;
  }
  return fragment;
}
