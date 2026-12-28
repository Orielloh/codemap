import type { LogicDiagram, LogicEdge, LogicNode } from "./logic.js";
import {
  type IndexedModule,
  type IndexedSymbol,
  type ModuleDependency,
  moduleId,
  type ProjectIndex,
  type SourceRange,
  type SymbolLink,
  symbolId,
} from "./project.js";

export interface PythonFunctionSummary {
  readonly id: string;
  readonly name: string;
  readonly range: SourceRange;
  readonly params: readonly string[];
  readonly summary: {
    readonly steps: number;
    readonly branches: number;
    readonly calls: number;
    readonly externalCalls: number;
    readonly returns: number;
    readonly throws: number;
  };
  readonly calls: readonly {
    readonly target: string;
    readonly name: string;
    readonly moduleId: string;
    readonly modulePath: string;
  }[];
  readonly externalCalls: readonly string[];
  readonly diagram: LogicDiagram;
}

export interface PythonFileLogic {
  readonly repository: string;
  readonly revision: string;
  readonly analyzer: string;
  readonly moduleId: string;
  readonly path: string;
  readonly functions: readonly PythonFunctionSummary[];
  readonly internalEdges: readonly {
    readonly from: string;
    readonly to: string;
    readonly count: number;
  }[];
}

interface LineInfo {
  readonly num: number;
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly indent: number;
  readonly code: string;
}

const pyKeywords = new Set([
  "if",
  "elif",
  "else",
  "for",
  "while",
  "def",
  "class",
  "return",
  "raise",
  "import",
  "from",
  "as",
  "with",
  "try",
  "except",
  "finally",
  "pass",
  "break",
  "continue",
  "and",
  "or",
  "not",
  "in",
  "is",
  "lambda",
  "yield",
  "await",
  "async",
  "assert",
  "del",
  "global",
  "nonlocal",
  "match",
  "case",
  "print",
  "len",
  "str",
  "int",
  "float",
  "bool",
  "list",
  "dict",
  "set",
  "tuple",
  "range",
  "enumerate",
  "zip",
  "isinstance",
  "super",
  "open",
  "min",
  "max",
  "sum",
  "sorted",
  "any",
  "all",
  "ValueError",
  "TypeError",
  "KeyError",
  "RuntimeError",
  "Exception",
]);

/**
 * Splits Python source into logical lines with exact UTF-16 byte/code-unit offsets,
 * stripping comments and skipping triple-quoted string bodies safely.
 */
function scanPythonLines(text: string): LineInfo[] {
  const lines: LineInfo[] = [];
  let inTriple: '"""' | "'''" | null = null;
  let pos = 0;
  let num = 1;

  while (pos <= text.length) {
    let nl = text.indexOf("\n", pos);
    if (nl < 0) nl = text.length;
    const raw = text.slice(pos, nl).replace(/\r$/, "");
    const end = pos + raw.length;

    let code = "";
    if (inTriple) {
      const closeIdx = raw.indexOf(inTriple);
      if (closeIdx >= 0) {
        inTriple = null;
        code = stripLineCommentsAndCheckTriple(raw.slice(closeIdx + 3), (t) => {
          inTriple = t;
        });
      }
    } else {
      code = stripLineCommentsAndCheckTriple(raw, (t) => {
        inTriple = t;
      });
    }

    let indent = 0;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === " ") indent++;
      else if (ch === "\t") indent += 4;
      else break;
    }

    lines.push({ num, start: pos, end, raw, indent, code: code.trim() });
    if (nl >= text.length) break;
    pos = nl + 1;
    num++;
  }
  return lines;
}

function stripLineCommentsAndCheckTriple(
  raw: string,
  setTriple: (quote: '"""' | "'''" | null) => void,
): string {
  let out = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (quote) {
      out += ch;
      if (ch === "\\") {
        i++;
        if (i < raw.length) out += raw[i] ?? "";
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (raw.startsWith('"""', i) || raw.startsWith("'''", i)) {
      const triple = raw.slice(i, i + 3) as '"""' | "'''";
      const close = raw.indexOf(triple, i + 3);
      if (close >= 0) {
        out += raw.slice(i, close + 3);
        i = close + 2;
        continue;
      }
      setTriple(triple);
      return out;
    }
    if (ch === "#") return out;
    if (ch === "'" || ch === '"') quote = ch;
    out += ch;
  }
  return out;
}

function directoryOfPath(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

function detectPythonSourceRoots(
  pyFiles: ReadonlyMap<string, string>,
  sortedPaths: readonly string[],
): {
  readonly roots: readonly string[];
  readonly manifestByRoot: ReadonlyMap<string, string>;
} {
  const roots = new Set<string>(["", "src", "backend", "api", "app", "server"]);
  const manifestByRoot = new Map<string, string>();
  const initDirs = new Set<string>();

  for (const p of sortedPaths) {
    if (/(^|\/)__init__\.py$/i.test(p)) {
      initDirs.add(directoryOfPath(p));
    }
  }

  for (const path of pyFiles.keys()) {
    const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    const dir = directoryOfPath(path);
    const isManifest =
      base === "pyproject.toml" ||
      base === "requirements.txt" ||
      /^requirements[-_.].+\.txt$/.test(base) ||
      base === "pytest.ini" ||
      base === "setup.py" ||
      base === "setup.cfg" ||
      base === "pipfile" ||
      base === "manage.py";
    if (isManifest) {
      roots.add(dir);
      roots.add(dir ? `${dir}/src` : "src");
      if (!manifestByRoot.has(dir) || base === "pyproject.toml") {
        manifestByRoot.set(dir, path);
      }
    }
    if (/^(main|app|server|wsgi|asgi|cli|conftest|__main__)\.py$/i.test(base)) {
      roots.add(dir);
    }
  }

  // Any package dir containing __init__.py whose parent has NO __init__.py implies
  // that parent directory is a Python sys.path import root (e.g. artifacts/agents-service).
  for (const pkgDir of initDirs) {
    if (!pkgDir) continue;
    const parent = directoryOfPath(pkgDir);
    if (!initDirs.has(parent)) {
      roots.add(parent);
    }
  }

  for (const p of sortedPaths) {
    const parts = p.split("/");
    if (parts.length >= 3 && parts[0]) roots.add(parts[0]);
  }

  // Deepest roots first so nested sub-services match before outer prefixes.
  const ordered = [...roots].sort((a, b) => b.length - a.length || a.localeCompare(b));
  return { roots: ordered, manifestByRoot };
}

function ownerRootForPythonFile(path: string, roots: readonly string[]): string {
  for (const r of roots) {
    if (!r) continue;
    if (path.startsWith(`${r}/`)) return r;
  }
  return "";
}

function resolvePythonImport(
  fromPath: string,
  specifier: string,
  allPaths: ReadonlySet<string>,
  srcRoots: readonly string[],
): string | null {
  const dotMatch = /^(\.+)(.*)$/.exec(specifier);
  const candidates: string[] = [];

  if (dotMatch) {
    const dots = dotMatch[1]?.length ?? 1;
    const remainder = (dotMatch[2] ?? "").replace(/^\.+/, "");
    const parts = directoryOfPath(fromPath).split("/").filter(Boolean);
    const up = dots - 1;
    if (up > parts.length) return null;
    const baseParts = parts.slice(0, parts.length - up);
    const relParts = remainder ? remainder.split(".").filter(Boolean) : [];
    const joined = [...baseParts, ...relParts].join("/");
    if (joined) {
      candidates.push(`${joined}.py`, `${joined}/__init__.py`);
    }
  } else {
    const modPath = specifier.split(".").filter(Boolean).join("/");
    if (!modPath) return null;

    // 1. Prefer enclosing Python source roots (deepest ancestor first, e.g. artifacts/agents-service).
    const ancestorRoots: string[] = [];
    const otherRoots: string[] = [];
    for (const prefix of srcRoots) {
      if (!prefix) continue;
      if (fromPath.startsWith(`${prefix}/`)) ancestorRoots.push(prefix);
      else otherRoots.push(prefix);
    }
    const fromDir = directoryOfPath(fromPath);
    if (fromDir && !ancestorRoots.includes(fromDir)) {
      ancestorRoots.push(fromDir);
    }

    for (const prefix of ancestorRoots) {
      candidates.push(`${prefix}/${modPath}.py`, `${prefix}/${modPath}/__init__.py`);
    }
    candidates.push(`${modPath}.py`, `${modPath}/__init__.py`);
    for (const prefix of otherRoots) {
      candidates.push(`${prefix}/${modPath}.py`, `${prefix}/${modPath}/__init__.py`);
    }
  }

  for (const cand of candidates) {
    if (allPaths.has(cand) && cand !== fromPath) return cand;
  }
  return null;
}

function parseAllList(text: string): Set<string> | null {
  const match = /__all__\s*=\s*\[([^\]]*)\]/.exec(text);
  if (!match?.[1]) return null;
  const names = new Set<string>();
  const re = /['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g;
  for (let m = re.exec(match[1]); m !== null; m = re.exec(match[1])) {
    if (m[1]) names.add(m[1]);
  }
  return names;
}

/**
 * Extracts declared Python dependency names from pyproject.toml and requirements*.txt
 * purely via static text scanning (never executes code).
 */
export function extractPythonManifestDeps(files: ReadonlyMap<string, string>): readonly string[] {
  const deps = new Set<string>();
  for (const [path, text] of files) {
    const base = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    if (base === "requirements.txt" || /^requirements[-_.].+\.txt$/.test(base)) {
      for (const line of text.split(/\r?\n/)) {
        const cleaned = line.replace(/#.*$/, "").trim();
        const m = /^([A-Za-z0-9_.-]+)/.exec(cleaned);
        if (m?.[1]) deps.add(m[1].toLowerCase());
      }
    } else if (base === "pyproject.toml") {
      const re = /["']([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*(?:[><=!~]|["'])/g;
      for (let m = re.exec(text); m !== null; m = re.exec(text)) {
        if (m[1]) deps.add(m[1].toLowerCase());
      }
    }
  }
  return [...deps].sort();
}

function fnvRevision(repository: string, files: ReadonlyMap<string, string>): string {
  // Deterministic pure-JS FNV-1a 64-bit pair hash (zero node:crypto dependency in @codemap/air).
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const feed = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      const c = BigInt(s.charCodeAt(i));
      h1 = ((h1 ^ c) * prime) & mask;
      h2 = ((h2 ^ (c + 31n)) * prime) & mask;
    }
  };
  feed(repository);
  for (const path of [...files.keys()].sort()) {
    feed(`\0${path}\0`);
    feed(files.get(path) ?? "");
  }
  return `py:${h1.toString(16).padStart(16, "0")}${h2.toString(16).padStart(16, "0")}`;
}

interface ParsedPyImport {
  readonly specifier: string;
  readonly range: SourceRange;
  readonly names: readonly {
    readonly imported: string;
    readonly local: string;
    readonly range: SourceRange;
  }[];
  readonly kind: "import" | "re-export";
}

function parsePythonImports(
  lines: readonly LineInfo[],
  text: string,
  isInit: boolean,
): ParsedPyImport[] {
  const results: ParsedPyImport[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line?.indent !== 0 || !line.code) continue;

    // `from pkg.sub import a, b as c` (single or multi-line parenthesized)
    if (line.code.startsWith("from ")) {
      let combined = line.code;
      let endOffset = line.end;
      if (combined.includes("(") && !combined.includes(")")) {
        while (i + 1 < lines.length && !combined.includes(")")) {
          i++;
          const next = lines[i];
          if (!next) break;
          combined += ` ${next.code}`;
          endOffset = next.end;
        }
      }
      const m = /^from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z0-9_.]+)\s+import\s+(.+)$/.exec(combined);
      if (!m?.[1] || !m[2]) continue;
      const spec = m[1].trim();
      const rawList = m[2].replace(/[()]/g, "").trim();
      const range: SourceRange = {
        start: line.start,
        end: Math.max(line.start + 1, Math.min(text.length, endOffset)),
      };
      const names: { imported: string; local: string; range: SourceRange }[] = [];
      for (const item of rawList.split(",")) {
        const part = item.trim();
        if (!part || part === "*") continue;
        const alias = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/.exec(part);
        if (!alias?.[1]) continue;
        names.push({ imported: alias[1], local: alias[2] ?? alias[1], range });
      }
      results.push({ specifier: spec, range, names, kind: isInit ? "re-export" : "import" });
      continue;
    }

    // `import pkg.sub as s, other`
    if (line.code.startsWith("import ")) {
      const rawList = line.code.slice(7).trim();
      const range: SourceRange = {
        start: line.start,
        end: Math.max(line.start + 1, Math.min(text.length, line.end)),
      };
      for (const item of rawList.split(",")) {
        const part = item.trim();
        const alias = /^([A-Za-z0-9_.]+)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_]*))?$/.exec(part);
        if (!alias?.[1]) continue;
        const spec = alias[1];
        const local = alias[2] ?? spec.split(".")[0] ?? spec;
        results.push({
          specifier: spec,
          range,
          names: [{ imported: "*", local, range }],
          kind: "import",
        });
      }
    }
  }
  return results;
}

/**
 * Deterministically indexes a Python repository (or Python subset of a polyglot repo)
 * into CodeMap's standard language-agnostic ProjectIndex with exact UTF-16 evidence ranges.
 */
export function analyzePythonProject(
  repository: string,
  pyFiles: ReadonlyMap<string, string>,
  configLabel = "pyproject.toml",
): ProjectIndex {
  const sortedPaths = [...pyFiles.keys()].filter((p) => /\.py$/i.test(p)).sort();
  const allPaths = new Set(sortedPaths);
  const { roots: rootsList, manifestByRoot } = detectPythonSourceRoots(pyFiles, sortedPaths);

  // Pass 1: extract top-level symbols and exports for every Python module.
  const moduleSymbols = new Map<string, Map<string, string>>();
  const rawParsed = new Map<
    string,
    {
      text: string;
      lines: LineInfo[];
      symbols: IndexedSymbol[];
      exports: SymbolLink[];
      imports: ParsedPyImport[];
    }
  >();

  for (const path of sortedPaths) {
    const text = pyFiles.get(path) ?? "";
    const modId = moduleId(repository, path);
    const lines = scanPythonLines(text);
    const symbols: IndexedSymbol[] = [];
    const symMap = new Map<string, string>();
    const allList = parseAllList(text);
    const isInit = /(^|\/)__init__\.py$/.test(path);

    for (const line of lines) {
      if (line.indent !== 0 || !line.code) continue;
      const fnMatch = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(line.code);
      const clsMatch = /^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(line.code);
      const constMatch = /^([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=/.exec(line.code);

      const matchName = fnMatch?.[1] ?? clsMatch?.[1] ?? constMatch?.[1];
      const kind = fnMatch ? "function" : clsMatch ? "class" : constMatch ? "variable" : null;
      if (!matchName || !kind || symMap.has(matchName)) continue;

      const sId = symbolId(modId, matchName);
      const range: SourceRange = {
        start: line.start,
        end: Math.max(line.start + 1, Math.min(text.length, line.end)),
      };
      symbols.push({ id: sId, name: matchName, declarations: [{ kind, range }] });
      symMap.set(matchName, sId);
    }

    const exports: SymbolLink[] = symbols
      .filter((s) => (allList ? allList.has(s.name) : !s.name.startsWith("_")))
      .map((s) => ({ name: s.name, target: s.id }));

    moduleSymbols.set(path, symMap);
    rawParsed.set(path, {
      text,
      lines,
      symbols,
      exports,
      imports: parsePythonImports(lines, text, isInit),
    });
  }

  // Pass 2: resolve imports, re-exports, bindings, and symbol references across Python files.
  const modules: IndexedModule[] = [];
  for (const path of sortedPaths) {
    const parsed = rawParsed.get(path);
    if (!parsed) continue;
    const { text, symbols, exports, imports } = parsed;
    const modId = moduleId(repository, path);
    const isInit = /(^|\/)__init__\.py$/.test(path);
    const dependencies: ModuleDependency[] = [];
    const localBindings = new Map<string, string>();
    const allExports = [...exports];
    const exportedNames = new Set(allExports.map((e) => e.name));

    imports.forEach((imp, idx) => {
      let targetPath = resolvePythonImport(path, imp.specifier, allPaths, rootsList);
      // Handle `from . import submodule` or `from pkg import submodule` where `submodule` is a .py file!
      const isPackageInit = targetPath !== null && /(^|\/)__init__\.py$/i.test(targetPath);
      if ((!targetPath || isPackageInit) && imp.names.length >= 1) {
        const initSyms = targetPath ? moduleSymbols.get(targetPath) : undefined;
        for (const n of imp.names) {
          if (isPackageInit && initSyms?.has(n.imported)) continue;
          const subSpec = imp.specifier.endsWith(".")
            ? `${imp.specifier}${n.imported}`
            : `${imp.specifier}.${n.imported}`;
          const resolvedSub = resolvePythonImport(path, subSpec, allPaths, rootsList);
          if (resolvedSub) {
            targetPath = resolvedSub;
            break;
          }
        }
      }
      const targetId = targetPath ? moduleId(repository, targetPath) : null;
      const targetSyms = targetPath ? moduleSymbols.get(targetPath) : undefined;
      const bindings: (SymbolLink & { readonly typeOnly: boolean; readonly range: SourceRange })[] =
        imp.names.map((n) => {
          const resolvedSym = targetSyms?.get(n.imported) ?? null;
          if (resolvedSym) localBindings.set(n.local, resolvedSym);
          if (isInit && resolvedSym && !exportedNames.has(n.local)) {
            exportedNames.add(n.local);
            allExports.push({ name: n.local, target: resolvedSym });
          }
          return {
            name: n.imported,
            target: resolvedSym,
            typeOnly: false,
            range: n.range,
          };
        });

      dependencies.push({
        id: `${modId}#dep:${idx}@${imp.range.start}`,
        kind: imp.kind,
        typeOnly: false,
        specifier: imp.specifier,
        target: targetId,
        range: imp.range,
        bindings,
      });
    });

    // Scan symbol references for imported bindings so File Inspector "Used in" works accurately.
    const references: { readonly target: string; readonly range: SourceRange }[] = [];
    if (localBindings.size > 0) {
      for (const line of parsed.lines) {
        if (!line.code || line.code.startsWith("import ") || line.code.startsWith("from "))
          continue;
        const idRe = /\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
        for (let m = idRe.exec(line.raw); m !== null; m = idRe.exec(line.raw)) {
          const name = m[1];
          const targetSym = name ? localBindings.get(name) : undefined;
          if (!targetSym || !name) continue;
          const start = line.start + m.index;
          const end = start + name.length;
          if (end <= text.length) {
            references.push({ target: targetSym, range: { start, end } });
          }
        }
      }
    }

    const ownerRoot = ownerRootForPythonFile(path, rootsList);
    const moduleConfig =
      manifestByRoot.get(ownerRoot) ?? (ownerRoot ? `${ownerRoot}/python` : configLabel);

    modules.push({
      id: modId,
      path,
      config: moduleConfig,
      length: text.length,
      symbols,
      exports: allExports,
      dependencies,
      references,
    });
  }

  return {
    schemaVersion: 2,
    scope: "python-project",
    evidence: "static",
    repository,
    config: configLabel,
    analyzer: "codemap-python-static@1",
    revision: fnvRevision(repository, pyFiles),
    modules,
  };
}

/**
 * Builds Level 3 File Internals & Level 4 Computer Logic Flowcharts for a Python module
 * using deterministic indentation-based control-flow extraction.
 */
export function buildPythonFileLogic(
  index: ProjectIndex,
  mod: IndexedModule,
  sourceText: string,
): PythonFileLogic {
  const lines = scanPythonLines(sourceText);
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const symNameById = new Map<string, { name: string; modId: string; modPath: string }>();
  for (const m of index.modules) {
    for (const s of m.symbols)
      symNameById.set(s.id, { name: s.name, modId: m.id, modPath: m.path });
  }

  // Known callable names inside this module: same-file functions + resolved imported symbols.
  const knownCallables = new Map<
    string,
    { target: string; name: string; modId: string; modPath: string }
  >();
  for (const s of mod.symbols) {
    knownCallables.set(s.name, { target: s.id, name: s.name, modId: mod.id, modPath: mod.path });
  }
  for (const dep of mod.dependencies) {
    const targetMod = dep.target ? byId.get(dep.target) : undefined;
    for (const b of dep.bindings) {
      if (b.target && targetMod) {
        const info = symNameById.get(b.target);
        knownCallables.set(b.name, {
          target: b.target,
          name: info?.name ?? b.name,
          modId: targetMod.id,
          modPath: targetMod.path,
        });
      }
    }
  }

  const functions: PythonFunctionSummary[] = [];
  const internalEdges = new Map<string, { from: string; to: string; count: number }>();

  for (let i = 0; i < lines.length; i++) {
    const header = lines[i];
    if (header?.indent !== 0) continue;
    const fnMatch = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/.exec(header.code);
    if (!fnMatch?.[1]) continue;
    const fnName = fnMatch[1];
    const fnId = symbolId(mod.id, fnName);
    const params = (fnMatch[2] ?? "")
      .split(",")
      .map((p) => p.split(":")[0]?.split("=")[0]?.trim() ?? "")
      .filter((p) => p && p !== "self" && p !== "cls");

    // Collect indented body lines belonging to this function.
    const bodyLines: LineInfo[] = [];
    let bodyEnd = header.end;
    let j = i + 1;
    while (j < lines.length) {
      const cur = lines[j];
      if (!cur) break;
      if (cur.code && cur.indent <= header.indent) break;
      if (cur.code) {
        bodyLines.push(cur);
        bodyEnd = cur.end;
      }
      j++;
    }

    const nodes: LogicNode[] = [];
    const edges: LogicEdge[] = [];
    const startRange: SourceRange = {
      start: header.start,
      end: Math.max(header.start + 1, Math.min(sourceText.length, header.end)),
    };
    const startNodeId = "n0";
    nodes.push({
      id: startNodeId,
      stepId: startNodeId,
      kind: "start",
      label: `${fnName}(${params.join(", ")})`,
      symbol: fnId,
      range: startRange,
      guards: [],
      inputs: [],
      lane: 0,
    });

    const fnCalls = new Map<
      string,
      { target: string; name: string; moduleId: string; modulePath: string }
    >();
    const externalCalls = new Set<string>();
    let prevId: string | null = startNodeId;
    let pendingDecision: { id: string; indent: number; yesUsed: boolean } | null = null;
    let branches = 0;
    let returns = 0;
    let throws = 0;

    for (const bl of bodyLines.slice(0, 60)) {
      const code = bl.code;
      const range: SourceRange = {
        start: bl.start,
        end: Math.max(bl.start + 1, Math.min(sourceText.length, bl.end)),
      };
      const nodeId = `n${nodes.length}`;

      let kind: LogicNode["kind"] = "action";
      let label = code.slice(0, 64);
      let target: string | undefined;
      let edgeKind: LogicEdge["kind"] = "next";
      let edgeLabel: string | undefined;

      if (pendingDecision && bl.indent <= pendingDecision.indent) {
        prevId = pendingDecision.id;
        edgeKind = "branch";
        edgeLabel = code.startsWith("except") ? "Catch" : "No";
        pendingDecision = null;
      } else if (pendingDecision && !pendingDecision.yesUsed) {
        prevId = pendingDecision.id;
        edgeKind = "branch";
        edgeLabel = "Yes";
        pendingDecision.yesUsed = true;
      }

      if (/^(if|elif)\s+(.+):$/.test(code)) {
        kind = "decision";
        label = code
          .replace(/^(if|elif)\s+/, "")
          .replace(/:$/, "")
          .trim();
        branches++;
        pendingDecision = { id: nodeId, indent: bl.indent, yesUsed: false };
      } else if (/^(for|while)\s+(.+):$/.test(code)) {
        kind = "decision";
        label = code.replace(/:$/, "").trim();
        branches++;
        pendingDecision = { id: nodeId, indent: bl.indent, yesUsed: false };
      } else if (/^try\s*:$/.test(code)) {
        kind = "decision";
        label = "try block";
        branches++;
        pendingDecision = { id: nodeId, indent: bl.indent, yesUsed: false };
      } else if (/^except\b/.test(code)) {
        kind = "action";
        label = code.replace(/:$/, "").trim();
        edgeKind = "catch";
        edgeLabel = "Catch";
      } else if (/^else\s*:$/.test(code)) {
        continue;
      } else if (/^return\b/.test(code)) {
        kind = "return";
        label = code.slice(0, 64);
        returns++;
      } else if (/^raise\b/.test(code)) {
        kind = "throw";
        label = code.slice(0, 64);
        throws++;
      }

      // Detect calls inside this line.
      const callRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
      for (let cm = callRe.exec(code); cm !== null; cm = callRe.exec(code)) {
        const callee = cm[1];
        if (!callee || pyKeywords.has(callee)) continue;
        const hit = knownCallables.get(callee);
        if (hit && hit.target !== fnId) {
          fnCalls.set(hit.target, {
            target: hit.target,
            name: hit.name,
            moduleId: hit.modId,
            modulePath: hit.modPath,
          });
          if (hit.modId === mod.id) {
            const pair = `${fnId}\0${hit.target}`;
            const rec = internalEdges.get(pair) ?? { from: fnId, to: hit.target, count: 0 };
            rec.count++;
            internalEdges.set(pair, rec);
          }
          if (kind === "action") {
            kind = "call";
            target = hit.target;
            label = `${hit.name}()`;
          }
        } else if (!hit) {
          externalCalls.add(`${callee}()`);
          if (kind === "action") {
            kind = "external";
          }
        }
      }

      nodes.push({
        id: nodeId,
        stepId: nodeId,
        kind,
        label,
        symbol: fnId,
        range,
        guards: [],
        inputs: [],
        lane: 0,
        ...(target !== undefined ? { target } : {}),
      });
      if (prevId) {
        edges.push({
          from: prevId,
          to: nodeId,
          kind: edgeKind,
          ...(edgeLabel ? { label: edgeLabel } : {}),
        });
      }
      prevId = kind === "return" || kind === "throw" ? null : nodeId;
    }

    functions.push({
      id: fnId,
      name: fnName,
      range: {
        start: header.start,
        end: Math.max(header.start + 1, Math.min(sourceText.length, bodyEnd)),
      },
      params,
      summary: {
        steps: nodes.length,
        branches,
        calls: fnCalls.size,
        externalCalls: externalCalls.size,
        returns,
        throws,
      },
      calls: [...fnCalls.values()],
      externalCalls: [...externalCalls],
      diagram: { symbol: fnId, name: fnName, params, nodes, edges },
    });
  }

  return {
    repository: index.repository,
    revision: index.revision,
    analyzer: index.analyzer,
    moduleId: mod.id,
    path: mod.path,
    functions,
    internalEdges: [...internalEdges.values()],
  };
}
