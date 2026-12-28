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

function maskRustComments(source: string): string {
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
      let depth = 1;
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < source.length && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth++;
          chars[i] = " ";
          chars[i + 1] = " ";
          i += 2;
          continue;
        }
        if (source[i] === "*" && source[i + 1] === "/") {
          depth--;
          chars[i] = " ";
          chars[i + 1] = " ";
          i += 2;
          continue;
        }
        if (source[i] !== "\n") chars[i] = " ";
        i++;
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
    i++;
  }
  return chars.join("");
}

/** Extracts crate dependency names from Cargo.toml manifests. */
export function extractRustManifestDeps(files: ReadonlyMap<string, string>): readonly string[] {
  const deps = new Set<string>();
  for (const [path, text] of files) {
    if (!/(^|\/)Cargo\.toml$/i.test(path)) continue;
    let inDeps = false;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, "").trim();
      if (!line) continue;
      if (line.startsWith("[")) {
        inDeps = /^\[(?:workspace\.)?(?:dev-|build-)?dependencies(?:\.[^\]]+)?\]$/i.test(line);
        const single = /^\[(?:workspace\.)?dependencies\.([A-Za-z0-9_-]+)\]$/i.exec(line);
        if (single?.[1]) deps.add(single[1].toLowerCase());
        continue;
      }
      if (!inDeps) continue;
      const entry = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (entry?.[1]) deps.add(entry[1].toLowerCase());
    }
  }
  return [...deps].sort();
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
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return masked.length - 1;
}

interface ParsedRustDecl {
  readonly name: string;
  readonly kind: "function" | "struct" | "enum" | "trait";
  readonly exported: boolean;
  readonly range: SourceRange;
  readonly params: readonly string[];
  readonly bodyStart?: number;
  readonly bodyEnd?: number;
}

function parseRustDecls(source: string, masked: string): ParsedRustDecl[] {
  const decls: ParsedRustDecl[] = [];
  const fnRe =
    /^\s*(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/gm;
  let m = fnRe.exec(masked);
  while (m) {
    const name = m[2];
    if (name) {
      const afterSig = m.index + m[0].length;
      const braceIdx = masked.indexOf("{", afterSig);
      const semiIdx = masked.indexOf(";", afterSig);
      const hasBody = braceIdx >= 0 && (semiIdx === -1 || braceIdx < semiIdx);
      const endIdx = hasBody ? findBraceEnd(masked, braceIdx) + 1 : afterSig;
      const params = (m[3] ?? "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      decls.push({
        name,
        kind: "function",
        exported: !!m[1],
        range: { start: m.index, end: Math.min(source.length, endIdx) },
        params,
        ...(hasBody
          ? { bodyStart: braceIdx + 1, bodyEnd: Math.max(braceIdx + 1, endIdx - 1) }
          : {}),
      });
    }
    m = fnRe.exec(masked);
  }

  const itemRe = /^\s*(pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)\b/gm;
  let im = itemRe.exec(masked);
  while (im) {
    const kind = im[2];
    const name = im[3];
    if (name && (kind === "struct" || kind === "enum" || kind === "trait")) {
      decls.push({
        name,
        kind,
        exported: !!im[1],
        range: { start: im.index, end: im.index + im[0].length },
        params: [],
      });
    }
    im = itemRe.exec(masked);
  }

  return decls.sort((a, b) => a.range.start - b.range.start);
}

/**
 * Zero-dependency deterministic Rust static analyzer producing a canonical ProjectIndex.
 */
export function analyzeRustProject(
  repository: string,
  files: ReadonlyMap<string, string>,
  config = "Cargo.toml",
): ProjectIndex {
  const rsPaths = [...files.keys()].filter((p) => /\.rs$/i.test(p)).sort();
  const rsSet = new Set(rsPaths);
  const cargoPath = [...files.keys()].find((p) => /(^|\/)Cargo\.toml$/i.test(p));
  const cargoDir = cargoPath ? directoryOf(cargoPath) : ".";
  const crateSrcDir = rsPaths.some((p) =>
    p.startsWith(cargoDir === "." ? "src/" : `${cargoDir}/src/`),
  )
    ? cargoDir === "."
      ? "src"
      : `${cargoDir}/src`
    : cargoDir;

  const resolveModulePath = (baseDir: string, segments: readonly string[]): string | null => {
    for (let len = segments.length; len >= 1; len--) {
      const sub = segments.slice(0, len).join("/");
      const prefix = baseDir === "." ? sub : `${baseDir}/${sub}`;
      if (rsSet.has(`${prefix}.rs`)) return moduleId(repository, `${prefix}.rs`);
      if (rsSet.has(`${prefix}/mod.rs`)) return moduleId(repository, `${prefix}/mod.rs`);
    }
    return null;
  };

  const modules: IndexedModule[] = [];
  let revSeed = `rust:${repository}`;

  for (const path of rsPaths) {
    const source = files.get(path) ?? "";
    revSeed += `\0${path}:${source.length}:${fnv1aHex(source)}`;
    const masked = maskRustComments(source);
    const modId = moduleId(repository, path);
    const fileDir = directoryOf(path);
    const decls = parseRustDecls(source, masked);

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

    const dependencies: ModuleDependency[] = [];
    let depIdx = 0;

    // 1. `mod foo;` declarations (sibling foo.rs or foo/mod.rs)
    const modRe = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gm;
    let mm = modRe.exec(masked);
    while (mm) {
      const name = mm[1];
      if (name) {
        const target = resolveModulePath(fileDir, [name]);
        dependencies.push({
          id: `${modId}:dep:${depIdx++}`,
          specifier: `mod ${name}`,
          kind: mm[0].trimStart().startsWith("pub") ? "re-export" : "import",
          range: { start: mm.index, end: mm.index + mm[0].length },
          typeOnly: false,
          target,
          bindings: [],
        });
      }
      mm = modRe.exec(masked);
    }

    // 2. `use ...;` imports (crate::, super::, self::, and external crates)
    const useRe = /^\s*(pub(?:\([^)]*\))?\s+)?use\s+([^;]+);/gm;
    let um = useRe.exec(masked);
    while (um) {
      const isPub = !!um[1];
      const rawSpec = (um[2] ?? "").replace(/\s+/g, " ").trim();
      if (rawSpec) {
        const cleaned = rawSpec
          .replace(/\{[^}]*\}/g, "")
          .replace(/\s+as\s+\w+$/, "")
          .replace(/::$/, "");
        const segs = cleaned.split("::").filter(Boolean);
        let target: string | null = null;
        if (segs[0] === "crate") {
          target = resolveModulePath(crateSrcDir, segs.slice(1));
        } else if (segs[0] === "self") {
          target = resolveModulePath(fileDir, segs.slice(1));
        } else if (segs[0] === "super") {
          const parentDir = directoryOf(fileDir);
          target = resolveModulePath(parentDir, segs.slice(1));
        }
        if (target !== modId) {
          dependencies.push({
            id: `${modId}:dep:${depIdx++}`,
            specifier: rawSpec,
            kind: isPub ? "re-export" : "import",
            range: { start: um.index, end: um.index + um[0].length },
            typeOnly: false,
            target,
            bindings: [],
          });
        }
      }
      um = useRe.exec(masked);
    }

    modules.push({
      id: modId,
      path,
      config: cargoPath ?? config,
      length: source.length,
      symbols: [...symbolsByName.values()],
      exports,
      dependencies,
      references: [],
    });
  }

  return {
    schemaVersion: 2,
    scope: "rust-project",
    evidence: "static",
    repository,
    config: cargoPath ?? config,
    analyzer: "codemap-rust-static@1",
    revision: `sha256:rs-${fnv1aHex(revSeed)}`,
    modules,
  };
}

const rustKeywords = new Set([
  "if",
  "else",
  "match",
  "for",
  "while",
  "loop",
  "fn",
  "let",
  "mut",
  "return",
  "break",
  "continue",
  "Ok",
  "Err",
  "Some",
  "None",
  "vec",
  "format",
  "println",
  "panic",
  "assert",
  "unwrap",
  "expect",
]);

/**
 * Builds Level 3 File Internals and Level 4 Computer Logic Flowcharts for any Rust file.
 */
export function buildRustFileLogic(
  index: ProjectIndex,
  mod: IndexedModule,
  source: string,
): PythonFileLogic {
  const masked = maskRustComments(source);
  const decls = parseRustDecls(source, masked).filter(
    (d) => d.kind === "function" && d.bodyStart !== undefined,
  );
  const byId = new Map(index.modules.map((m) => [m.id, m]));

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
    for (const s of targetMod.symbols) {
      knownSymbols.set(s.name, {
        id: s.id,
        name: s.name,
        moduleId: targetMod.id,
        modulePath: targetMod.path,
      });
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

      const ifMatch = /^(?:}\s*else\s+)?if\s+(.+?)\s*\{?$/.exec(code);
      const matchExpr = /^match\s+(.+?)\s*\{?$/.exec(code);
      const loopMatch = /^(?:for|while|loop)\b(.*?)\s*\{?$/.exec(code);

      if (ifMatch || matchExpr || loopMatch) {
        branches++;
        const id = mkId();
        const condLabel = ifMatch?.[1]
          ? ifMatch[1].trim()
          : matchExpr?.[1]
            ? `match ${matchExpr[1].trim()}`
            : code.replace(/\s*\{$/, "");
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
        pendingBranchFrom = { id, label: loopMatch ? "Loop" : "Yes" };
        prevId = id;
        continue;
      }

      // Panic / explicit Err return
      if (/\bpanic!\s*\(/.test(code) || /^return\s+Err\s*\(/.test(code)) {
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

      // Return or Rust implicit Ok(...) tail expression
      if (/^return\b/.test(code) || /^Ok\s*\(/.test(code)) {
        returns++;
        const id = mkId();
        const branchDecision =
          pendingBranchFrom?.label === "Yes" ? pendingBranchFrom.id : undefined;
        const callRe = /\b([A-Za-z_][A-Za-z0-9_:]*)\s*\(/g;
        let cm = callRe.exec(code);
        while (cm) {
          const callee = cm[1]?.split("::").at(-1);
          if (callee && !rustKeywords.has(callee)) {
            const hit = knownSymbols.get(callee);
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
          label: /^return\b/.test(code) ? code : `return ${code}`,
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

      const callMatch = /\b([A-Za-z_][A-Za-z0-9_:.]*)\s*\(/.exec(code);
      const rawCallee = callMatch?.[1];
      const leafCallee = rawCallee?.split(/::|\./).at(-1);
      const known =
        leafCallee && !rustKeywords.has(leafCallee) ? knownSymbols.get(leafCallee) : undefined;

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
      } else if (
        rawCallee &&
        !rustKeywords.has(rawCallee) &&
        (rawCallee.includes("::") || rawCallee.includes("."))
      ) {
        externals.add(rawCallee);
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
