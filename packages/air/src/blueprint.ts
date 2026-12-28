import type { BuildEdge, BuildSequence, BuildStep } from "./build-order.js";
import type { ArchitectureIntent } from "./intent.js";
import type { ProjectIndex } from "./project.js";

export type BlueprintRole =
  "foundation" | "domain" | "service" | "infrastructure" | "interface" | "entrypoint" | "test";

export interface BlueprintFunction {
  readonly name: string;
  readonly signature?: string;
  readonly intent: string;
}

export interface BlueprintModule {
  readonly id: string;
  readonly path: string;
  readonly layer: string;
  readonly role: BlueprintRole;
  readonly intent: string;
  readonly exports?: readonly string[];
  readonly functions?: readonly BlueprintFunction[];
  readonly step?: number;
}

export interface BlueprintLink {
  /** Provider module ID that supplies types/functions. */
  readonly from: string;
  /** Consumer module ID that imports from `from`. */
  readonly to: string;
  readonly reason?: string;
}

export interface BlueprintRule {
  /** Folder or layer prefix of the forbidden consumer. */
  readonly from: string;
  /** Folder or layer prefix of the forbidden dependency target. */
  readonly to: string;
  readonly reason: string;
}

export interface ArchitectureBlueprint {
  readonly schemaVersion: 1;
  readonly title: string;
  readonly description: string;
  readonly updatedAt: string;
  readonly layers: readonly string[];
  readonly modules: readonly BlueprintModule[];
  readonly links: readonly BlueprintLink[];
  readonly rules: readonly BlueprintRule[];
}

export type BlueprintTemplateId = "blank" | "fullstack" | "cli-engine";

export type BlueprintModuleStatus = "planned" | "partial" | "implemented";
export type BlueprintLinkStatus = "planned" | "missing" | "implemented";

export interface ReconciledBlueprintModule {
  readonly module: BlueprintModule;
  readonly status: BlueprintModuleStatus;
  readonly matchedModuleId: string | null;
  readonly matchedPath: string | null;
  readonly expectedFunctions: readonly string[];
  readonly implementedFunctions: readonly string[];
  readonly missingFunctions: readonly string[];
  readonly expectedExports: readonly string[];
  readonly missingExports: readonly string[];
  readonly readyToBuild: boolean;
}

export interface ReconciledBlueprintLink {
  readonly link: BlueprintLink;
  readonly status: BlueprintLinkStatus;
}

export interface BlueprintRuleViolation {
  readonly rule: BlueprintRule;
  readonly consumerPath: string;
  readonly providerPath: string;
}

export interface UnplannedModuleDrift {
  readonly moduleId: string;
  readonly path: string;
  readonly symbolCount: number;
}

export interface BlueprintReconciliation {
  readonly totalPlanned: number;
  readonly implementedCount: number;
  readonly partialCount: number;
  readonly plannedCount: number;
  readonly unplannedCount: number;
  readonly completionPercent: number;
  readonly modules: readonly ReconciledBlueprintModule[];
  readonly links: readonly ReconciledBlueprintLink[];
  readonly unplanned: readonly UnplannedModuleDrift[];
  readonly violations: readonly BlueprintRuleViolation[];
  readonly nextRecommendedId: string | null;
}

const VALID_ROLES = new Set<BlueprintRole>([
  "foundation",
  "domain",
  "service",
  "infrastructure",
  "interface",
  "entrypoint",
  "test",
]);

const ROLE_LABELS: Readonly<Record<BlueprintRole, string>> = {
  foundation: "Foundation",
  domain: "Domain Logic",
  service: "Service",
  infrastructure: "Infrastructure",
  interface: "Interface",
  entrypoint: "Entry Point",
  test: "Verification",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePath(raw: string): string {
  return raw.trim().replaceAll("\\", "/").replace(/^\.\//, "");
}

function isSafeRelativePath(p: string): boolean {
  if (!p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.includes("\0")) return false;
  const segments = p.split("/");
  return segments.every((s) => s.length > 0 && s !== "." && s !== "..");
}

function slugify(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return cleaned || "module";
}

function fileBasename(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? path : path.slice(idx + 1);
}

function stripExt(path: string): string {
  return path.replace(/\.(?:[cm]?[jt]s|[jt]sx|py|go|rs)$/i, "");
}

function folderPrefix(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "." : path.slice(0, idx);
}

function matchesPrefix(path: string, layer: string, prefix: string): boolean {
  const norm = normalizePath(prefix).replace(/\/+$/, "");
  if (!norm) return false;
  if (layer.toLowerCase() === norm.toLowerCase()) return true;
  if (norm === ".") return !path.includes("/");
  return path === norm || path.startsWith(`${norm}/`) || path.includes(`/${norm}/`);
}

export function parseBlueprint(raw: unknown):
  | { readonly ok: true; readonly blueprint: ArchitectureBlueprint }
  | {
      readonly ok: false;
      readonly error: string;
    } {
  if (!isRecord(raw)) {
    return { ok: false, error: "Blueprint must be a JSON object." };
  }
  if (raw["schemaVersion"] !== 1) {
    return { ok: false, error: "Blueprint schemaVersion must be 1." };
  }
  const title = typeof raw["title"] === "string" ? raw["title"].trim() : "";
  if (!title) {
    return { ok: false, error: "Blueprint requires a non-empty title." };
  }
  const description = typeof raw["description"] === "string" ? raw["description"].trim() : "";
  const updatedAt =
    typeof raw["updatedAt"] === "string" && raw["updatedAt"].trim()
      ? raw["updatedAt"].trim()
      : new Date().toISOString();

  if (
    !Array.isArray(raw["layers"]) ||
    !raw["layers"].every((l) => typeof l === "string" && l.trim())
  ) {
    return { ok: false, error: "Blueprint layers must be an array of non-empty strings." };
  }
  const layers = [...new Set(raw["layers"].map((l) => l.trim()))];

  if (!Array.isArray(raw["modules"])) {
    return { ok: false, error: "Blueprint modules must be an array." };
  }
  const modules: BlueprintModule[] = [];
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();

  for (let i = 0; i < raw["modules"].length; i++) {
    const item = raw["modules"][i];
    if (!isRecord(item)) {
      return { ok: false, error: `Module at index ${i} must be an object.` };
    }
    const id = typeof item["id"] === "string" ? item["id"].trim() : "";
    const path = typeof item["path"] === "string" ? normalizePath(item["path"]) : "";
    const layer = typeof item["layer"] === "string" ? item["layer"].trim() : "";
    const role = item["role"];
    const intent = typeof item["intent"] === "string" ? item["intent"].trim() : "";

    if (!id) return { ok: false, error: `Module at index ${i} is missing an id.` };
    if (seenIds.has(id)) return { ok: false, error: `Duplicate module id "${id}".` };
    if (!isSafeRelativePath(path)) {
      return { ok: false, error: `Module "${id}" has an unsafe or empty relative path "${path}".` };
    }
    if (seenPaths.has(path.toLowerCase())) {
      return { ok: false, error: `Duplicate module path "${path}".` };
    }
    if (!layer) return { ok: false, error: `Module "${id}" requires a layer.` };
    if (typeof role !== "string" || !VALID_ROLES.has(role as BlueprintRole)) {
      return { ok: false, error: `Module "${id}" has invalid role "${String(role)}".` };
    }
    if (!intent) return { ok: false, error: `Module "${id}" requires an intent description.` };

    let exportsList: string[] | undefined;
    if (item["exports"] !== undefined) {
      if (!Array.isArray(item["exports"]) || !item["exports"].every((e) => typeof e === "string")) {
        return { ok: false, error: `Module "${id}" exports must be a string array.` };
      }
      exportsList = [...new Set(item["exports"].map((e) => e.trim()).filter(Boolean))];
    }

    let functionsList: BlueprintFunction[] | undefined;
    if (item["functions"] !== undefined) {
      if (!Array.isArray(item["functions"])) {
        return { ok: false, error: `Module "${id}" functions must be an array.` };
      }
      functionsList = [];
      for (const fn of item["functions"]) {
        if (!isRecord(fn) || typeof fn["name"] !== "string" || !fn["name"].trim()) {
          return { ok: false, error: `Module "${id}" has a function missing a name.` };
        }
        const sig =
          typeof fn["signature"] === "string" && fn["signature"].trim()
            ? fn["signature"].trim()
            : undefined;
        const fnIntent = typeof fn["intent"] === "string" ? fn["intent"].trim() : "";
        functionsList.push({
          name: fn["name"].trim(),
          ...(sig ? { signature: sig } : {}),
          intent: fnIntent || `Implements ${fn["name"].trim()}.`,
        });
      }
    }

    const step =
      typeof item["step"] === "number" && Number.isInteger(item["step"]) && item["step"] >= 1
        ? item["step"]
        : undefined;

    seenIds.add(id);
    seenPaths.add(path.toLowerCase());
    if (!layers.includes(layer)) layers.push(layer);

    modules.push({
      id,
      path,
      layer,
      role: role as BlueprintRole,
      intent,
      ...(exportsList && exportsList.length > 0 ? { exports: exportsList } : {}),
      ...(functionsList && functionsList.length > 0 ? { functions: functionsList } : {}),
      ...(step !== undefined ? { step } : {}),
    });
  }

  if (!Array.isArray(raw["links"])) {
    return { ok: false, error: "Blueprint links must be an array." };
  }
  const links: BlueprintLink[] = [];
  const seenLinkKeys = new Set<string>();
  for (let i = 0; i < raw["links"].length; i++) {
    const item = raw["links"][i];
    if (!isRecord(item)) return { ok: false, error: `Link at index ${i} must be an object.` };
    const from = typeof item["from"] === "string" ? item["from"].trim() : "";
    const to = typeof item["to"] === "string" ? item["to"].trim() : "";
    if (!seenIds.has(from) || !seenIds.has(to)) {
      return {
        ok: false,
        error: `Link ${from || "?"} -> ${to || "?"} references an unknown module id.`,
      };
    }
    if (from === to) {
      return { ok: false, error: `Self-link on "${from}" is not allowed.` };
    }
    const key = `${from}->${to}`;
    if (seenLinkKeys.has(key)) continue;
    seenLinkKeys.add(key);
    const reason =
      typeof item["reason"] === "string" && item["reason"].trim()
        ? item["reason"].trim()
        : undefined;
    links.push({ from, to, ...(reason ? { reason } : {}) });
  }

  const rules: BlueprintRule[] = [];
  if (raw["rules"] !== undefined) {
    if (!Array.isArray(raw["rules"])) {
      return { ok: false, error: "Blueprint rules must be an array." };
    }
    for (let i = 0; i < raw["rules"].length; i++) {
      const item = raw["rules"][i];
      if (!isRecord(item)) return { ok: false, error: `Rule at index ${i} must be an object.` };
      const from = typeof item["from"] === "string" ? item["from"].trim() : "";
      const to = typeof item["to"] === "string" ? item["to"].trim() : "";
      const reason = typeof item["reason"] === "string" ? item["reason"].trim() : "";
      if (!from || !to) {
        return { ok: false, error: `Rule at index ${i} requires from and to prefixes.` };
      }
      rules.push({
        from,
        to,
        reason: reason || `${from} must not depend on ${to}.`,
      });
    }
  }

  return {
    ok: true,
    blueprint: {
      schemaVersion: 1,
      title,
      description,
      updatedAt,
      layers: layers.length > 0 ? layers : ["core", "services", "app"],
      modules,
      links,
      rules,
    },
  };
}

export function createStarterBlueprint(
  title: string,
  template: BlueprintTemplateId = "blank",
): ArchitectureBlueprint {
  const cleanTitle = title.trim() || "New Architecture";
  const updatedAt = new Date().toISOString();

  if (template === "fullstack") {
    return {
      schemaVersion: 1,
      title: cleanTitle,
      description:
        "Layered full-stack blueprint: pure domain types feed persistence and business services, which supply the API and UI entry points.",
      updatedAt,
      layers: ["core", "data", "services", "api", "ui"],
      modules: [
        {
          id: "domain-types",
          path: "src/core/types.ts",
          layer: "core",
          role: "foundation",
          intent:
            "Shared domain entities, invariants, and validation contracts with zero external dependencies.",
          exports: ["Entity", "CreateInput", "validateInput"],
          functions: [
            {
              name: "validateInput",
              intent: "Validate incoming domain payloads deterministically.",
            },
          ],
        },
        {
          id: "repository",
          path: "src/data/store.ts",
          layer: "data",
          role: "infrastructure",
          intent: "Persistence adapter reading and writing domain entities.",
          exports: ["Store", "createStore"],
          functions: [
            { name: "createStore", intent: "Initialize storage adapter and persistence methods." },
          ],
        },
        {
          id: "workflow-service",
          path: "src/services/workflow.ts",
          layer: "services",
          role: "service",
          intent: "Core business use-cases orchestrating domain rules and persistence.",
          exports: ["createWorkflowService"],
          functions: [
            {
              name: "createWorkflowService",
              intent: "Compose domain rules with storage operations.",
            },
          ],
        },
        {
          id: "api-routes",
          path: "src/api/routes.ts",
          layer: "api",
          role: "interface",
          intent: "HTTP/RPC transport handlers validating requests and delegating to services.",
          exports: ["registerRoutes"],
          functions: [
            { name: "registerRoutes", intent: "Bind endpoints to workflow service handlers." },
          ],
        },
        {
          id: "ui-app",
          path: "src/ui/app.ts",
          layer: "ui",
          role: "entrypoint",
          intent:
            "Interactive frontend surface consuming API contracts and rendering domain state.",
          exports: ["mountApp"],
          functions: [
            { name: "mountApp", intent: "Render the root UI and bind user interactions." },
          ],
        },
      ],
      links: [
        { from: "domain-types", to: "repository", reason: "Supplies domain types to storage" },
        {
          from: "domain-types",
          to: "workflow-service",
          reason: "Supplies domain validation and entities",
        },
        { from: "repository", to: "workflow-service", reason: "Supplies persistence operations" },
        {
          from: "workflow-service",
          to: "api-routes",
          reason: "Supplies business use-cases to HTTP layer",
        },
        { from: "domain-types", to: "ui-app", reason: "Supplies shared payload types to UI" },
        { from: "api-routes", to: "ui-app", reason: "Supplies endpoint contracts to UI" },
      ],
      rules: [
        {
          from: "src/core",
          to: "src/ui",
          reason: "Core domain models must stay independent of UI code.",
        },
        {
          from: "src/core",
          to: "src/data",
          reason: "Core domain models must stay independent of storage adapters.",
        },
      ],
    };
  }

  if (template === "cli-engine") {
    return {
      schemaVersion: 1,
      title: cleanTitle,
      description:
        "Deterministic engine + CLI architecture: pure data model feeds the processing engine, exposed through a thin CLI entry point.",
      updatedAt,
      layers: ["core", "engine", "cli"],
      modules: [
        {
          id: "core-model",
          path: "src/core/model.ts",
          layer: "core",
          role: "foundation",
          intent: "Pure domain types, result schemas, and validation helpers.",
          exports: ["Model", "parseModel"],
          functions: [
            { name: "parseModel", intent: "Validate and normalize raw input into a typed Model." },
          ],
        },
        {
          id: "engine-runner",
          path: "src/engine/analyze.ts",
          layer: "engine",
          role: "service",
          intent: "Deterministic analysis pipeline operating solely on core models.",
          exports: ["analyze"],
          functions: [
            {
              name: "analyze",
              intent: "Execute core transformation and produce structured results.",
            },
          ],
        },
        {
          id: "cli-entry",
          path: "src/cli/main.ts",
          layer: "cli",
          role: "entrypoint",
          intent:
            "Command-line entry point handling argument parsing, file I/O, and formatted output.",
          exports: ["runCli"],
          functions: [{ name: "runCli", intent: "Parse flags, invoke engine, and print output." }],
        },
      ],
      links: [
        { from: "core-model", to: "engine-runner", reason: "Supplies pure model types" },
        { from: "core-model", to: "cli-entry", reason: "Supplies model validation" },
        { from: "engine-runner", to: "cli-entry", reason: "Supplies analysis pipeline to CLI" },
      ],
      rules: [
        {
          from: "src/core",
          to: "src/cli",
          reason: "Core model must remain independent of CLI transport.",
        },
      ],
    };
  }

  return {
    schemaVersion: 1,
    title: cleanTitle,
    description:
      "Blank greenfield blueprint. Add modules layer by layer from foundations (left) to entry points (right), or co-design with your AI agent via MCP.",
    updatedAt,
    layers: ["core", "services", "app"],
    modules: [],
    links: [],
    rules: [],
  };
}

/**
 * Seeds a clean editable ArchitectureBlueprint from an already indexed project's
 * architectural groups or key modules, giving teams a head start on brownfield blueprints.
 */
export function seedBlueprintFromIndex(
  index: ProjectIndex,
  intent: ArchitectureIntent,
): ArchitectureBlueprint {
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  // Pick up to 18 representative modules (all entry points + top suppliers by fan-in).
  const inDegree = new Map<string, number>();
  for (const m of index.modules) {
    for (const d of m.dependencies) {
      if (d.target && d.target !== m.id) {
        inDegree.set(d.target, (inDegree.get(d.target) ?? 0) + 1);
      }
    }
  }
  const ranked = [...index.modules]
    .sort((a, b) => {
      const aScore = (inDegree.get(a.id) ?? 0) * 2 + (a.exports.length > 0 ? 1 : 0);
      const bScore = (inDegree.get(b.id) ?? 0) * 2 + (b.exports.length > 0 ? 1 : 0);
      return bScore - aScore || a.path.localeCompare(b.path);
    })
    .slice(0, 18);

  const selectedIds = new Set(ranked.map((m) => m.id));
  const idMap = new Map<string, string>();
  const usedSlugs = new Set<string>();

  const layers: string[] = [];
  const modules: BlueprintModule[] = [];

  for (const mod of ranked) {
    const modIntent = intent.modules[mod.id];
    const layer = mod.path.split("/").slice(0, 2).join("/") || "core";
    if (!layers.includes(layer)) layers.push(layer);

    let slug = slugify(stripExt(mod.path));
    if (usedSlugs.has(slug)) slug = `${slug}-${usedSlugs.size + 1}`;
    usedSlugs.add(slug);
    idMap.set(mod.id, slug);

    const role: BlueprintRole =
      modIntent?.role === "entry-point"
        ? "entrypoint"
        : modIntent?.role === "core-hub"
          ? "foundation"
          : modIntent?.role === "test" || modIntent?.role === "benchmark"
            ? "test"
            : modIntent?.role === "main-export"
              ? "interface"
              : "service";

    const fns = mod.symbols
      .filter((s) => s.declarations.some((d) => d.kind === "function" || d.kind === "method"))
      .slice(0, 4)
      .map((s) => ({ name: s.name, intent: `Function ${s.name}` }));

    const exportsList = mod.exports.map((e) => e.name).slice(0, 6);

    modules.push({
      id: slug,
      path: mod.path,
      layer,
      role,
      intent: modIntent?.intent || `Module ${fileBasename(mod.path)}`,
      ...(exportsList.length > 0 ? { exports: exportsList } : {}),
      ...(fns.length > 0 ? { functions: fns } : {}),
    });
  }

  const links: BlueprintLink[] = [];
  const seenLinks = new Set<string>();
  for (const mod of ranked) {
    const consumerSlug = idMap.get(mod.id);
    if (!consumerSlug) continue;
    for (const dep of mod.dependencies) {
      if (!dep.target || !selectedIds.has(dep.target) || dep.target === mod.id) continue;
      const providerSlug = idMap.get(dep.target);
      if (!providerSlug) continue;
      const key = `${providerSlug}->${consumerSlug}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      const prov = byId.get(dep.target);
      links.push({
        from: providerSlug,
        to: consumerSlug,
        reason: `Supplies ${prov ? fileBasename(prov.path) : providerSlug} to ${fileBasename(mod.path)}`,
      });
    }
  }

  return {
    schemaVersion: 1,
    title: `${index.repository} Blueprint`,
    description: `Architectural blueprint seeded from ${index.repository} (${modules.length} key modules).`,
    updatedAt: new Date().toISOString(),
    layers: layers.length > 0 ? layers : ["core", "app"],
    modules,
    links,
    rules: [],
  };
}

/**
 * Converts a greenfield ArchitectureBlueprint into a deterministic left-to-right
 * BuildSequence so users can step through or challenge themselves on a blueprint
 * before writing code!
 */
export function blueprintToBuildSequence(blueprint: ArchitectureBlueprint): BuildSequence {
  const byId = new Map(blueprint.modules.map((m) => [m.id, m]));
  const prereqs = new Map<string, string[]>();
  const unlocks = new Map<string, string[]>();
  const edges: BuildEdge[] = [];

  for (const m of blueprint.modules) {
    prereqs.set(m.id, []);
    unlocks.set(m.id, []);
  }
  for (const link of blueprint.links) {
    if (!byId.has(link.from) || !byId.has(link.to)) continue;
    prereqs.get(link.to)?.push(link.from);
    unlocks.get(link.from)?.push(link.to);
    edges.push({ from: link.from, to: link.to, count: 1 });
  }

  const layerRank = new Map<string, number>(blueprint.layers.map((l, idx) => [l, idx]));
  const remaining = new Map<string, number>();
  for (const m of blueprint.modules) {
    remaining.set(m.id, prereqs.get(m.id)?.length ?? 0);
  }

  const ordered: BlueprintModule[] = [];
  const placed = new Set<string>();
  const stepLayer = new Map<string, number>();

  while (ordered.length < blueprint.modules.length) {
    const ready = blueprint.modules
      .filter((m) => !placed.has(m.id) && (remaining.get(m.id) ?? 0) === 0)
      .sort((a, b) => {
        const sa = a.step ?? 9999;
        const sb = b.step ?? 9999;
        if (sa !== sb) return sa - sb;
        const la = layerRank.get(a.layer) ?? 999;
        const lb = layerRank.get(b.layer) ?? 999;
        if (la !== lb) return la - lb;
        return a.path.localeCompare(b.path);
      });

    const pick =
      ready[0] ??
      blueprint.modules
        .filter((m) => !placed.has(m.id))
        .sort((a, b) => (a.step ?? 9999) - (b.step ?? 9999) || a.path.localeCompare(b.path))[0];
    if (!pick) break;

    placed.add(pick.id);
    ordered.push(pick);

    const pList = prereqs.get(pick.id) ?? [];
    const computedLayer =
      pList.length === 0
        ? (layerRank.get(pick.layer) ?? 0)
        : Math.max(
            layerRank.get(pick.layer) ?? 0,
            ...pList.map((p) => (stepLayer.get(p) ?? 0) + 1),
          );
    stepLayer.set(pick.id, computedLayer);

    for (const nextId of unlocks.get(pick.id) ?? []) {
      remaining.set(nextId, Math.max(0, (remaining.get(nextId) ?? 1) - 1));
    }
  }

  // Normalize layer numbers to contiguous 0..k
  const distinctLayers = [...new Set([...stepLayer.values()])].sort((a, b) => a - b);
  const layerCompress = new Map(distinctLayers.map((v, i) => [v, i]));

  const steps: BuildStep[] = ordered.map((m, idx) => {
    const pIds = prereqs.get(m.id) ?? [];
    const uIds = unlocks.get(m.id) ?? [];
    const pNames = pIds.map((id) => fileBasename(byId.get(id)?.path ?? id));
    const uNames = uIds.map((id) => fileBasename(byId.get(id)?.path ?? id));

    const whyNow =
      pIds.length === 0
        ? `Zero dependencies — safe foundation in layer "${m.layer}" to build first.`
        : uIds.length === 0
          ? `Culminating consumer in "${m.layer}" — builds on ${pNames.join(", ")}.`
          : `Builds on ${pNames.join(", ")} to unlock ${uNames.join(", ")}.`;

    return {
      id: m.id,
      step: idx + 1,
      layer: layerCompress.get(stepLayer.get(m.id) ?? 0) ?? 0,
      name: fileBasename(m.path),
      path: m.path,
      roleLabel: ROLE_LABELS[m.role],
      summary: m.intent,
      whyNow,
      prerequisites: pIds,
      unlocks: uIds,
    };
  });

  return {
    repository: blueprint.title,
    revision: blueprint.updatedAt,
    level: "feature",
    title: blueprint.title,
    subtitle: `${steps.length} planned ${steps.length === 1 ? "module" : "modules"} across ${blueprint.layers.length} layers`,
    maxLayer: Math.max(0, distinctLayers.length - 1),
    steps,
    edges,
  };
}

/**
 * Reconciles an ArchitectureBlueprint against the live static ProjectIndex:
 * classifies every planned module as planned / partial / implemented,
 * checks planned supply links, flags unplanned file drift, checks boundary rules,
 * and computes the next recommended module to build.
 */
export function reconcileBlueprint(
  blueprint: ArchitectureBlueprint,
  index: ProjectIndex,
): BlueprintReconciliation {
  const byPathLower = new Map(index.modules.map((m) => [normalizePath(m.path).toLowerCase(), m]));
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const matchedActualIds = new Set<string>();
  const bpToActual = new Map<string, (typeof index.modules)[number]>();

  for (const mod of blueprint.modules) {
    const actual = byPathLower.get(normalizePath(mod.path).toLowerCase());
    if (actual) {
      bpToActual.set(mod.id, actual);
      matchedActualIds.add(actual.id);
    }
  }

  // Build actual provider -> consumer edges
  const actualEdgeSet = new Set<string>();
  for (const consumer of index.modules) {
    for (const dep of consumer.dependencies) {
      if (dep.target && dep.target !== consumer.id) {
        actualEdgeSet.add(`${dep.target}->${consumer.id}`);
      }
    }
  }

  // Reconcile links first so module readiness / completeness can check links too
  const links: ReconciledBlueprintLink[] = blueprint.links.map((link) => {
    const provActual = bpToActual.get(link.from);
    const consActual = bpToActual.get(link.to);
    if (!provActual || !consActual) {
      return { link, status: "planned" };
    }
    const exists = actualEdgeSet.has(`${provActual.id}->${consActual.id}`);
    return { link, status: exists ? "implemented" : "missing" };
  });

  const missingIncomingLinks = new Map<string, number>();
  for (const rl of links) {
    if (rl.status === "missing") {
      missingIncomingLinks.set(rl.link.to, (missingIncomingLinks.get(rl.link.to) ?? 0) + 1);
    }
  }

  const prereqsByMod = new Map<string, string[]>();
  for (const m of blueprint.modules) prereqsByMod.set(m.id, []);
  for (const l of blueprint.links) prereqsByMod.get(l.to)?.push(l.from);

  // First pass: determine module status
  const statusMap = new Map<string, BlueprintModuleStatus>();
  const interim = blueprint.modules.map((mod) => {
    const actual = bpToActual.get(mod.id);
    const expectedFunctions = (mod.functions ?? []).map((f) => f.name);
    const expectedExports = [...(mod.exports ?? [])];

    if (!actual) {
      statusMap.set(mod.id, "planned");
      return {
        module: mod,
        status: "planned" as BlueprintModuleStatus,
        matchedModuleId: null,
        matchedPath: null,
        expectedFunctions,
        implementedFunctions: [] as string[],
        missingFunctions: expectedFunctions,
        expectedExports,
        missingExports: expectedExports,
      };
    }

    const actualSymbolNames = new Set(actual.symbols.map((s) => s.name));
    const actualExportNames = new Set(actual.exports.map((e) => e.name));

    const implementedFunctions = expectedFunctions.filter(
      (name) => actualSymbolNames.has(name) || actualExportNames.has(name),
    );
    const missingFunctions = expectedFunctions.filter(
      (name) => !actualSymbolNames.has(name) && !actualExportNames.has(name),
    );
    const missingExports = expectedExports.filter(
      (name) => !actualExportNames.has(name) && !actualSymbolNames.has(name),
    );
    const hasMissingLink = (missingIncomingLinks.get(mod.id) ?? 0) > 0;
    const isEmptyStub = actual.symbols.length === 0 && actual.exports.length === 0;

    const status: BlueprintModuleStatus =
      missingFunctions.length === 0 &&
      missingExports.length === 0 &&
      !hasMissingLink &&
      !isEmptyStub
        ? "implemented"
        : "partial";

    statusMap.set(mod.id, status);
    return {
      module: mod,
      status,
      matchedModuleId: actual.id,
      matchedPath: actual.path,
      expectedFunctions,
      implementedFunctions,
      missingFunctions,
      expectedExports,
      missingExports,
    };
  });

  const modules: ReconciledBlueprintModule[] = interim.map((item) => {
    const pIds = prereqsByMod.get(item.module.id) ?? [];
    const readyToBuild =
      item.status !== "implemented" && pIds.every((pid) => statusMap.get(pid) === "implemented");
    return { ...item, readyToBuild };
  });

  // Unplanned files in actual repo
  const unplanned: UnplannedModuleDrift[] = index.modules
    .filter((m) => !matchedActualIds.has(m.id))
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((m) => ({
      moduleId: m.id,
      path: m.path,
      symbolCount: m.symbols.length,
    }));

  // Evaluate blueprint boundary rules against actual edges
  const violations: BlueprintRuleViolation[] = [];
  const layerByActualId = new Map<string, string>();
  for (const mod of blueprint.modules) {
    const actual = bpToActual.get(mod.id);
    if (actual) layerByActualId.set(actual.id, mod.layer);
  }
  for (const consumer of index.modules) {
    const consLayer = layerByActualId.get(consumer.id) ?? folderPrefix(consumer.path);
    for (const dep of consumer.dependencies) {
      if (!dep.target || dep.target === consumer.id) continue;
      const provider = byId.get(dep.target);
      if (!provider) continue;
      const provLayer = layerByActualId.get(provider.id) ?? folderPrefix(provider.path);
      for (const rule of blueprint.rules) {
        if (
          matchesPrefix(consumer.path, consLayer, rule.from) &&
          matchesPrefix(provider.path, provLayer, rule.to)
        ) {
          violations.push({
            rule,
            consumerPath: consumer.path,
            providerPath: provider.path,
          });
        }
      }
    }
  }

  // Pick next recommended module using build sequence order
  const seq = blueprintToBuildSequence(blueprint);
  const recById = new Map(modules.map((m) => [m.module.id, m]));
  let nextRecommendedId: string | null = null;
  for (const step of seq.steps) {
    const rec = recById.get(step.id);
    if (rec && rec.status !== "implemented" && rec.readyToBuild) {
      nextRecommendedId = step.id;
      break;
    }
  }
  if (!nextRecommendedId) {
    for (const step of seq.steps) {
      const rec = recById.get(step.id);
      if (rec && rec.status !== "implemented") {
        nextRecommendedId = step.id;
        break;
      }
    }
  }

  const totalPlanned = modules.length;
  const implementedCount = modules.filter((m) => m.status === "implemented").length;
  const partialCount = modules.filter((m) => m.status === "partial").length;
  const plannedCount = modules.filter((m) => m.status === "planned").length;
  const completionPercent =
    totalPlanned === 0 ? 0 : Math.round((implementedCount / totalPlanned) * 100);

  return {
    totalPlanned,
    implementedCount,
    partialCount,
    plannedCount,
    unplannedCount: unplanned.length,
    completionPercent,
    modules,
    links,
    unplanned,
    violations,
    nextRecommendedId,
  };
}

/**
 * Formats a concise, copy-ready Markdown implementation brief for any AI coding agent,
 * ordered strictly from foundations to entry points with contracts and guardrails.
 */
export function formatBlueprintAgentBrief(
  blueprint: ArchitectureBlueprint,
  reconciliation?: BlueprintReconciliation,
): string {
  const seq = blueprintToBuildSequence(blueprint);
  const modById = new Map(blueprint.modules.map((m) => [m.id, m]));
  const recById = new Map(reconciliation?.modules.map((m) => [m.module.id, m]) ?? []);
  const lines: string[] = [];

  lines.push(`# Architecture Blueprint — ${blueprint.title}`);
  if (blueprint.description) lines.push("", blueprint.description);
  if (reconciliation) {
    lines.push(
      "",
      `Progress: **${reconciliation.implementedCount}/${reconciliation.totalPlanned} implemented (${reconciliation.completionPercent}%)** · ${reconciliation.partialCount} partial · ${reconciliation.plannedCount} planned · ${reconciliation.unplannedCount} unplanned files · ${reconciliation.violations.length} rule violations.`,
    );
  }

  lines.push("", "## Build Order (Foundations → Entry Points)");
  if (seq.steps.length === 0) {
    lines.push("_No modules planned yet._");
  }
  for (const step of seq.steps) {
    const mod = modById.get(step.id);
    if (!mod) continue;
    const rec = recById.get(step.id);
    const statusTag = rec
      ? rec.status === "implemented"
        ? " [IMPLEMENTED]"
        : rec.status === "partial"
          ? " [PARTIAL]"
          : rec.readyToBuild
            ? " [NEXT — READY]"
            : " [PLANNED]"
      : "";
    lines.push(
      "",
      `### Step ${step.step}: \`${mod.path}\` (${step.roleLabel}, layer: \`${mod.layer}\`)${statusTag}`,
      `- **Intent**: ${mod.intent}`,
    );
    if (step.prerequisites.length > 0) {
      const deps = step.prerequisites.map((id) => `\`${modById.get(id)?.path ?? id}\``).join(", ");
      lines.push(`- **Imports from (prerequisites)**: ${deps}`);
    }
    if (mod.exports && mod.exports.length > 0) {
      lines.push(`- **Public exports**: ${mod.exports.map((e) => `\`${e}\``).join(", ")}`);
    }
    if (mod.functions && mod.functions.length > 0) {
      lines.push("- **Planned functions**:");
      for (const fn of mod.functions) {
        const sig = fn.signature ? ` — \`${fn.signature}\`` : "";
        lines.push(`  - \`${fn.name}\`${sig}: ${fn.intent}`);
      }
    }
    if (rec && rec.missingFunctions.length > 0 && rec.status === "partial") {
      lines.push(
        `- **Missing functions**: ${rec.missingFunctions.map((f) => `\`${f}\``).join(", ")}`,
      );
    }
  }

  if (blueprint.rules.length > 0) {
    lines.push("", "## Architectural Guardrails (Must Not Violate)");
    for (const rule of blueprint.rules) {
      lines.push(`- **Forbid** \`${rule.from}\` ↛ \`${rule.to}\` — ${rule.reason}`);
    }
  }

  lines.push(
    "",
    "## Verification",
    "After implementing each step, call `codemap_blueprint_verify` (or refresh CodeMap) to verify planned contracts, supply links, and zero boundary violations.",
  );

  return lines.join("\n");
}
