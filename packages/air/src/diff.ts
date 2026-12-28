import {
  discoverPlatformFeatures,
  type FeatureCategory,
  featureEvolutionLimit,
} from "./feature-map.js";
import { directoryOf } from "./folders.js";
import { type BoundaryRule, type BoundaryViolation, evaluateGuardrails } from "./guardrails.js";
import { analyzeArchitectureIntent, groupKeyOf } from "./intent.js";
import type { IndexedModule, ProjectIndex } from "./project.js";

export type DiffStatus = "added" | "modified" | "removed";

export interface ModuleDiff {
  readonly id: string;
  readonly path: string;
  readonly folder: string;
  readonly group: string;
  readonly status: DiffStatus;
  readonly symbolsAdded: readonly string[];
  readonly symbolsRemoved: readonly string[];
  readonly exportsAdded: readonly string[];
  readonly exportsRemoved: readonly string[];
  readonly incomingAdded: number;
  readonly incomingRemoved: number;
  readonly outgoingAdded: number;
  readonly outgoingRemoved: number;
  readonly lengthDelta: number;
  readonly summary: string;
}

export interface EdgeDiff {
  readonly from: string;
  readonly to: string;
  readonly fromPath: string;
  readonly toPath: string;
  readonly status: "added" | "removed";
  readonly kind: "import" | "re-export";
  readonly crossFolder: boolean;
  readonly crossGroup: boolean;
}

export interface ImpactedFeature {
  readonly id: string;
  readonly title: string;
  readonly category: FeatureCategory;
  readonly moduleId: string;
  readonly filePath: string;
  readonly folder: string;
  readonly changedDirect: boolean;
  readonly changedUpstreamCount: number;
  readonly changedFiles: readonly string[];
  readonly summary: string;
}

export interface ArchitectureDiff {
  readonly repository: string;
  readonly baseLabel: string;
  readonly baseRevision: string;
  readonly currentLabel: string;
  readonly currentRevision: string;
  readonly evidence: "static";
  readonly counts: {
    readonly modulesAdded: number;
    readonly modulesModified: number;
    readonly modulesRemoved: number;
    readonly edgesAdded: number;
    readonly edgesRemoved: number;
    readonly newCrossFolderEdges: number;
    readonly newCrossGroupEdges: number;
    readonly impactedFeatures: number;
    readonly newBoundaryViolations: number;
  };
  readonly summary: string;
  readonly modules: readonly ModuleDiff[];
  readonly edges: readonly EdgeDiff[];
  readonly impactedFeatures: readonly ImpactedFeature[];
  readonly newBoundaryViolations: readonly BoundaryViolation[];
}

function basename(path: string) {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

function moduleSignature(mod: IndexedModule): string {
  const deps = mod.dependencies
    .map((d) => `${d.kind}:${d.target ?? d.specifier}:${d.typeOnly ? "t" : "v"}`)
    .sort()
    .join("|");
  const syms = mod.symbols
    .map(
      (s) =>
        `${s.name}:${s.declarations.map((d) => `${d.kind}@${d.range.start}-${d.range.end}`).join(",")}`,
    )
    .sort()
    .join("|");
  const exps = mod.exports
    .map((e) => `${e.name}:${e.target ?? ""}`)
    .sort()
    .join("|");
  return `${mod.length}#${mod.references.length}#${deps}#${syms}#${exps}`;
}

function dependencyEdgeKey(providerId: string, consumerId: string, kind: "import" | "re-export") {
  return `${providerId}\0${consumerId}\0${kind}`;
}

/**
 * Deterministically compares two ProjectIndex revisions (e.g. git base ref vs working tree)
 * to compute added/modified/removed modules, added/removed supply edges (including new
 * cross-folder/cross-package crossings), and impacted Platform Features.
 */
export function diffArchitectures(
  baseIndex: ProjectIndex,
  currentIndex: ProjectIndex,
  baseLabel: string,
  currentLabel = "Current",
  boundaries: readonly BoundaryRule[] = [],
): ArchitectureDiff {
  const baseById = new Map(baseIndex.modules.map((m) => [m.id, m]));
  const curById = new Map(currentIndex.modules.map((m) => [m.id, m]));

  // Build resolved supply-edge sets (provider -> consumer) for both revisions.
  type EdgeInfo = {
    providerId: string;
    consumerId: string;
    providerPath: string;
    consumerPath: string;
    providerFolder: string;
    consumerFolder: string;
    providerGroup: string;
    consumerGroup: string;
    kind: "import" | "re-export";
  };

  const collectEdges = (index: ProjectIndex, map: ReadonlyMap<string, IndexedModule>) => {
    const set = new Map<string, EdgeInfo>();
    for (const mod of index.modules) {
      for (const dep of mod.dependencies) {
        if (!dep.target || dep.target === mod.id) continue;
        const target = map.get(dep.target);
        if (!target) continue;
        const key = dependencyEdgeKey(target.id, mod.id, dep.kind);
        if (!set.has(key)) {
          set.set(key, {
            providerId: target.id,
            consumerId: mod.id,
            providerPath: target.path,
            consumerPath: mod.path,
            providerFolder: directoryOf(target.path),
            consumerFolder: directoryOf(mod.path),
            providerGroup: groupKeyOf(target),
            consumerGroup: groupKeyOf(mod),
            kind: dep.kind,
          });
        }
      }
    }
    return set;
  };

  const baseEdges = collectEdges(baseIndex, baseById);
  const curEdges = collectEdges(currentIndex, curById);

  const edgeDiffs: EdgeDiff[] = [];
  const inAdded = new Map<string, number>();
  const inRemoved = new Map<string, number>();
  const outAdded = new Map<string, number>();
  const outRemoved = new Map<string, number>();

  for (const [key, info] of curEdges) {
    if (!baseEdges.has(key)) {
      edgeDiffs.push({
        from: info.providerId,
        to: info.consumerId,
        fromPath: info.providerPath,
        toPath: info.consumerPath,
        status: "added",
        kind: info.kind,
        crossFolder: info.providerFolder !== info.consumerFolder,
        crossGroup: info.providerGroup !== info.consumerGroup,
      });
      // provider supplies consumer -> provider's incoming consumer count grows, consumer's outgoing dep count grows.
      inAdded.set(info.providerId, (inAdded.get(info.providerId) ?? 0) + 1);
      outAdded.set(info.consumerId, (outAdded.get(info.consumerId) ?? 0) + 1);
    }
  }
  for (const [key, info] of baseEdges) {
    if (!curEdges.has(key)) {
      edgeDiffs.push({
        from: info.providerId,
        to: info.consumerId,
        fromPath: info.providerPath,
        toPath: info.consumerPath,
        status: "removed",
        kind: info.kind,
        crossFolder: info.providerFolder !== info.consumerFolder,
        crossGroup: info.providerGroup !== info.consumerGroup,
      });
      inRemoved.set(info.providerId, (inRemoved.get(info.providerId) ?? 0) + 1);
      outRemoved.set(info.consumerId, (outRemoved.get(info.consumerId) ?? 0) + 1);
    }
  }

  edgeDiffs.sort(
    (a, b) =>
      Number(b.crossGroup) - Number(a.crossGroup) ||
      Number(b.crossFolder) - Number(a.crossFolder) ||
      a.status.localeCompare(b.status) ||
      a.fromPath.localeCompare(b.fromPath) ||
      a.toPath.localeCompare(b.toPath),
  );

  const moduleDiffs: ModuleDiff[] = [];
  const changedIds = new Set<string>();

  for (const cur of currentIndex.modules) {
    const prev = baseById.get(cur.id);
    if (!prev) {
      changedIds.add(cur.id);
      const syms = cur.symbols.map((s) => s.name);
      const exps = cur.exports.map((e) => e.name);
      moduleDiffs.push({
        id: cur.id,
        path: cur.path,
        folder: directoryOf(cur.path),
        group: groupKeyOf(cur),
        status: "added",
        symbolsAdded: syms,
        symbolsRemoved: [],
        exportsAdded: exps,
        exportsRemoved: [],
        incomingAdded: inAdded.get(cur.id) ?? 0,
        incomingRemoved: 0,
        outgoingAdded: outAdded.get(cur.id) ?? 0,
        outgoingRemoved: 0,
        lengthDelta: cur.length,
        summary: `New file · ${plural(syms.length, "symbol")}, ${plural(exps.length, "export")}.`,
      });
      continue;
    }

    const prevSig = moduleSignature(prev);
    const curSig = moduleSignature(cur);
    const hasEdgeDelta =
      (inAdded.get(cur.id) ?? 0) > 0 ||
      (inRemoved.get(cur.id) ?? 0) > 0 ||
      (outAdded.get(cur.id) ?? 0) > 0 ||
      (outRemoved.get(cur.id) ?? 0) > 0;
    if (prevSig === curSig && !hasEdgeDelta) continue;

    changedIds.add(cur.id);
    const prevSyms = new Set(prev.symbols.map((s) => s.name));
    const curSyms = new Set(cur.symbols.map((s) => s.name));
    const symbolsAdded = [...curSyms].filter((n) => !prevSyms.has(n)).sort();
    const symbolsRemoved = [...prevSyms].filter((n) => !curSyms.has(n)).sort();

    const prevExps = new Set(prev.exports.map((e) => e.name));
    const curExps = new Set(cur.exports.map((e) => e.name));
    const exportsAdded = [...curExps].filter((n) => !prevExps.has(n)).sort();
    const exportsRemoved = [...prevExps].filter((n) => !curExps.has(n)).sort();

    const parts: string[] = [];
    if (symbolsAdded.length) parts.push(`+${symbolsAdded.length} sym`);
    if (symbolsRemoved.length) parts.push(`-${symbolsRemoved.length} sym`);
    if (exportsAdded.length) parts.push(`+${exportsAdded.length} exp`);
    if (exportsRemoved.length) parts.push(`-${exportsRemoved.length} exp`);
    const depsDelta = (outAdded.get(cur.id) ?? 0) + (inAdded.get(cur.id) ?? 0);
    if (depsDelta) parts.push(`+${depsDelta} link${depsDelta === 1 ? "" : "s"}`);
    const lengthDelta = cur.length - prev.length;
    if (!parts.length) {
      parts.push(
        lengthDelta === 0
          ? "implementation edited"
          : `${lengthDelta > 0 ? "+" : ""}${lengthDelta} chars`,
      );
    }

    moduleDiffs.push({
      id: cur.id,
      path: cur.path,
      folder: directoryOf(cur.path),
      group: groupKeyOf(cur),
      status: "modified",
      symbolsAdded,
      symbolsRemoved,
      exportsAdded,
      exportsRemoved,
      incomingAdded: inAdded.get(cur.id) ?? 0,
      incomingRemoved: inRemoved.get(cur.id) ?? 0,
      outgoingAdded: outAdded.get(cur.id) ?? 0,
      outgoingRemoved: outRemoved.get(cur.id) ?? 0,
      lengthDelta,
      summary: parts.join(" · "),
    });
  }

  for (const prev of baseIndex.modules) {
    if (curById.has(prev.id)) continue;
    changedIds.add(prev.id);
    moduleDiffs.push({
      id: prev.id,
      path: prev.path,
      folder: directoryOf(prev.path),
      group: groupKeyOf(prev),
      status: "removed",
      symbolsAdded: [],
      symbolsRemoved: prev.symbols.map((s) => s.name),
      exportsAdded: [],
      exportsRemoved: prev.exports.map((e) => e.name),
      incomingAdded: 0,
      incomingRemoved: inRemoved.get(prev.id) ?? 0,
      outgoingAdded: 0,
      outgoingRemoved: outRemoved.get(prev.id) ?? 0,
      lengthDelta: -prev.length,
      summary: `Removed file · ${plural(prev.symbols.length, "symbol")} deleted.`,
    });
  }

  const statusOrder: Record<DiffStatus, number> = { added: 0, modified: 1, removed: 2 };
  moduleDiffs.sort(
    (a, b) => statusOrder[a.status] - statusOrder[b.status] || a.path.localeCompare(b.path),
  );

  // Determine which Platform Features are impacted by any changed module in their upstream closure.
  const currentIntent = analyzeArchitectureIntent(currentIndex);
  const features = discoverPlatformFeatures(currentIndex, currentIntent);
  const impactedFeatures: ImpactedFeature[] = [];

  for (const feat of features) {
    const visited = new Set<string>([feat.moduleId]);
    const queue: string[] = [feat.moduleId];
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      if (!id) continue;
      const mod = curById.get(id);
      if (!mod) continue;
      for (const dep of mod.dependencies) {
        if (!dep.target || !curById.has(dep.target) || visited.has(dep.target)) continue;
        if (visited.size >= featureEvolutionLimit) continue;
        visited.add(dep.target);
        queue.push(dep.target);
      }
    }
    const touched = [...visited].filter((id) => changedIds.has(id));
    if (!touched.length) continue;
    const changedDirect = changedIds.has(feat.moduleId);
    const upstreamChanged = touched.filter((id) => id !== feat.moduleId);
    const changedFiles = touched.map((id) => curById.get(id)?.path ?? id).sort();
    const preview = changedFiles.slice(0, 3).map(basename).join(", ");
    const extra = changedFiles.length > 3 ? ` +${changedFiles.length - 3}` : "";
    const summary =
      changedDirect && upstreamChanged.length
        ? `${basename(feat.filePath)} + ${plural(upstreamChanged.length, "upstream file")} changed (${preview}${extra}).`
        : changedDirect
          ? `Directly modified (${basename(feat.filePath)}).`
          : `${plural(upstreamChanged.length, "upstream file")} feeding this feature changed (${preview}${extra}).`;

    impactedFeatures.push({
      id: feat.id,
      title: feat.title,
      category: feat.category,
      moduleId: feat.moduleId,
      filePath: feat.filePath,
      folder: feat.folder,
      changedDirect,
      changedUpstreamCount: upstreamChanged.length,
      changedFiles,
      summary,
    });
  }

  impactedFeatures.sort(
    (a, b) =>
      Number(b.changedDirect) - Number(a.changedDirect) ||
      b.changedUpstreamCount - a.changedUpstreamCount ||
      a.title.localeCompare(b.title),
  );

  const modulesAdded = moduleDiffs.filter((m) => m.status === "added").length;
  const modulesModified = moduleDiffs.filter((m) => m.status === "modified").length;
  const modulesRemoved = moduleDiffs.filter((m) => m.status === "removed").length;
  const edgesAdded = edgeDiffs.filter((e) => e.status === "added").length;
  const edgesRemoved = edgeDiffs.filter((e) => e.status === "removed").length;
  const newCrossFolderEdges = edgeDiffs.filter((e) => e.status === "added" && e.crossFolder).length;
  const newCrossGroupEdges = edgeDiffs.filter((e) => e.status === "added" && e.crossGroup).length;

  let newBoundaryViolations: BoundaryViolation[] = [];
  if (boundaries.length) {
    const baseReport = evaluateGuardrails(baseIndex, boundaries);
    const curReport = evaluateGuardrails(currentIndex, boundaries);
    const baseKeys = new Set(
      baseReport.violations.map((v) => `${v.ruleIndex}\0${v.fromPath}\0${v.toPath}`),
    );
    newBoundaryViolations = curReport.violations.filter(
      (v) => !baseKeys.has(`${v.ruleIndex}\0${v.fromPath}\0${v.toPath}`),
    );
  }

  const totalChanged = modulesAdded + modulesModified + modulesRemoved;
  const summary = totalChanged
    ? `${plural(totalChanged, "file")} changed (+${modulesAdded} / ~${modulesModified} / -${modulesRemoved}), ${plural(impactedFeatures.length, "feature")} impacted${newCrossFolderEdges ? `, ${plural(newCrossFolderEdges, "new cross-folder link")}` : ""}${newBoundaryViolations.length ? `, ${plural(newBoundaryViolations.length, "new boundary violation")}` : ""}.`
    : `No architectural changes between ${baseLabel} and ${currentLabel}.`;

  return {
    repository: currentIndex.repository,
    baseLabel,
    baseRevision: baseIndex.revision,
    currentLabel,
    currentRevision: currentIndex.revision,
    evidence: "static",
    counts: {
      modulesAdded,
      modulesModified,
      modulesRemoved,
      edgesAdded,
      edgesRemoved,
      newCrossFolderEdges,
      newCrossGroupEdges,
      impactedFeatures: impactedFeatures.length,
      newBoundaryViolations: newBoundaryViolations.length,
    },
    summary,
    modules: moduleDiffs,
    edges: edgeDiffs,
    impactedFeatures,
    newBoundaryViolations,
  };
}
