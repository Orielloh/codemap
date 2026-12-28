import type { Diagnostics } from "./diagnostics.js";
import { directoryOf } from "./folders.js";
import { detectFrameworks, type FrameworkContext } from "./frameworks.js";
import { type ArchitectureIntent, groupKeyOf } from "./intent.js";
import type { IndexedModule, ProjectIndex } from "./project.js";
import type { FunctionTrace } from "./trace.js";

export interface FeatureStage {
  readonly order: number;
  readonly symbolId: string;
  readonly symbolName: string;
  readonly moduleId: string;
  readonly modulePath: string;
  readonly group: string;
  readonly role: "entry" | "orchestrator" | "collaborator" | "leaf";
  readonly calls: readonly string[];
  readonly branches: number;
  readonly returns: number;
  readonly throws: number;
  readonly narrative: string;
}

export interface FeatureEdge {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly crossGroup: boolean;
}

export interface FeatureMap {
  readonly repository: string;
  readonly revision: string;
  readonly analyzer: string;
  readonly evidence: "static";
  readonly title: string;
  readonly entry: string;
  readonly truncated: boolean;
  readonly gaps: number;
  readonly summary: string;
  readonly groups: readonly string[];
  readonly stages: readonly FeatureStage[];
  readonly edges: readonly FeatureEdge[];
}

function moduleOf(symbolId: string) {
  const hash = symbolId.indexOf("#");
  return hash >= 0 ? symbolId.slice(0, hash) : symbolId;
}

function basename(path: string) {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

/**
 * Builds an eagle-eye architectural Feature Map from a forward trace and architecture intent:
 * ordered stages from entry -> orchestrators -> collaborators -> leaves, cross-group flow edges,
 * and plain-English guided narration for each step.
 */
export function buildFeatureMap(
  index: ProjectIndex,
  trace: FunctionTrace,
  intent: ArchitectureIntent,
  title?: string,
): FeatureMap {
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const symbolNames = new Map<string, string>();
  for (const mod of index.modules) {
    for (const sym of mod.symbols) symbolNames.set(sym.id, sym.name);
  }

  const order: string[] = [];
  const seen = new Set<string>();
  const outgoing = new Map<string, Map<string, number>>();
  const stats = new Map<string, { branches: number; returns: number; throws: number }>();

  let gaps = 0;
  for (const step of trace.steps) {
    if (!seen.has(step.symbol)) {
      seen.add(step.symbol);
      order.push(step.symbol);
    }
    const stat = stats.get(step.symbol) ?? { branches: 0, returns: 0, throws: 0 };
    if (step.kind === "decision") stat.branches++;
    else if (step.kind === "return") stat.returns++;
    else if (step.kind === "throw") stat.throws++;
    stats.set(step.symbol, stat);

    if (step.kind === "unresolved" || step.kind === "boundary") gaps++;
    if (step.kind === "call") {
      if (!seen.has(step.target)) {
        seen.add(step.target);
        order.push(step.target);
      }
      if (step.target !== step.symbol) {
        const targets = outgoing.get(step.symbol) ?? new Map<string, number>();
        targets.set(step.target, (targets.get(step.target) ?? 0) + 1);
        outgoing.set(step.symbol, targets);
      }
    }
  }

  const groups = new Set<string>();
  const stages: FeatureStage[] = order.map((symId, idx) => {
    const modId = moduleOf(symId);
    const mod = byId.get(modId);
    const modPath = mod?.path ?? modId;
    const group = mod ? groupKeyOf(mod) : ".";
    groups.add(group);
    const symName = symbolNames.get(symId) ?? symId.slice(symId.indexOf("#") + 1);
    const calls = [...(outgoing.get(symId)?.keys() ?? [])];
    const stat = stats.get(symId) ?? { branches: 0, returns: 0, throws: 0 };
    const role: FeatureStage["role"] =
      idx === 0
        ? "entry"
        : calls.length >= 2
          ? "orchestrator"
          : calls.length === 1
            ? "collaborator"
            : "leaf";

    const calleeNames = calls
      .slice(0, 3)
      .map((id) => `${symbolNames.get(id) ?? id.slice(id.indexOf("#") + 1)}()`);
    const modIntent = intent.modules[modId];
    let narrative: string;
    if (idx === 0) {
      narrative = calleeNames.length
        ? `Starts at ${symName}() in ${basename(modPath)} and delegates to ${calleeNames.join(", ")}.`
        : `Starts and completes in ${symName}() (${basename(modPath)}).`;
    } else if (calleeNames.length) {
      narrative = `${symName}() in ${basename(modPath)} handles ${stat.branches ? `${stat.branches} decision${stat.branches === 1 ? "" : "s"} and ` : ""}calls ${calleeNames.join(", ")}.`;
    } else {
      narrative = `${symName}() in ${basename(modPath)} completes this branch${stat.throws ? " (can throw)" : ""}${modIntent ? ` · ${modIntent.roleLabel}` : ""}.`;
    }

    return {
      order: idx + 1,
      symbolId: symId,
      symbolName: symName,
      moduleId: modId,
      modulePath: modPath,
      group,
      role,
      calls,
      branches: stat.branches,
      returns: stat.returns,
      throws: stat.throws,
      narrative,
    };
  });

  const stageGroup = new Map(stages.map((s) => [s.symbolId, s.group]));
  const edges: FeatureEdge[] = [];
  for (const [from, targets] of outgoing) {
    for (const [to, count] of targets) {
      edges.push({
        from,
        to,
        count,
        crossGroup: stageGroup.get(from) !== stageGroup.get(to),
      });
    }
  }

  const entryName = symbolNames.get(trace.entry) ?? trace.entry;
  const featureTitle = title?.trim() || `${entryName}() flow`;
  const uniqueModules = new Set(stages.map((s) => s.moduleId)).size;
  const summary = `Spans ${stages.length} ${stages.length === 1 ? "function" : "functions"} across ${uniqueModules} ${uniqueModules === 1 ? "file" : "files"} in ${groups.size} ${groups.size === 1 ? "package" : "packages"}${trace.truncated ? " (partial)" : ""}.`;

  return {
    repository: trace.repository,
    revision: trace.revision,
    analyzer: trace.analyzer,
    evidence: "static",
    title: featureTitle,
    entry: trace.entry,
    truncated: trace.truncated,
    gaps,
    summary,
    groups: [...groups],
    stages,
    edges,
  };
}

export type FeatureCategory = "surface" | "workflow" | "capability";

export interface PlatformFeature {
  readonly id: string;
  readonly title: string;
  readonly category: FeatureCategory;
  readonly moduleId: string;
  readonly filePath: string;
  readonly folder: string;
  readonly group: string;
  readonly entrySymbol?: string;
  readonly upstreamCount: number;
  readonly folderCount: number;
  readonly summary: string;
}

export interface FeatureEvolutionModule {
  readonly order: number;
  readonly layer: number;
  readonly stage: "foundation" | "evolution" | "final";
  readonly moduleId: string;
  readonly path: string;
  readonly folder: string;
  readonly group: string;
  readonly roleLabel: string;
  readonly primarySymbols: readonly string[];
  readonly importedFrom: readonly string[];
  readonly providesTo: readonly string[];
  readonly narrative: string;
}

export interface FeatureEvolutionEdge {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly kind: "import" | "re-export" | "mixed";
  readonly crossFolder: boolean;
}

export interface FeatureEvolutionFolder {
  readonly path: string;
  readonly name: string;
  readonly moduleCount: number;
  readonly minLayer: number;
  readonly maxLayer: number;
  readonly isFinalFolder: boolean;
}

export interface FeatureEvolution {
  readonly repository: string;
  readonly revision: string;
  readonly analyzer: string;
  readonly evidence: "static";
  readonly title: string;
  readonly rootModuleId: string;
  readonly rootPath: string;
  readonly maxLayer: number;
  readonly truncated: boolean;
  readonly summary: string;
  readonly folders: readonly FeatureEvolutionFolder[];
  readonly modules: readonly FeatureEvolutionModule[];
  readonly edges: readonly FeatureEvolutionEdge[];
}

const acronyms = new Set([
  "mcp",
  "cli",
  "api",
  "ui",
  "ux",
  "sql",
  "http",
  "url",
  "id",
  "air",
  "ast",
  "ts",
]);

function humanizeSegment(raw: string): string {
  const cleaned = raw.replace(/\.(tsx?|jsx?|mjs|cjs)$/i, "");
  const parts = cleaned
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[-_.\s]+/)
    .filter(Boolean);
  if (!parts.length) return raw;
  return parts
    .map((part) => {
      const lower = part.toLowerCase();
      if (acronyms.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

function humanFeatureTitle(mod: IndexedModule, groupName: string): string {
  const base = basename(mod.path).replace(/\.(tsx?|jsx?)$/i, "");
  if (/^index$/i.test(base)) {
    return `${humanizeSegment(groupName)} Main`;
  }
  if (/^mcp$/i.test(base)) return "MCP Server";
  if (/^canvas$/i.test(base)) return "Canvas Server";
  return humanizeSegment(base);
}

function pluralCount(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function collectUpstreamClosure(
  byId: ReadonlyMap<string, IndexedModule>,
  rootId: string,
  limit: number,
): { ids: Set<string>; truncated: boolean } {
  const ids = new Set<string>([rootId]);
  const queue: string[] = [rootId];
  let truncated = false;
  for (let i = 0; i < queue.length; i++) {
    const curId = queue[i];
    if (!curId) continue;
    const mod = byId.get(curId);
    if (!mod) continue;
    for (const dep of mod.dependencies) {
      if (!dep.target || !byId.has(dep.target) || ids.has(dep.target)) continue;
      if (ids.size >= limit) {
        truncated = true;
        continue;
      }
      ids.add(dep.target);
      queue.push(dep.target);
    }
  }
  return { ids, truncated };
}

export const featureEvolutionLimit = 80;

/**
 * Automatically discovers a complete directory of platform features across any
 * TypeScript repository (app surfaces, entry points, declared workflows, and
 * core package capabilities) ordered so users can pick any feature and inspect
 * its left-to-right cumulative build-up.
 */
export function discoverPlatformFeatures(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  report?: Diagnostics,
  frameworks?: FrameworkContext,
): readonly PlatformFeature[] {
  const fw = frameworks ?? detectFrameworks(index);
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const features: PlatformFeature[] = [];
  const seenKeys = new Set<string>();

  const summarize = (mod: IndexedModule) => {
    const { ids } = collectUpstreamClosure(byId, mod.id, Number.POSITIVE_INFINITY);
    const folders = new Set<string>();
    for (const id of ids) {
      const m = byId.get(id);
      if (m) folders.add(directoryOf(m.path));
    }
    const upstreamCount = Math.max(0, ids.size - 1);
    const folderCount = folders.size;
    return {
      upstreamCount,
      folderCount,
      summary:
        upstreamCount > 0
          ? `Built from ${pluralCount(upstreamCount, "module")} across ${pluralCount(folderCount, "folder")} → lands in ${basename(mod.path)}`
          : `Standalone module (${basename(mod.path)})`,
    };
  };

  // Identify modules directly orchestrated by app entry points (UI views, panels, tools, routes).
  const appOrchestrated = new Set<string>();
  for (const mod of index.modules) {
    const info = intent.modules[mod.id];
    if (info?.role === "entry-point") {
      for (const dep of mod.dependencies) {
        if (dep.target && byId.has(dep.target)) appOrchestrated.add(dep.target);
      }
    }
  }

  const featurePathHint = /(^|\/)(features?|pages?|views?|screens?|routes?|commands?|panels?)\//i;

  const pushFeature = (
    category: FeatureCategory,
    mod: IndexedModule,
    title: string,
    entrySymbol?: string,
  ) => {
    const key = entrySymbol ? `wf:${entrySymbol}` : `mod:${mod.id}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    const group = groupKeyOf(mod);
    const stats = summarize(mod);
    features.push({
      id: key,
      title,
      category,
      moduleId: mod.id,
      filePath: mod.path,
      folder: directoryOf(mod.path),
      group,
      ...(entrySymbol ? { entrySymbol } : {}),
      ...stats,
    });
  };

  // 1. User-facing platform surfaces: framework-detected pages/routes/controllers + app entry points.
  const surfaceCandidates: { mod: IndexedModule; priority: number; titleOverride?: string }[] = [];
  for (const mod of index.modules) {
    const info = intent.modules[mod.id];
    if (!info || info.role === "test" || info.role === "benchmark") continue;
    const fwHint = fw.moduleHints[mod.id];
    if (fwHint?.featureSurface) {
      surfaceCandidates.push({
        mod,
        priority: 120 + info.fanOut * 2,
        ...(fwHint.featureTitle ? { titleOverride: fwHint.featureTitle } : {}),
      });
      continue;
    }
    const isApp = info.group.startsWith("apps/") || featurePathHint.test(mod.path);
    if (!isApp) continue;
    if (info.role === "entry-point") {
      surfaceCandidates.push({ mod, priority: 100 + info.fanOut });
    } else if (
      (appOrchestrated.has(mod.id) || featurePathHint.test(mod.path)) &&
      info.fanOut >= 2
    ) {
      surfaceCandidates.push({ mod, priority: 60 + info.fanOut * 2 });
    }
  }
  surfaceCandidates.sort((a, b) => b.priority - a.priority || a.mod.path.localeCompare(b.mod.path));
  for (const { mod, titleOverride } of surfaceCandidates) {
    const group = groupKeyOf(mod);
    const groupName = group === "." ? index.repository : basename(group);
    pushFeature("surface", mod, titleOverride ?? humanFeatureTitle(mod, groupName));
  }

  // 2. Declared workflows (when .codemap/architecture.json defines explicit user journeys).
  if (report) {
    for (const wf of report.workflows) {
      if (!wf.entry) continue;
      const modId = moduleOf(wf.entry);
      const mod = byId.get(modId);
      if (!mod) continue;
      pushFeature("workflow", mod, wf.name, wf.entry);
    }
  }

  // 3. Core capabilities (package main exports & major domain engines).
  const capabilityCandidates: { mod: IndexedModule; priority: number }[] = [];
  for (const mod of index.modules) {
    const info = intent.modules[mod.id];
    if (!info || info.role === "test" || info.role === "benchmark") continue;
    if (seenKeys.has(`mod:${mod.id}`)) continue;
    if (info.role === "main-export" || (info.fanOut >= 2 && info.fanIn >= 1)) {
      capabilityCandidates.push({
        mod,
        priority: (info.role === "main-export" ? 90 : 40) + info.importance,
      });
    }
  }
  capabilityCandidates.sort(
    (a, b) => b.priority - a.priority || a.mod.path.localeCompare(b.mod.path),
  );
  for (const { mod } of capabilityCandidates.slice(0, 16)) {
    const group = groupKeyOf(mod);
    const groupName = group === "." ? index.repository : basename(group);
    pushFeature("capability", mod, humanFeatureTitle(mod, groupName));
  }

  return features;
}

/**
 * Builds an isolated, strict left-to-right cumulative Feature Evolution map:
 * - Far Left (layer 0): raw foundational modules where imports originate.
 * - Middle Layers: modules that combine upstream foundations as the feature evolves.
 * - Far Right (maxLayer): the culminating Feature Module where all cumulative logic converges.
 */
export function buildFeatureEvolution(
  index: ProjectIndex,
  rootModuleId: string,
  intent: ArchitectureIntent,
  title?: string,
): FeatureEvolution {
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const root = byId.get(rootModuleId);
  if (!root) {
    throw new Error(`Unknown feature root module: ${rootModuleId}`);
  }

  const { ids: included, truncated } = collectUpstreamClosure(
    byId,
    rootModuleId,
    featureEvolutionLimit,
  );

  // Build directional supply graph (provider -> importer) restricted strictly to this feature.
  const providersOf = new Map<string, Set<string>>();
  const consumersOf = new Map<string, Set<string>>();
  const edgeMap = new Map<
    string,
    { from: string; to: string; imports: number; reExports: number }
  >();

  for (const id of included) {
    providersOf.set(id, new Set());
    consumersOf.set(id, new Set());
  }

  for (const id of included) {
    const mod = byId.get(id);
    if (!mod) continue;
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === id || !included.has(dep.target)) continue;
      // Ignore any cyclic back-edge where the final root supplies an upstream dependency
      // during layering, while still tracking the dependency edge transparently if non-root.
      providersOf.get(id)?.add(dep.target);
      consumersOf.get(dep.target)?.add(id);
      const pair = `${dep.target}\0${id}`;
      const rec = edgeMap.get(pair) ?? { from: dep.target, to: id, imports: 0, reExports: 0 };
      if (dep.kind === "re-export") rec.reExports++;
      else rec.imports++;
      edgeMap.set(pair, rec);
    }
  }

  // Strict left-to-right longest-path topological layering from foundations (0) -> final root (maxLayer).
  const nonRoot = [...included].filter((id) => id !== rootModuleId);
  const inDeg = new Map<string, number>();
  for (const id of nonRoot) {
    const ups = [...(providersOf.get(id) ?? [])].filter((p) => p !== rootModuleId);
    inDeg.set(id, ups.length);
  }

  const layerOf = new Map<string, number>();
  const queue = nonRoot.filter((id) => (inDeg.get(id) ?? 0) === 0).sort();
  for (const id of queue) layerOf.set(id, 0);

  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    if (!cur) continue;
    const curLayer = layerOf.get(cur) ?? 0;
    for (const next of consumersOf.get(cur) ?? []) {
      if (next === rootModuleId) continue;
      layerOf.set(next, Math.max(layerOf.get(next) ?? 0, curLayer + 1));
      const rem = (inDeg.get(next) ?? 1) - 1;
      inDeg.set(next, rem);
      if (rem <= 0) queue.push(next);
    }
  }

  // Resolve any modules involved in an internal cycle deterministically.
  let maxNonRoot = nonRoot.length ? Math.max(0, ...layerOf.values()) : -1;
  for (const id of nonRoot.sort()) {
    if (!layerOf.has(id)) {
      const upstreamLayers = [...(providersOf.get(id) ?? [])]
        .filter((p) => layerOf.has(p))
        .map((p) => layerOf.get(p) ?? 0);
      const placed = upstreamLayers.length ? Math.max(...upstreamLayers) + 1 : maxNonRoot + 1;
      layerOf.set(id, placed);
      maxNonRoot = Math.max(maxNonRoot, placed);
    }
  }

  const maxLayer = nonRoot.length ? maxNonRoot + 1 : 0;
  layerOf.set(rootModuleId, maxLayer);

  const rootFolder = directoryOf(root.path);
  const folderStats = new Map<string, { count: number; minLayer: number; maxLayer: number }>();
  for (const id of included) {
    const mod = byId.get(id);
    if (!mod) continue;
    const folder = directoryOf(mod.path);
    const layer = layerOf.get(id) ?? 0;
    const stat = folderStats.get(folder) ?? { count: 0, minLayer: layer, maxLayer: layer };
    stat.count++;
    stat.minLayer = Math.min(stat.minLayer, layer);
    stat.maxLayer = Math.max(stat.maxLayer, layer);
    folderStats.set(folder, stat);
  }

  const folders: FeatureEvolutionFolder[] = [...folderStats.entries()]
    .map(([path, stat]) => ({
      path,
      name: path === "." ? index.repository : basename(path),
      moduleCount: stat.count,
      minLayer: stat.minLayer,
      maxLayer: stat.maxLayer,
      isFinalFolder: path === rootFolder,
    }))
    .sort(
      (a, b) =>
        Number(a.isFinalFolder) - Number(b.isFinalFolder) ||
        a.minLayer - b.minLayer ||
        a.path.localeCompare(b.path),
    );

  const folderRank = new Map(folders.map((f, idx) => [f.path, idx]));
  const rootGroup = groupKeyOf(root);
  const rootGroupName = rootGroup === "." ? index.repository : basename(rootGroup);
  const featureTitle = title?.trim() || humanFeatureTitle(root, rootGroupName);

  const orderedIds = [...included].sort((a, b) => {
    const la = layerOf.get(a) ?? 0;
    const lb = layerOf.get(b) ?? 0;
    if (la !== lb) return la - lb;
    const fa = folderRank.get(directoryOf(byId.get(a)?.path ?? a)) ?? 0;
    const fb = folderRank.get(directoryOf(byId.get(b)?.path ?? b)) ?? 0;
    if (fa !== fb) return fa - fb;
    return (byId.get(a)?.path ?? a).localeCompare(byId.get(b)?.path ?? b);
  });

  const modules: FeatureEvolutionModule[] = orderedIds.map((id, idx) => {
    const mod = byId.get(id);
    const path = mod?.path ?? id;
    const folder = directoryOf(path);
    const group = mod ? groupKeyOf(mod) : ".";
    const layer = layerOf.get(id) ?? 0;
    const modIntent = intent.modules[id];
    const importedFrom = [...(providersOf.get(id) ?? [])].sort();
    const providesTo = [...(consumersOf.get(id) ?? [])].sort();
    const stage: FeatureEvolutionModule["stage"] =
      id === rootModuleId ? "final" : layer === 0 ? "foundation" : "evolution";

    const nameList = (ids: readonly string[]) => {
      const shown = ids.slice(0, 3).map((mid) => basename(byId.get(mid)?.path ?? mid));
      return ids.length > 3 ? `${shown.join(", ")} +${ids.length - 3}` : shown.join(", ");
    };
    const syms = modIntent?.primarySymbols.slice(0, 3) ?? [];

    let narrative: string;
    if (stage === "final") {
      narrative =
        nonRoot.length > 0
          ? `Final feature module (${basename(path)}) — combines ${pluralCount(nonRoot.length, "upstream module")} across ${pluralCount(folders.length, "folder")} to deliver ${featureTitle}.`
          : `Standalone feature module (${basename(path)}) delivering ${featureTitle}.`;
    } else if (stage === "foundation") {
      narrative = `Foundation in ${folder}/ — supplies ${syms.length ? syms.join(", ") : "core logic"} into ${nameList(providesTo)}.`;
    } else {
      narrative = `Evolves the feature by combining ${nameList(importedFrom)} → supplies ${nameList(providesTo)}.`;
    }

    return {
      order: idx + 1,
      layer,
      stage,
      moduleId: id,
      path,
      folder,
      group,
      roleLabel: modIntent?.roleLabel ?? "Module",
      primarySymbols: modIntent?.primarySymbols ?? [],
      importedFrom,
      providesTo,
      narrative,
    };
  });

  const edges: FeatureEvolutionEdge[] = [...edgeMap.values()].map((rec) => {
    const fromFolder = directoryOf(byId.get(rec.from)?.path ?? rec.from);
    const toFolder = directoryOf(byId.get(rec.to)?.path ?? rec.to);
    const kind: FeatureEvolutionEdge["kind"] =
      rec.imports > 0 && rec.reExports > 0 ? "mixed" : rec.reExports > 0 ? "re-export" : "import";
    return {
      from: rec.from,
      to: rec.to,
      count: rec.imports + rec.reExports,
      kind,
      crossFolder: fromFolder !== toFolder,
    };
  });

  const summary =
    nonRoot.length > 0
      ? `Evolves left → right through ${pluralCount(nonRoot.length, "upstream module")} across ${pluralCount(folders.length, "folder")} into ${basename(root.path)}${truncated ? " (bounded)" : ""}.`
      : `Standalone feature in ${root.path}.`;

  return {
    repository: index.repository,
    revision: index.revision,
    analyzer: index.analyzer,
    evidence: "static",
    title: featureTitle,
    rootModuleId,
    rootPath: root.path,
    maxLayer,
    truncated,
    summary,
    folders,
    modules,
    edges,
  };
}
