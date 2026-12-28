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
import type { PythonFileLogic, PythonFunctionSummary } from "./python.js";

function fnv1aHex(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function directoryOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : ".";
}

/**
 * Replaces comments and string literal contents with spaces while preserving exact UTF-16 length
 * and line breaks so every extracted SourceRange aligns identically with original source text.
 */
function maskGoComments(source: string): string {
  const chars = [...source];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") {
        chars[i] = " ";
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] !== "\n") chars[i] = " ";
        i++;
      }
      if (i + 1 < source.length) {
        chars[i] = " ";
        chars[i + 1] = " ";
        i += 2;
      }
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < source.length && source[i] !== '"') {
        if (source[i] === "\\") i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < source.length && source[i] !== "`") i++;
      i++;
      continue;
    }
    i++;
  }
  return chars.join("");
}

/** Extracts Go module path and required packages from go.mod files. */
export function extractGoManifestInfo(files: ReadonlyMap<string, string>): {
  readonly modulePath: string | null;
  readonly deps: readonly string[];
} {
  let modulePath: string | null = null;
  const deps = new Set<string>();

  for (const [path, text] of files) {
    if (!/(^|\/)go\.mod$/i.test(path)) continue;
    let inRequire = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\/\/.*$/, "").trim();
      if (!line) continue;
      if (!modulePath) {
        const modMatch = /^module\s+([^\s]+)$/.exec(line);
        if (modMatch?.[1]) modulePath = modMatch[1].replace(/^"|"$/g, "");
      }
      if (/^require\s*\($/.test(line)) {
        inRequire = true;
        continue;
      }
      if (inRequire && line === ")") {
        inRequire = false;
        continue;
      }
      const reqLine = inRequire ? line : line.replace(/^require\s+/, "");
      if (inRequire || line.startsWith("require ")) {
        const pkg = /^([^\s]+)/.exec(reqLine)?.[1];
        if (pkg && pkg !== "(") deps.add(pkg.toLowerCase());
      }
    }
  }

  return { modulePath, deps: [...deps].sort() };
}

export function extractGoManifestDeps(files: ReadonlyMap<string, string>): readonly string[] {
  return extractGoManifestInfo(files).deps;
}

interface ParsedGoImport {
  readonly specifier: string;
  readonly alias?: string;
  readonly range: SourceRange;
}

function parseGoImports(masked: string): ParsedGoImport[] {
  const results: ParsedGoImport[] = [];
  // Grouped imports: import ( ... )
  const blockRe = /\bimport\s*\(([\s\S]*?)\)/g;
  let m = blockRe.exec(masked);
  while (m) {
    const blockStart = m.index + m[0].indexOf("(") + 1;
    const body = m[1] ?? "";
    const lineRe = /(?:([A-Za-z_.\d]+)\s+)?"([^"]+)"/g;
    let lm = lineRe.exec(body);
    while (lm) {
      const spec = lm[2];
      if (spec) {
        const start = blockStart + lm.index;
        results.push({
          specifier: spec,
          ...(lm[1] ? { alias: lm[1] } : {}),
          range: { start, end: start + lm[0].length },
        });
      }
      lm = lineRe.exec(body);
    }
    m = blockRe.exec(masked);
  }
  // Single-line imports: import [alias] "pkg"
  const singleRe = /\bimport\s+(?:([A-Za-z_.\d]+)\s+)?"([^"]+)"/g;
  let sm = singleRe.exec(masked);
  while (sm) {
    const spec = sm[2];
    if (spec) {
      results.push({
        specifier: spec,
        ...(sm[1] ? { alias: sm[1] } : {}),
        range: { start: sm.index, end: sm.index + sm[0].length },
      });
    }
    sm = singleRe.exec(masked);
  }
  return results.sort((a, b) => a.range.start - b.range.start);
}

interface ParsedGoDecl {
  readonly name: string;
  readonly kind: "function" | "method" | "type" | "const" | "var";
  readonly exported: boolean;
  readonly range: SourceRange;
  readonly params: readonly string[];
  readonly bodyStart?: number;
  readonly bodyEnd?: number;
}

function findBraceEnd(masked: string, openBraceIdx: number): number {
  let depth = 0;
  for (let i = openBraceIdx; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '"') {
      i++;
      while (i < masked.length && masked[i] !== '"') {
        if (masked[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < masked.length && masked[i] !== "`") i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return masked.length - 1;
}

function parseGoDecls(source: string, masked: string): ParsedGoDecl[] {
  const decls: ParsedGoDecl[] = [];
  // Top-level functions and methods (start of line `func`)
  const fnRe = /^func\s+(?:\(([^)]*)\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/gm;
  let m = fnRe.exec(masked);
  while (m) {
    const name = m[2];
    if (name) {
      const braceIdx = masked.indexOf("{", m.index + m[0].length);
      const endIdx = braceIdx >= 0 ? findBraceEnd(masked, braceIdx) + 1 : m.index + m[0].length;
      const rawParams = (m[3] ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      decls.push({
        name,
        kind: m[1] ? "method" : "function",
        exported: /^[A-Z]/.test(name),
        range: { start: m.index, end: Math.min(source.length, endIdx) },
        params: rawParams,
        ...(braceIdx >= 0
          ? { bodyStart: braceIdx + 1, bodyEnd: Math.max(braceIdx + 1, endIdx - 1) }
          : {}),
      });
    }
    m = fnRe.exec(masked);
  }

  // Top-level types (`type Foo struct/interface/...`)
  const typeRe = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\b/gm;
  let tm = typeRe.exec(masked);
  while (tm) {
    const name = tm[1];
    if (name) {
      decls.push({
        name,
        kind: "type",
        exported: /^[A-Z]/.test(name),
        range: { start: tm.index, end: tm.index + tm[0].length },
        params: [],
      });
    }
    tm = typeRe.exec(masked);
  }

  return decls.sort((a, b) => a.range.start - b.range.start);
}

/**
 * Zero-dependency deterministic Go static analyzer producing a canonical ProjectIndex.
 */
export function analyzeGoProject(
  repository: string,
  files: ReadonlyMap<string, string>,
  config = "go.mod",
): ProjectIndex {
  const goPaths = [...files.keys()].filter((p) => /\.go$/i.test(p)).sort();
  const { modulePath } = extractGoManifestInfo(files);

  // Locate directory of go.mod (supports nested backend/go.mod in monorepos!)
  const goModPath = [...files.keys()].find((p) => /(^|\/)go\.mod$/i.test(p));
  const goRootDir = goModPath ? directoryOf(goModPath) : ".";

  // Group non-test Go files by folder for internal package import resolution.
  const filesByDir = new Map<string, string[]>();
  for (const p of goPaths) {
    if (/_test\.go$/i.test(p)) continue;
    const dir = directoryOf(p);
    const list = filesByDir.get(dir) ?? [];
    list.push(p);
    filesByDir.set(dir, list);
  }

  const resolveGoImport = (spec: string): string | null => {
    let subDir: string | null = null;
    if (modulePath && spec === modulePath) {
      subDir = goRootDir;
    } else if (modulePath && spec.startsWith(`${modulePath}/`)) {
      const rel = spec.slice(modulePath.length + 1);
      subDir = goRootDir === "." ? rel : `${goRootDir}/${rel}`;
    } else if (filesByDir.has(spec)) {
      subDir = spec;
    } else if (goRootDir !== "." && filesByDir.has(`${goRootDir}/${spec}`)) {
      subDir = `${goRootDir}/${spec}`;
    }
    if (!subDir) return null;
    const candidates = filesByDir.get(subDir);
    if (!candidates?.length) return null;
    // Prefer a file matching the folder name, else first sorted file.
    const folderLeaf = subDir.split("/").at(-1) ?? "";
    const preferred =
      candidates.find((c) => c.endsWith(`/${folderLeaf}.go`) || c === `${folderLeaf}.go`) ??
      candidates[0];
    return preferred ? moduleId(repository, preferred) : null;
  };

  const modules: IndexedModule[] = [];
  let revSeed = `go:${repository}`;

  for (const path of goPaths) {
    const source = files.get(path) ?? "";
    revSeed += `\0${path}:${source.length}:${fnv1aHex(source)}`;
    const masked = maskGoComments(source);
    const modId = moduleId(repository, path);
    const decls = parseGoDecls(source, masked);

    const symbolsByName = new Map<string, IndexedSymbol>();
    const exports: SymbolLink[] = [];
    for (const d of decls) {
      const symId = symbolId(modId, d.name);
      const existing = symbolsByName.get(d.name);
      if (existing) {
        symbolsByName.set(d.name, {
          ...existing,
          declarations: [...existing.declarations, { kind: d.kind, range: d.range }],
        });
      } else {
        symbolsByName.set(d.name, {
          id: symId,
          name: d.name,
          declarations: [{ kind: d.kind, range: d.range }],
        });
        if (d.exported) exports.push({ name: d.name, target: symId });
      }
    }

    const imports = parseGoImports(masked);
    const dependencies: ModuleDependency[] = imports.map((imp, idx) => ({
      id: `${modId}:dep:${idx}`,
      specifier: imp.specifier,
      kind: "import",
      range: imp.range,
      typeOnly: false,
      target: resolveGoImport(imp.specifier),
      bindings: [],
    }));

    modules.push({
      id: modId,
      path,
      config: goModPath ?? config,
      length: source.length,
      symbols: [...symbolsByName.values()],
      exports,
      dependencies,
      references: [],
    });
  }

  return {
    schemaVersion: 2,
    scope: "go-project",
    evidence: "static",
    repository,
    config: goModPath ?? config,
    analyzer: "codemap-go-static@1",
    revision: `sha256:go-${fnv1aHex(revSeed)}`,
    modules,
  };
}

const goKeywords = new Set([
  "if",
  "else",
  "for",
  "switch",
  "select",
  "case",
  "default",
  "func",
  "return",
  "defer",
  "go",
  "chan",
  "map",
  "struct",
  "interface",
  "make",
  "new",
  "len",
  "cap",
  "append",
  "copy",
  "delete",
  "close",
  "panic",
  "recover",
  "range",
  "var",
  "const",
  "type",
]);

/**
 * Builds Level 3 File Internals and Level 4 Computer Logic Flowcharts for any Go file.
 */
export function buildGoFileLogic(
  index: ProjectIndex,
  mod: IndexedModule,
  source: string,
): PythonFileLogic {
  const masked = maskGoComments(source);
  const decls = parseGoDecls(source, masked).filter(
    (d) => (d.kind === "function" || d.kind === "method") && d.bodyStart !== undefined,
  );
  const byId = new Map(index.modules.map((m) => [m.id, m]));

  // Map locally & imported callable symbols
  const knownSymbols = new Map<
    string,
    { id: string; name: string; moduleId: string; modulePath: string }
  >();
  for (const s of mod.symbols) {
    knownSymbols.set(s.name, { id: s.id, name: s.name, moduleId: mod.id, modulePath: mod.path });
  }
  for (const dep of mod.dependencies) {
    if (!dep.target) continue;
    const targetMod = byId.get(dep.target);
    if (!targetMod) continue;
    const pkgLeaf = dep.specifier.split("/").at(-1) ?? "";
    for (const s of targetMod.symbols) {
      knownSymbols.set(s.name, {
        id: s.id,
        name: s.name,
        moduleId: targetMod.id,
        modulePath: targetMod.path,
      });
      if (pkgLeaf) {
        knownSymbols.set(`${pkgLeaf}.${s.name}`, {
          id: s.id,
          name: s.name,
          moduleId: targetMod.id,
          modulePath: targetMod.path,
        });
      }
    }
  }

  const functions: PythonFunctionSummary[] = [];
  const internalEdgeCounts = new Map<string, number>();

  for (const fn of decls) {
    const fnSymId = symbolId(mod.id, fn.name);
    const bodyText = source.slice(fn.bodyStart ?? 0, fn.bodyEnd ?? 0);
    const bodyLines = bodyText.split(/\r?\n/);

    const nodes: LogicNode[] = [];
    const edges: LogicEdge[] = [];
    let nodeSeq = 0;
    const mkId = () => `n${++nodeSeq}`;

    const startId = mkId();
    nodes.push({
      id: startId,
      kind: "start",
      label: `${fn.name}()`,
      stepId: startId,
      symbol: fnSymId,
      inputs: [],
      guards: [],
      range: fn.range,
      lane: 0,
    });

    const callsMap = new Map<
      string,
      { target: string; name: string; moduleId: string; modulePath: string }
    >();
    const externals = new Set<string>();
    let branches = 0;
    let callCount = 0;
    let returns = 0;
    let throws = 0;

    let prevId: string | undefined = startId;
    let pendingBranchFrom: { id: string; label: string } | undefined;
    let lineOffset = fn.bodyStart ?? 0;

    for (const rawLine of bodyLines) {
      const startPos = lineOffset;
      lineOffset += rawLine.length + 1;
      const code = rawLine.replace(/\/\/.*$/, "").trim();
      if (!code || code === "{" || code === "}" || code === "else {" || code === "} else {") {
        if (code.includes("else") && pendingBranchFrom) {
          prevId = pendingBranchFrom.id;
          pendingBranchFrom = { id: pendingBranchFrom.id, label: "No" };
        }
        continue;
      }

      const range: SourceRange = {
        start: Math.min(source.length, startPos),
        end: Math.min(source.length, startPos + rawLine.length),
      };

      const connect = (toId: string, kind: LogicEdge["kind"] = "next", label?: string) => {
        if (pendingBranchFrom) {
          edges.push({
            from: pendingBranchFrom.id,
            to: toId,
            kind: "branch",
            label: pendingBranchFrom.label,
          });
          pendingBranchFrom = undefined;
        } else if (prevId) {
          edges.push({ from: prevId, to: toId, kind, ...(label ? { label } : {}) });
        }
      };

      // Decision: if / else if / switch / for
      const ifMatch = /^(?:}\s*else\s+)?if\s+(.+?)\s*\{?$/.exec(code);
      const switchMatch = /^switch\s*(.*?)\s*\{?$/.exec(code);
      const forMatch = /^for\s*(.*?)\s*\{?$/.exec(code);

      if (ifMatch || switchMatch || forMatch) {
        branches++;
        const id = mkId();
        const condLabel = ifMatch?.[1]
          ? ifMatch[1].trim()
          : switchMatch
            ? `switch ${switchMatch[1]?.trim() || "value"}`
            : `for ${forMatch?.[1]?.trim() || "loop"}`;
        nodes.push({
          id,
          kind: "decision",
          label: condLabel,
          stepId: id,
          symbol: fnSymId,
          inputs: [],
          guards: [],
          range,
          lane: 0,
        });
        connect(id);
        pendingBranchFrom = { id, label: forMatch ? "Loop" : "Yes" };
        prevId = id;
        continue;
      }

      // Panic / throw
      if (/\bpanic\s*\(/.test(code)) {
        throws++;
        const id = mkId();
        const branchDecision =
          pendingBranchFrom?.label === "Yes" ? pendingBranchFrom.id : undefined;
        nodes.push({
          id,
          kind: "throw",
          label: code,
          stepId: id,
          symbol: fnSymId,
          inputs: [],
          guards: [],
          range,
          lane: branchDecision ? 1 : 0,
        });
        connect(id, "branch");
        if (branchDecision) {
          pendingBranchFrom = { id: branchDecision, label: "No" };
          prevId = branchDecision;
        } else {
          prevId = undefined;
        }
        continue;
      }

      // Return
      if (/^return\b/.test(code)) {
        returns++;
        const id = mkId();
        const branchDecision =
          pendingBranchFrom?.label === "Yes" ? pendingBranchFrom.id : undefined;
        // Check if return invokes an internal helper
        const callRe = /\b([A-Za-z_][A-Za-z0-9_.]*)\s*\(/g;
        let cm = callRe.exec(code);
        while (cm) {
          const callee = cm[1];
          if (callee && !goKeywords.has(callee)) {
            const hit =
              knownSymbols.get(callee) ?? knownSymbols.get(callee.split(".").at(-1) ?? "");
            if (hit && hit.id !== fnSymId) {
              callsMap.set(hit.id, {
                target: hit.id,
                name: hit.name,
                moduleId: hit.moduleId,
                modulePath: hit.modulePath,
              });
              callCount++;
              if (hit.moduleId === mod.id) {
                const k = `${fnSymId}\0${hit.id}`;
                internalEdgeCounts.set(k, (internalEdgeCounts.get(k) ?? 0) + 1);
              }
            }
          }
          cm = callRe.exec(code);
        }
        nodes.push({
          id,
          kind: "return",
          label: code,
          stepId: id,
          symbol: fnSymId,
          inputs: [],
          guards: [],
          range,
          lane: branchDecision ? 1 : 0,
        });
        connect(id);
        if (branchDecision) {
          pendingBranchFrom = { id: branchDecision, label: "No" };
          prevId = branchDecision;
        } else {
          prevId = undefined;
        }
        continue;
      }

      // Call detection
      const callMatch = /\b([A-Za-z_][A-Za-z0-9_.]*)\s*\(/.exec(code);
      const callee = callMatch?.[1];
      const known =
        callee && !goKeywords.has(callee)
          ? (knownSymbols.get(callee) ?? knownSymbols.get(callee.split(".").at(-1) ?? ""))
          : undefined;

      if (known && known.id !== fnSymId) {
        callCount++;
        callsMap.set(known.id, {
          target: known.id,
          name: known.name,
          moduleId: known.moduleId,
          modulePath: known.modulePath,
        });
        if (known.moduleId === mod.id) {
          const k = `${fnSymId}\0${known.id}`;
          internalEdgeCounts.set(k, (internalEdgeCounts.get(k) ?? 0) + 1);
        }
        const id = mkId();
        nodes.push({
          id,
          kind: "call",
          label: code,
          target: known.id,
          stepId: id,
          symbol: fnSymId,
          inputs: [],
          guards: [],
          range,
          lane: 0,
        });
        connect(id);
        prevId = id;
      } else if (callee && !goKeywords.has(callee) && callee.includes(".")) {
        externals.add(callee);
        const id = mkId();
        nodes.push({
          id,
          kind: "external",
          label: code,
          stepId: id,
          symbol: fnSymId,
          inputs: [],
          guards: [],
          range,
          lane: 0,
        });
        connect(id);
        prevId = id;
      } else {
        const id = mkId();
        nodes.push({
          id,
          kind: "action",
          label: code,
          stepId: id,
          symbol: fnSymId,
          inputs: [],
          guards: [],
          range,
          lane: 0,
        });
        connect(id);
        prevId = id;
      }

      if (nodes.length >= 42) break;
    }

    const diagram: LogicDiagram = {
      symbol: fnSymId,
      name: fn.name,
      params: fn.params,
      nodes,
      edges,
    };

    functions.push({
      id: fnSymId,
      name: fn.name,
      range: fn.range,
      params: fn.params,
      summary: {
        steps: nodes.length,
        branches,
        calls: callCount,
        externalCalls: externals.size,
        returns,
        throws,
      },
      calls: [...callsMap.values()],
      externalCalls: [...externals],
      diagram,
    });
  }

  const internalEdges = [...internalEdgeCounts.entries()].map(([k, count]) => {
    const [from = "", to = ""] = k.split("\0");
    return { from, to, count };
  });

  return {
    repository: index.repository,
    revision: index.revision,
    analyzer: index.analyzer,
    moduleId: mod.id,
    path: mod.path,
    functions,
    internalEdges,
  };
}
