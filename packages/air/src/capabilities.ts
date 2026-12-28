import { directoryOf, isGeneratedPath, isTestOrBenchPath } from "./folders.js";
import type { ArchitectureIntent } from "./intent.js";
import type { IndexedModule, ProjectIndex } from "./project.js";
import type { RuntimeSeamKind, RuntimeSeamReport } from "./seams.js";

export type CapabilityLayer = "database" | "core" | "agent" | "api" | "ui";

export const capabilityLayerOrder: readonly CapabilityLayer[] = [
  "database",
  "core",
  "agent",
  "api",
  "ui",
];

export const capabilityLayerLabels: Readonly<Record<CapabilityLayer, string>> = {
  database: "Database & Schema",
  core: "Core Logic",
  agent: "AI Agent & Workers",
  api: "API & Routes",
  ui: "User Surface",
};

export interface CapabilityModule {
  readonly moduleId: string;
  readonly path: string;
  readonly folder: string;
  readonly layer: CapabilityLayer;
  readonly buildStep: number;
  readonly roleLabel: string;
  readonly narration: string;
  readonly primarySymbols: readonly string[];
  readonly importedFrom: readonly string[];
  readonly providesTo: readonly string[];
}

export interface CapabilityEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: "import" | RuntimeSeamKind;
  readonly label: string;
  readonly crossLanguage: boolean;
}

export interface ProductCapabilitySummary {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly layers: readonly CapabilityLayer[];
  readonly moduleCount: number;
  readonly seamCount: number;
  readonly crossLanguage: boolean;
  readonly moduleIds: readonly string[];
}

export interface ProductCapabilityMap {
  readonly repository: string;
  readonly revision: string;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly source: "discovered" | "agent-curated";
  readonly layers: readonly CapabilityLayer[];
  readonly modules: readonly CapabilityModule[];
  readonly edges: readonly CapabilityEdge[];
  readonly buildFromScratch: boolean;
}

export interface CustomFeatureModuleSpec {
  readonly path: string;
  readonly layer?: CapabilityLayer;
  readonly narration?: string;
}

export interface CustomFeatureStorySpec {
  readonly title?: string;
  readonly summary?: string;
  readonly query?: string;
  readonly buildFromScratch?: boolean;
  readonly modules?: readonly CustomFeatureModuleSpec[];
}

function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function languageOf(path: string): string {
  if (/\.py$/i.test(path)) return "python";
  if (/\.go$/i.test(path)) return "go";
  if (/\.rs$/i.test(path)) return "rust";
  return "ts-js";
}

/**
 * Deterministically assigns a module to its architectural vertical-slice layer
 * ordered left-to-right from ground up: database -> core -> agent -> api -> ui.
 */
export function classifyCapabilityLayer(
  path: string,
  seams?: RuntimeSeamReport,
  moduleId?: string,
): CapabilityLayer {
  const lower = path.toLowerCase();
  if (
    /(^|\/)(db|database|schema|schemas|models|migrations|prisma|drizzle|entities|repositories)(\/|$)/.test(
      lower,
    ) ||
    /schema\.[cm]?[jt]s$|models\.py$/.test(lower)
  ) {
    return "database";
  }
  if (seams && moduleId && seams.tables.some((t) => t.definedInModuleId === moduleId)) {
    return "database";
  }
  if (
    /(^|\/)(agents?|agents-service|graphs?|prompts?|skills?|llm|ai|workers?|jobs?|queues?)(\/|$)/.test(
      lower,
    ) ||
    /(?:agent|graph|worker)\.(?:[cm]?[jt]s|py)$/i.test(path)
  ) {
    return "agent";
  }
  if (
    /(^|\/)(routes?|controllers?|handlers?|endpoints?|api|api-server|server|gateway|rpc|mcp)(\/|$)/.test(
      lower,
    ) ||
    /(?:^|[-_/])(?:route|router|controller|handler|server|mcp|cli)\.(?:[cm]?[jt]s|py|go|rs)$/i.test(
      path,
    )
  ) {
    return "api";
  }
  if (
    /(^|\/)(pages|components|views|screens|ui|canvas|frontend|web|client|desktop)(\/|$)/.test(
      lower,
    ) ||
    /\.(?:tsx|jsx|vue|svelte)$/i.test(lower) ||
    /(?:[-_/]|^)(?:view|panel|page|board|modal|dock)\.[cm]?[jt]s$/i.test(path) ||
    /[a-z](?:View|Panel|Page|Board|Modal|Dock)\.[cm]?[jt]s$/.test(path)
  ) {
    return "ui";
  }
  return "core";
}

const domainStopwords = new Set([
  "index",
  "main",
  "app",
  "src",
  "lib",
  "pkg",
  "packages",
  "apps",
  "artifacts",
  "services",
  "shared",
  "common",
  "core",
  "base",
  "util",
  "utils",
  "helper",
  "helpers",
  "type",
  "types",
  "model",
  "models",
  "schema",
  "schemas",
  "route",
  "routes",
  "router",
  "page",
  "pages",
  "view",
  "views",
  "panel",
  "component",
  "components",
  "ui",
  "api",
  "server",
  "client",
  "web",
  "desktop",
  "cli",
  "config",
  "constants",
  "init",
  "test",
  "tests",
  "spec",
  "data",
  "service",
  "controller",
  "handler",
  "worker",
  "graph",
  "graphs",
  "agent",
  "agents",
  "db",
  "database",
  "dom",
  "io",
  "state",
  "store",
  "hooks",
  "styles",
  "assets",
  "dist",
  "build",
]);

function stemWord(token: string): string {
  const t = token.toLowerCase();
  if (t.length > 4 && t.endsWith("ies")) return `${t.slice(0, -3)}y`;
  if (t.length > 4 && t.endsWith("s") && !t.endsWith("ss") && !t.endsWith("us")) {
    return t.slice(0, -1);
  }
  return t;
}

function extractDomainTokens(path: string): string[] {
  const withoutExt = path.replace(/\.(?:[cm]?[jt]sx?|py|go|rs)$/i, "");
  const parts = withoutExt.split("/");
  // Prefer leaf filename and immediate parent folder for crisp domain stems.
  const relevant = parts.slice(-2);
  const tokens: string[] = [];
  for (const seg of relevant) {
    const split = seg
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .split(/[-_.]+/)
      .filter((s) => s.length >= 3);
    for (const raw of split) {
      const stemmed = stemWord(raw);
      if (
        stemmed.length >= 3 &&
        !domainStopwords.has(stemmed) &&
        !domainStopwords.has(raw.toLowerCase())
      ) {
        tokens.push(stemmed);
      }
    }
  }
  return [...new Set(tokens)];
}

function humanizeCapabilityTitle(stem: string, hasAgentLayer: boolean): string {
  const title = stem
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
  if (hasAgentLayer && !/agent/i.test(title)) return `${title} Agent`;
  return title;
}

/**
 * Constructs a complete, ground-up ordered ProductCapabilityMap from a verified set of module IDs,
 * including both static imports AND non-import runtime seams (HTTP, IPC, Worker, DB).
 */
export function buildCapabilityMap(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  seams: RuntimeSeamReport | undefined,
  options: {
    readonly id: string;
    readonly title: string;
    readonly summary?: string;
    readonly source: "discovered" | "agent-curated";
    readonly moduleIds: readonly string[];
    readonly layerOverrides?: ReadonlyMap<string, CapabilityLayer>;
    readonly narrationOverrides?: ReadonlyMap<string, string>;
    readonly buildFromScratch?: boolean;
  },
): ProductCapabilityMap {
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const includedIds = [...new Set(options.moduleIds.filter((id) => byId.has(id)))].slice(0, 48);
  const includedSet = new Set(includedIds);

  const edgeMap = new Map<string, CapabilityEdge>();
  const providersOf = new Map<string, Set<string>>();
  const consumersOf = new Map<string, Set<string>>();
  for (const id of includedIds) {
    providersOf.set(id, new Set());
    consumersOf.set(id, new Set());
  }

  // 1. Static import edges (Provider -> Consumer supply direction!)
  for (const id of includedIds) {
    const mod = byId.get(id);
    if (!mod) continue;
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === id || !includedSet.has(dep.target)) continue;
      const from = dep.target;
      const to = id;
      providersOf.get(to)?.add(from);
      consumersOf.get(from)?.add(to);
      const key = `import\0${from}\0${to}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(key, {
          from,
          to,
          kind: "import",
          label: "imports",
          crossLanguage: false,
        });
      }
    }
  }

  // 2. Non-import runtime seams (HTTP, IPC, Process, DB) — oriented in supply/build direction
  // (DB/Provider -> Consumer so left-to-right build order reads Foundation -> Surface cleanly!)
  if (seams) {
    for (const seam of seams.seams) {
      if (!includedSet.has(seam.fromModuleId) || !includedSet.has(seam.toModuleId)) continue;
      // Provider (`toModuleId`) supplies capability to Consumer (`fromModuleId`).
      const from = seam.toModuleId;
      const to = seam.fromModuleId;
      if (from === to) continue;
      providersOf.get(to)?.add(from);
      consumersOf.get(from)?.add(to);
      const key = `${seam.kind}\0${from}\0${to}\0${seam.key}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(key, {
          from,
          to,
          kind: seam.kind,
          label: seam.label,
          crossLanguage: seam.crossLanguage,
        });
      }
    }
  }

  // 3. Assign architectural layer per module and order ground-up (layer rank -> topological depth -> path).
  const layerOf = new Map<string, CapabilityLayer>();
  for (const id of includedIds) {
    const mod = byId.get(id);
    if (!mod) continue;
    layerOf.set(
      id,
      options.layerOverrides?.get(id) ?? classifyCapabilityLayer(mod.path, seams, id),
    );
  }

  const layerIndex = (l: CapabilityLayer) => capabilityLayerOrder.indexOf(l);
  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const topoDepth = (id: string): number => {
    const hit = depthMemo.get(id);
    if (hit !== undefined) return hit;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let maxParent = -1;
    for (const p of providersOf.get(id) ?? []) {
      maxParent = Math.max(maxParent, topoDepth(p));
    }
    visiting.delete(id);
    const d = maxParent + 1;
    depthMemo.set(id, d);
    return d;
  };

  const orderedIds = [...includedIds].sort((a, b) => {
    const la = layerIndex(layerOf.get(a) ?? "core");
    const lb = layerIndex(layerOf.get(b) ?? "core");
    if (la !== lb) return la - lb;
    const da = topoDepth(a);
    const db = topoDepth(b);
    if (da !== db) return da - db;
    return (byId.get(a)?.path ?? a).localeCompare(byId.get(b)?.path ?? b);
  });

  const activeLayers = capabilityLayerOrder.filter((l) =>
    orderedIds.some((id) => layerOf.get(id) === l),
  );

  const modules: CapabilityModule[] = orderedIds.map((id, idx) => {
    const mod = byId.get(id) as IndexedModule;
    const modIntent = intent.modules[id];
    const layer = layerOf.get(id) ?? "core";
    const importedFrom = [...(providersOf.get(id) ?? [])];
    const providesTo = [...(consumersOf.get(id) ?? [])];
    const defaultNarration =
      modIntent?.intent ||
      `${capabilityLayerLabels[layer]} module (${basename(mod.path)}) in this feature.`;

    return {
      moduleId: id,
      path: mod.path,
      folder: directoryOf(mod.path),
      layer,
      buildStep: idx + 1,
      roleLabel: modIntent?.roleLabel ?? capabilityLayerLabels[layer],
      narration: options.narrationOverrides?.get(id) ?? defaultNarration,
      primarySymbols: modIntent?.primarySymbols ?? mod.symbols.slice(0, 3).map((s) => s.name),
      importedFrom,
      providesTo,
    };
  });

  const edges = [...edgeMap.values()];
  const seamCount = edges.filter((e) => e.kind !== "import").length;
  const summary =
    options.summary ||
    `Spans ${modules.length} ${modules.length === 1 ? "module" : "modules"} across ${activeLayers.map((l) => capabilityLayerLabels[l]).join(" → ")}${seamCount ? ` (${seamCount} runtime ${seamCount === 1 ? "seam" : "seams"})` : ""}.`;

  return {
    repository: index.repository,
    revision: index.revision,
    id: options.id,
    title: options.title,
    summary,
    source: options.source,
    layers: activeLayers,
    modules,
    edges,
    buildFromScratch: options.buildFromScratch ?? true,
  };
}

/**
 * Deterministically groups production files into true cross-service Product Capabilities
 * (e.g., "Review Agent", "Blueprint", "Refactor", "Billing") by unifying runtime seams
 * (HTTP/IPC/Worker/DB) with cross-layer domain stems.
 */
export function discoverProductCapabilities(
  index: ProjectIndex,
  _intent: ArchitectureIntent,
  seams?: RuntimeSeamReport,
): readonly ProductCapabilitySummary[] {
  const prodModules = index.modules.filter(
    (m) => !isTestOrBenchPath(m.path) && !isGeneratedPath(m.path),
  );
  if (!prodModules.length) return [];

  const byId = new Map(prodModules.map((m) => [m.id, m]));
  const layerOf = new Map<string, CapabilityLayer>();
  const stemMembers = new Map<string, Set<string>>();

  for (const mod of prodModules) {
    layerOf.set(mod.id, classifyCapabilityLayer(mod.path, seams, mod.id));
    for (const token of extractDomainTokens(mod.path)) {
      const set = stemMembers.get(token) ?? new Set<string>();
      set.add(mod.id);
      stemMembers.set(token, set);
    }
  }

  // Pull runtime-seam-connected neighbors into any domain stem they touch so
  // React <-> Express <-> FastAPI <-> DB unify into ONE capability automatically.
  const seamAdj = new Map<string, Set<string>>();
  if (seams) {
    for (const s of seams.seams) {
      if (!byId.has(s.fromModuleId) || !byId.has(s.toModuleId)) continue;
      const a = seamAdj.get(s.fromModuleId) ?? new Set<string>();
      a.add(s.toModuleId);
      seamAdj.set(s.fromModuleId, a);
      const b = seamAdj.get(s.toModuleId) ?? new Set<string>();
      b.add(s.fromModuleId);
      seamAdj.set(s.toModuleId, b);
    }
  }

  const expandViaSeams = (seedIds: Iterable<string>): Set<string> => {
    const visited = new Set<string>();
    const queue = [...seedIds];
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i];
      if (!cur || visited.has(cur) || !byId.has(cur)) continue;
      visited.add(cur);
      for (const next of seamAdj.get(cur) ?? []) {
        if (!visited.has(next) && visited.size < 40) queue.push(next);
      }
    }
    return visited;
  };

  // Keep domain stems with >= 2 modules (or >= 1 module with cross-service runtime seams),
  // and exclude overly generic catch-all stems covering > 45% of a large repo.
  const maxShare = Math.max(12, Math.floor(prodModules.length * 0.45));
  const rawClusters: {
    readonly id: string;
    readonly stem: string;
    readonly ids: Set<string>;
    readonly layers: CapabilityLayer[];
    readonly seamCount: number;
    readonly crossLanguage: boolean;
    readonly score: number;
  }[] = [];

  for (const [stem, seeds] of stemMembers) {
    if (seeds.size > maxShare) continue;
    const expanded = expandViaSeams(seeds);
    if (expanded.size < 2) continue;

    const layersSet = new Set<CapabilityLayer>();
    const langs = new Set<string>();
    for (const id of expanded) {
      const l = layerOf.get(id);
      if (l) layersSet.add(l);
      const p = byId.get(id)?.path;
      if (p) langs.add(languageOf(p));
    }
    const layers = capabilityLayerOrder.filter((l) => layersSet.has(l));
    let seamCount = 0;
    if (seams) {
      for (const s of seams.seams) {
        if (expanded.has(s.fromModuleId) && expanded.has(s.toModuleId)) seamCount += 1;
      }
    }
    const crossLanguage = langs.size >= 2;
    const score =
      layers.length * 25 +
      seamCount * 18 +
      (crossLanguage ? 30 : 0) +
      Math.min(expanded.size, 15) * 3;
    rawClusters.push({
      id: `cap:${stem}`,
      stem,
      ids: expanded,
      layers,
      seamCount,
      crossLanguage,
      score,
    });
  }

  rawClusters.sort(
    (a, b) => b.score - a.score || b.ids.size - a.ids.size || a.stem.localeCompare(b.stem),
  );

  // Deduplicate near-identical clusters (>75% overlap with an already selected stronger capability).
  const selected: ProductCapabilitySummary[] = [];
  const acceptedSets: Set<string>[] = [];

  for (const c of rawClusters) {
    const duplicate = acceptedSets.some((prev) => {
      let shared = 0;
      for (const id of c.ids) {
        if (prev.has(id)) shared += 1;
      }
      const smaller = Math.min(prev.size, c.ids.size);
      return smaller > 0 && shared / smaller >= 0.75;
    });
    if (duplicate) continue;
    acceptedSets.push(c.ids);

    const hasAgent = c.layers.includes("agent");
    const title = humanizeCapabilityTitle(c.stem, hasAgent);
    const layerText = c.layers.map((l) => capabilityLayerLabels[l]).join(" → ");
    const summary = `${c.ids.size} files across ${layerText}${c.seamCount ? ` · ${c.seamCount} runtime ${c.seamCount === 1 ? "seam" : "seams"}` : ""}`;

    selected.push({
      id: c.id,
      title,
      summary,
      layers: c.layers,
      moduleCount: c.ids.size,
      seamCount: c.seamCount,
      crossLanguage: c.crossLanguage,
      moduleIds: [...c.ids].sort(),
    });
    if (selected.length >= 24) break;
  }

  return selected;
}

/**
 * Builds an agent-curated or query-matched cross-service Product Feature Story,
 * strictly verified against the live ProjectIndex and RuntimeSeamReport.
 */
export function buildCustomFeatureStory(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  seams: RuntimeSeamReport | undefined,
  spec: CustomFeatureStorySpec,
): ProductCapabilityMap {
  const byPath = new Map(index.modules.map((m) => [m.path.toLowerCase(), m]));
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const layerOverrides = new Map<string, CapabilityLayer>();
  const narrationOverrides = new Map<string, string>();
  const chosenIds: string[] = [];

  if (spec.modules && spec.modules.length > 0) {
    for (const item of spec.modules) {
      const clean = item.path.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      const mod =
        byId.get(clean) ??
        byPath.get(lower) ??
        index.modules.find((m) => m.path.toLowerCase().endsWith(`/${lower}`)) ??
        index.modules.find((m) => m.path.toLowerCase().includes(lower));
      if (!mod) continue;
      chosenIds.push(mod.id);
      if (item.layer) layerOverrides.set(mod.id, item.layer);
      if (item.narration?.trim()) narrationOverrides.set(mod.id, item.narration.trim());
    }
  } else if (spec.query?.trim()) {
    const q = spec.query.trim().toLowerCase();
    const capabilities = discoverProductCapabilities(index, intent, seams);
    const capHit =
      capabilities.find((c) => c.id.toLowerCase() === q || c.title.toLowerCase() === q) ??
      capabilities.find((c) => c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q));
    if (capHit) {
      return buildCapabilityMap(index, intent, seams, {
        id: capHit.id,
        title: spec.title?.trim() || capHit.title,
        summary: spec.summary?.trim() || capHit.summary,
        source: spec.title ? "agent-curated" : "discovered",
        moduleIds: capHit.moduleIds,
        buildFromScratch: spec.buildFromScratch ?? true,
      });
    }
    // Fallback: match modules containing query term + expand via runtime seams
    const matched = index.modules
      .filter((m) => !isTestOrBenchPath(m.path) && m.path.toLowerCase().includes(q))
      .map((m) => m.id);
    const expanded = new Set(matched);
    if (seams) {
      for (const s of seams.seams) {
        if (expanded.has(s.fromModuleId)) expanded.add(s.toModuleId);
        if (expanded.has(s.toModuleId)) expanded.add(s.fromModuleId);
      }
    }
    chosenIds.push(...expanded);
  }

  const title =
    spec.title?.trim() ||
    (spec.query?.trim()
      ? humanizeCapabilityTitle(spec.query.trim(), false)
      : "Feature Architecture");
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "feature";

  return buildCapabilityMap(index, intent, seams, {
    id: `story:${slug}`,
    title,
    ...(spec.summary?.trim() ? { summary: spec.summary.trim() } : {}),
    source: "agent-curated",
    moduleIds: chosenIds,
    layerOverrides,
    narrationOverrides,
    buildFromScratch: spec.buildFromScratch ?? true,
  });
}
