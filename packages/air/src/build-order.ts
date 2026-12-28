import { buildFeatureEvolution } from "./feature-map.js";
import { directoryOf } from "./folders.js";
import { type ArchitectureIntent, groupKeyOf } from "./intent.js";
import type { ProjectIndex } from "./project.js";
import type { PythonFileLogic } from "./python.js";

export type BuildLevel = "system" | "area" | "feature" | "file";

export interface BuildEdge {
  readonly from: string;
  readonly to: string;
  readonly count: number;
}

export interface BuildStep {
  readonly id: string;
  readonly step: number;
  readonly layer: number;
  readonly name: string;
  readonly path: string;
  readonly roleLabel: string;
  readonly summary: string;
  readonly whyNow: string;
  readonly prerequisites: readonly string[];
  readonly unlocks: readonly string[];
  readonly drillKind?: "area" | "file" | "function";
  readonly drillId?: string;
  readonly fileId?: string;
}

export interface BuildSequence {
  readonly repository: string;
  readonly revision: string;
  readonly level: BuildLevel;
  readonly title: string;
  readonly subtitle: string;
  readonly maxLayer: number;
  readonly steps: readonly BuildStep[];
  readonly edges: readonly BuildEdge[];
}

export interface ChallengeResult {
  readonly ok: boolean;
  readonly candidateId: string;
  readonly missingPrerequisites: readonly string[];
  readonly message: string;
}

function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

interface RawNode {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly roleLabel: string;
  readonly summary: string;
  readonly rankHint: number; // lower = earlier tie-breaker
  readonly drillKind?: "area" | "file" | "function";
  readonly drillId?: string;
  readonly fileId?: string;
}

/**
 * Deterministic cycle-safe topological build ordering (Kahn layering).
 * Produces a natural ground-up sequence: zero-dependency foundations first,
 * followed by each layer whose prerequisites are already built.
 */
function orderNodes(
  nodes: readonly RawNode[],
  edges: readonly BuildEdge[],
  level: BuildLevel,
): { steps: BuildStep[]; maxLayer: number } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const prereqs = new Map<string, Set<string>>();
  const unlocks = new Map<string, Set<string>>();

  for (const n of nodes) {
    prereqs.set(n.id, new Set());
    unlocks.set(n.id, new Set());
  }
  for (const e of edges) {
    if (e.from === e.to || !byId.has(e.from) || !byId.has(e.to)) continue;
    prereqs.get(e.to)?.add(e.from);
    unlocks.get(e.from)?.add(e.to);
  }

  const placed = new Set<string>();
  const layerOf = new Map<string, number>();
  const orderedIds: string[] = [];

  while (placed.size < nodes.length) {
    const ready = nodes.filter(
      (n) => !placed.has(n.id) && [...(prereqs.get(n.id) ?? [])].every((p) => placed.has(p)),
    );

    if (ready.length > 0) {
      ready.sort(
        (a, b) =>
          a.rankHint - b.rankHint ||
          (unlocks.get(b.id)?.size ?? 0) - (unlocks.get(a.id)?.size ?? 0) ||
          a.path.localeCompare(b.path),
      );
      for (const item of ready) {
        const deps = [...(prereqs.get(item.id) ?? [])];
        const lyr = deps.length ? Math.max(...deps.map((d) => layerOf.get(d) ?? 0)) + 1 : 0;
        layerOf.set(item.id, lyr);
        placed.add(item.id);
        orderedIds.push(item.id);
      }
    } else {
      // Cycle breaker: pick the unplaced node with the fewest unsatisfied prerequisites and highest unlocks.
      const remaining = nodes.filter((n) => !placed.has(n.id));
      remaining.sort((a, b) => {
        const remA = [...(prereqs.get(a.id) ?? [])].filter((p) => !placed.has(p)).length;
        const remB = [...(prereqs.get(b.id) ?? [])].filter((p) => !placed.has(p)).length;
        return (
          remA - remB ||
          a.rankHint - b.rankHint ||
          (unlocks.get(b.id)?.size ?? 0) - (unlocks.get(a.id)?.size ?? 0) ||
          a.path.localeCompare(b.path)
        );
      });
      const pick = remaining[0];
      if (!pick) break;
      const builtDeps = [...(prereqs.get(pick.id) ?? [])].filter((p) => placed.has(p));
      const lyr = builtDeps.length ? Math.max(...builtDeps.map((d) => layerOf.get(d) ?? 0)) + 1 : 0;
      layerOf.set(pick.id, lyr);
      placed.add(pick.id);
      orderedIds.push(pick.id);
    }
  }

  // Sort final step sequence cleanly by layer, then rankHint, then unlocks count.
  orderedIds.sort((aId, bId) => {
    const la = layerOf.get(aId) ?? 0;
    const lb = layerOf.get(bId) ?? 0;
    if (la !== lb) return la - lb;
    const a = byId.get(aId);
    const b = byId.get(bId);
    return (
      (a?.rankHint ?? 0) - (b?.rankHint ?? 0) ||
      (unlocks.get(bId)?.size ?? 0) - (unlocks.get(aId)?.size ?? 0) ||
      (a?.path ?? "").localeCompare(b?.path ?? "")
    );
  });

  const maxLayer = Math.max(0, ...layerOf.values());
  const unitWord = level === "system" ? "area" : level === "file" ? "function" : "file";

  const steps: BuildStep[] = orderedIds.map((id, idx) => {
    const node = byId.get(id);
    const depIds = [...(prereqs.get(id) ?? [])];
    const unlockIds = [...(unlocks.get(id) ?? [])];
    const depNames = depIds.slice(0, 3).map((d) => byId.get(d)?.name ?? basename(d));
    const unlockNames = unlockIds.slice(0, 3).map((u) => byId.get(u)?.name ?? basename(u));

    let whyNow: string;
    if (depIds.length === 0 && unlockIds.length > 0) {
      whyNow = `Start here — zero internal prerequisites, and building it unlocks ${unlockNames.join(", ")}${unlockIds.length > 3 ? ` (+${unlockIds.length - 3} more)` : ""}.`;
    } else if (depIds.length === 0) {
      whyNow = `Self-contained ${unitWord} with no internal dependencies — safe to implement at any early stage.`;
    } else if (unlockIds.length === 0) {
      whyNow = `Final consumer layer — builds on ${depNames.join(", ")}${depIds.length > 3 ? ` (+${depIds.length - 3} more)` : ""} to deliver the end-user surface.`;
    } else {
      whyNow = `Ready now that ${depNames.join(", ")}${depIds.length > 3 ? ` (+${depIds.length - 3})` : ""} ${depIds.length === 1 ? "exists" : "exist"}; this bridges them into ${unlockNames.join(", ")}${unlockIds.length > 3 ? ` (+${unlockIds.length - 3})` : ""}.`;
    }

    return {
      id,
      step: idx + 1,
      layer: layerOf.get(id) ?? 0,
      name: node?.name ?? basename(id),
      path: node?.path ?? id,
      roleLabel: node?.roleLabel ?? "Module",
      summary: node?.summary ?? "",
      whyNow,
      prerequisites: depIds,
      unlocks: unlockIds,
      ...(node?.drillKind ? { drillKind: node.drillKind } : {}),
      ...(node?.drillId ? { drillId: node.drillId } : {}),
      ...(node?.fileId ? { fileId: node.fileId } : {}),
    };
  });

  return { steps, maxLayer };
}

/**
 * Level 1 Build Order: Reconstruct the entire platform area-by-area from foundations up to apps & tests.
 */
export function buildSystemOrder(index: ProjectIndex, intent: ArchitectureIntent): BuildSequence {
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const kindRank: Record<string, number> = {
    foundation: 0,
    engine: 1,
    package: 2,
    app: 3,
    tests: 4,
    benchmarks: 5,
  };

  const nodes: RawNode[] = Object.values(intent.groups).map((g) => ({
    id: g.key,
    name: g.name,
    path: g.key,
    roleLabel: g.roleLabel,
    summary: g.summary,
    rankHint: kindRank[g.kind] ?? 2,
    drillKind: "area",
    drillId: g.key,
  }));

  const edgeCounts = new Map<string, number>();
  for (const mod of index.modules) {
    const consumer = groupKeyOf(mod);
    for (const dep of mod.dependencies) {
      if (!dep.target) continue;
      const target = byId.get(dep.target);
      if (!target) continue;
      const provider = groupKeyOf(target);
      if (provider === consumer) continue;
      const key = `${provider}\0${consumer}`;
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    }
  }

  const edges: BuildEdge[] = [...edgeCounts.entries()].map(([k, count]) => {
    const [from = "", to = ""] = k.split("\0");
    return { from, to, count };
  });

  const { steps, maxLayer } = orderNodes(nodes, edges, "system");
  return {
    repository: index.repository,
    revision: index.revision,
    level: "system",
    title: `Reconstruct ${index.repository} from scratch`,
    subtitle: `${plural(steps.length, "area")} across ${plural(maxLayer + 1, "layer")} — Foundations → Apps`,
    maxLayer,
    steps,
    edges,
  };
}

/**
 * Level 2 Build Order: Reconstruct every file inside one package/area from leaf contracts to main exports.
 */
export function buildAreaFileOrder(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  groupKey: string,
): BuildSequence {
  const members = index.modules.filter((m) => groupKeyOf(m) === groupKey);
  const memberSet = new Set(members.map((m) => m.id));
  const roleRank: Record<string, number> = {
    utility: 0,
    module: 1,
    "core-hub": 2,
    "main-export": 3,
    "entry-point": 4,
    test: 5,
    benchmark: 6,
  };

  const nodes: RawNode[] = members.map((m) => {
    const info = intent.modules[m.id];
    return {
      id: m.id,
      name: basename(m.path),
      path: m.path,
      roleLabel: info?.roleLabel ?? "Module",
      summary: info?.intent ?? `${directoryOf(m.path)}/`,
      rankHint: roleRank[info?.role ?? "module"] ?? 1,
      drillKind: "file",
      drillId: m.id,
      fileId: m.id,
    };
  });

  const edgeCounts = new Map<string, number>();
  for (const mod of members) {
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === mod.id || !memberSet.has(dep.target)) continue;
      const key = `${dep.target}\0${mod.id}`;
      edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
    }
  }

  const edges: BuildEdge[] = [...edgeCounts.entries()].map(([k, count]) => {
    const [from = "", to = ""] = k.split("\0");
    return { from, to, count };
  });

  const groupName = intent.groups[groupKey]?.name ?? groupKey;
  const { steps, maxLayer } = orderNodes(nodes, edges, "area");
  return {
    repository: index.repository,
    revision: index.revision,
    level: "area",
    title: `Build ${groupName} file-by-file`,
    subtitle: `${plural(steps.length, "file")} inside ${groupKey}/ — leaf contracts first, entry points last`,
    maxLayer,
    steps,
    edges,
  };
}

/**
 * Feature Build Order: Reconstruct a single Platform Feature end-to-end from ground up.
 */
export function buildFeatureBuildOrder(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  rootModuleId: string,
  title?: string,
): BuildSequence {
  const evo = buildFeatureEvolution(index, rootModuleId, intent, title);
  const nodes: RawNode[] = evo.modules.map((m) => ({
    id: m.moduleId,
    name: basename(m.path),
    path: m.path,
    roleLabel: m.roleLabel,
    summary: m.narrative,
    rankHint: m.stage === "foundation" ? 0 : m.stage === "evolution" ? 1 : 2,
    drillKind: "file",
    drillId: m.moduleId,
    fileId: m.moduleId,
  }));

  const edges: BuildEdge[] = evo.edges.map((e) => ({
    from: e.from,
    to: e.to,
    count: e.count,
  }));

  const { steps, maxLayer } = orderNodes(nodes, edges, "feature");
  return {
    repository: index.repository,
    revision: index.revision,
    level: "feature",
    title: `Build "${evo.title}" from scratch`,
    subtitle: `${plural(steps.length, "file")} across ${plural(evo.folders.length, "folder")} → lands in ${basename(evo.rootPath)}`,
    maxLayer,
    steps,
    edges,
  };
}

/**
 * Level 3 Build Order: Reconstruct every function inside a single file from leaf helpers up to top-level callers.
 */
export function buildFunctionOrder(
  filePath: string,
  fileId: string,
  logic: Pick<PythonFileLogic, "repository" | "revision" | "functions" | "internalEdges">,
): BuildSequence {
  const nodes: RawNode[] = logic.functions.map((fn) => {
    const parts: string[] = [];
    if (fn.summary.branches) parts.push(plural(fn.summary.branches, "decision"));
    if (fn.summary.calls) parts.push(plural(fn.summary.calls, "call"));
    if (fn.summary.returns) parts.push(plural(fn.summary.returns, "return"));
    return {
      id: fn.id,
      name: `${fn.name}()`,
      path: `${basename(filePath)}#${fn.name}`,
      roleLabel: fn.calls.length === 0 ? "Leaf Helper" : "Orchestrator",
      summary: parts.length ? parts.join(" · ") : "Straight-line helper",
      rankHint: fn.calls.length === 0 ? 0 : 1,
      drillKind: "function",
      drillId: fn.id,
      fileId,
    };
  });

  // Callee (provider) MUST be built before Caller (consumer)!
  const edges: BuildEdge[] = logic.internalEdges.map((e) => ({
    from: e.to,
    to: e.from,
    count: e.count,
  }));

  const { steps, maxLayer } = orderNodes(nodes, edges, "file");
  return {
    repository: logic.repository,
    revision: logic.revision,
    level: "file",
    title: `Build ${basename(filePath)} function-by-function`,
    subtitle: `${plural(steps.length, "function")} — leaf helpers first, orchestrators last`,
    maxLayer,
    steps,
    edges,
  };
}

/**
 * Evaluates a learner's pick in Challenge Mode:
 * Accepts ANY unbuilt item whose prerequisites are all already built (honoring true partial order!),
 * or returns exact missing prerequisites explaining why this piece cannot be built yet.
 */
export function evaluateChallengePick(
  sequence: BuildSequence,
  builtIds: ReadonlySet<string>,
  candidateId: string,
): ChallengeResult {
  const byId = new Map(sequence.steps.map((s) => [s.id, s]));
  const candidate = byId.get(candidateId);
  if (!candidate) {
    return {
      ok: false,
      candidateId,
      missingPrerequisites: [],
      message: "Unknown build target.",
    };
  }
  if (builtIds.has(candidateId)) {
    return {
      ok: true,
      candidateId,
      missingPrerequisites: [],
      message: `${candidate.name} is already built.`,
    };
  }

  // Check if any cycle-free prerequisite is missing.
  // If ALL remaining unbuilt nodes are in a cycle, allow any node with the minimum remaining prereqs.
  const missing = candidate.prerequisites.filter((p) => !builtIds.has(p));
  if (missing.length === 0) {
    return {
      ok: true,
      candidateId,
      missingPrerequisites: [],
      message: `Great engineering call! ${candidate.name} is ready now — ${candidate.whyNow}`,
    };
  }

  const anyZeroMissing = sequence.steps.some(
    (s) => !builtIds.has(s.id) && s.prerequisites.every((p) => builtIds.has(p)),
  );
  if (!anyZeroMissing) {
    // Only cyclic items remain — allow breaking the cycle cleanly.
    return {
      ok: true,
      candidateId,
      missingPrerequisites: [],
      message: `Cycle resolved by starting with ${candidate.name}. ${candidate.whyNow}`,
    };
  }

  const missingNames = missing.slice(0, 3).map((id) => byId.get(id)?.name ?? basename(id));
  const extra = missing.length > 3 ? ` (+${missing.length - 3} more)` : "";
  return {
    ok: false,
    candidateId,
    missingPrerequisites: missing,
    message: `Not yet — ${candidate.name} depends on ${missingNames.join(", ")}${extra}, which ${missing.length === 1 ? "hasn't" : "haven't"} been built yet.`,
  };
}
