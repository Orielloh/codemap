import { type ArchitectureIntent, groupKeyOf } from "./intent.js";
import type { ProjectIndex } from "./project.js";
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
