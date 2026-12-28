import { discoverPlatformFeatures, type PlatformFeature } from "./feature-map.js";
import {
  analyzeFolderBoundaries,
  type CohesionGrade,
  directoryOf,
  type FolderAnalysis,
} from "./folders.js";
import { type ArchitectureIntent, analyzeArchitectureIntent } from "./intent.js";
import type { IndexedModule, ProjectIndex, SourceRange } from "./project.js";

export interface MoveProposal {
  readonly moduleId: string;
  readonly targetFolder: string;
}

export interface MoveRecommendation {
  readonly targetFolder: string;
  readonly score: number;
  readonly crossFolderDelta: number;
  readonly targetCohesionBefore: number | null;
  readonly targetCohesionAfter: number | null;
  readonly sourceCohesionBefore: number | null;
  readonly sourceCohesionAfter: number | null;
  readonly rewriteCount: number;
  readonly reason: string;
}

export interface ImportRewrite {
  readonly fileId: string;
  readonly filePath: string;
  readonly fileNewPath: string;
  readonly targetId: string;
  readonly targetNewPath: string;
  readonly kind: "import" | "re-export";
  readonly oldSpecifier: string;
  readonly newSpecifier: string;
  readonly changed: boolean;
  readonly requiresManualReview: boolean;
  readonly note?: string;
  readonly range: SourceRange;
}

export interface FolderCohesionDelta {
  readonly folder: string;
  readonly isNewFolder: boolean;
  readonly filesBefore: number;
  readonly filesAfter: number;
  readonly cohesionBefore: number | null;
  readonly cohesionAfter: number | null;
  readonly gradeBefore: CohesionGrade | null;
  readonly gradeAfter: CohesionGrade | null;
}

export interface PlannedFileMove {
  readonly moduleId: string;
  readonly fromPath: string;
  readonly toPath: string;
  readonly fromFolder: string;
  readonly toFolder: string;
  readonly crossesPackage: boolean;
}

export interface RefactorPlan {
  readonly repository: string;
  readonly revision: string;
  readonly provenance: "deterministic";
  readonly moves: readonly PlannedFileMove[];
  readonly metrics: {
    readonly crossFolderEdgesBefore: number;
    readonly crossFolderEdgesAfter: number;
    readonly crossFolderDelta: number;
    readonly misplacedBefore: number;
    readonly misplacedAfter: number;
    readonly rewritesRequired: number;
    readonly affectedFilesCount: number;
  };
  readonly folderDeltas: readonly FolderCohesionDelta[];
  readonly rewrites: readonly ImportRewrite[];
  readonly impactedFeatures: readonly {
    readonly title: string;
    readonly filePath: string;
    readonly moduleId: string;
  }[];
  readonly warnings: readonly string[];
  readonly summary: string;
}

function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function normalizeTargetFolder(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "");
  if (!cleaned || cleaned === ".") return ".";
  const parts = cleaned.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new Error(`Invalid target folder path: "${raw}"`);
  }
  return parts.join("/");
}

function joinFolderFile(folder: string, fileName: string): string {
  return folder === "." ? fileName : `${folder}/${fileName}`;
}

function packageRootOf(path: string): string {
  const parts = path.split("/");
  if (parts.length >= 2 && (parts[0] === "packages" || parts[0] === "apps")) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? ".";
}

function relativePosix(fromDir: string, toPath: string): string {
  const fromParts = fromDir === "." ? [] : fromDir.split("/");
  const toParts = toPath.split("/");
  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length - 1 &&
    fromParts[common] === toParts[common]
  ) {
    common++;
  }
  const ups = fromParts.length - common;
  const rest = toParts.slice(common);
  if (ups === 0) return `./${rest.join("/")}`;
  return `${"../".repeat(ups)}${rest.join("/")}`;
}

function stripExt(path: string): string {
  return path.replace(/\.(?:[cm]?[jt]sx?|py)$/i, "");
}

function computeRewrittenSpecifier(
  oldSpec: string,
  fromNewPath: string,
  toNewPath: string,
  crossesPackage: boolean,
): { newSpecifier: string; requiresManualReview: boolean; note?: string } {
  // Python imports
  if (fromNewPath.endsWith(".py") && toNewPath.endsWith(".py")) {
    const isPyRelative = oldSpec.startsWith(".");
    const toModule = toNewPath
      .replace(/\/__init__\.py$/, "")
      .replace(/\.py$/, "")
      .replace(/\//g, ".");
    if (!isPyRelative) {
      return { newSpecifier: toModule, requiresManualReview: false };
    }
    const fromDir = directoryOf(fromNewPath);
    const fromParts = fromDir === "." ? [] : fromDir.split("/");
    const toParts = toNewPath
      .replace(/\/__init__\.py$/, "")
      .replace(/\.py$/, "")
      .split("/");
    let common = 0;
    while (
      common < fromParts.length &&
      common < toParts.length &&
      fromParts[common] === toParts[common]
    ) {
      common++;
    }
    const dots = ".".repeat(fromParts.length - common + 1);
    const tail = toParts.slice(common).join(".");
    return { newSpecifier: `${dots}${tail}`, requiresManualReview: false };
  }

  // Relative TS / JS imports (./ or ../)
  if (oldSpec.startsWith("./") || oldSpec.startsWith("../")) {
    const fromDir = directoryOf(fromNewPath);
    const rawRel = relativePosix(fromDir, toNewPath);
    const oldHasJsExt = /\.[cm]?jsx?$/i.test(oldSpec);
    const oldHasTsExt = /\.[cm]?tsx?$/i.test(oldSpec);
    const oldPointsToIndex = /\/index(?:\.[cm]?[jt]sx?)?$/i.test(oldSpec);
    const targetIsIndex = /\/index\.[cm]?[jt]sx?$/i.test(toNewPath);

    let spec = rawRel;
    if (oldHasJsExt) {
      spec = rawRel
        .replace(/\.tsx?$/i, (ext) => (oldSpec.endsWith(".jsx") && ext === ".tsx" ? ".jsx" : ".js"))
        .replace(/\.mts$/i, ".mjs")
        .replace(/\.cts$/i, ".cjs");
    } else if (oldHasTsExt) {
      spec = rawRel;
    } else {
      spec = stripExt(rawRel);
      if (targetIsIndex && !oldPointsToIndex) {
        spec = spec.replace(/\/index$/, "") || ".";
      }
    }
    return {
      newSpecifier: spec,
      requiresManualReview: crossesPackage,
      ...(crossesPackage
        ? { note: "Crosses package boundary — verify workspace exports or tsconfig paths." }
        : {}),
    };
  }

  // Package / alias specifier (e.g., "@codemap/air", "@/utils/x")
  if (crossesPackage) {
    return {
      newSpecifier: oldSpec,
      requiresManualReview: true,
      note: `Non-relative specifier "${oldSpec}" crosses package boundary — update alias or package export.`,
    };
  }
  return { newSpecifier: oldSpec, requiresManualReview: false };
}

function countCrossFolderEdges(
  index: ProjectIndex,
  pathOverride: ReadonlyMap<string, string>,
): number {
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const seen = new Set<string>();
  let cross = 0;
  for (const mod of index.modules) {
    const fromDir = directoryOf(pathOverride.get(mod.id) ?? mod.path);
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === mod.id || !byId.has(dep.target)) continue;
      const pair = `${mod.id}\0${dep.target}`;
      if (seen.has(pair)) continue;
      seen.add(pair);
      const targetMod = byId.get(dep.target);
      if (!targetMod) continue;
      const toDir = directoryOf(pathOverride.get(targetMod.id) ?? targetMod.path);
      if (fromDir !== toDir) cross++;
    }
  }
  return cross;
}

function buildVirtualIndex(
  index: ProjectIndex,
  pathOverride: ReadonlyMap<string, string>,
): ProjectIndex {
  return {
    ...index,
    modules: index.modules.map((m) => {
      const next = pathOverride.get(m.id);
      return next ? { ...m, path: next } : m;
    }),
  };
}

/**
 * Simulates moving one or more modules into new folders on a read-only virtual copy
 * of the architecture graph, computing exact cohesion deltas, import rewrites,
 * impacted platform features, and boundary warnings.
 */
export function simulateFolderRefactor(
  index: ProjectIndex,
  moves: readonly MoveProposal[],
  existingIntent?: ArchitectureIntent,
  existingFolders?: FolderAnalysis,
  existingFeatures?: readonly PlatformFeature[],
): RefactorPlan {
  const intent = existingIntent ?? analyzeArchitectureIntent(index);
  const beforeFolders = existingFolders ?? analyzeFolderBoundaries(index, intent);
  const features = existingFeatures ?? discoverPlatformFeatures(index, intent);
  const byId = new Map<string, IndexedModule>(index.modules.map((m) => [m.id, m]));

  // Deduplicate moves by moduleId (last staged target wins).
  const dedup = new Map<string, string>();
  for (const m of moves) {
    const mod = byId.get(m.moduleId);
    if (!mod) continue;
    const normalized = normalizeTargetFolder(m.targetFolder);
    if (normalized === directoryOf(mod.path)) {
      dedup.delete(m.moduleId);
      continue;
    }
    dedup.set(m.moduleId, normalized);
  }

  const pathOverride = new Map<string, string>();
  const plannedMoves: PlannedFileMove[] = [];
  const warnings: string[] = [];
  const occupiedPaths = new Map<string, string>();
  for (const mod of index.modules) {
    if (!dedup.has(mod.id)) occupiedPaths.set(mod.path, mod.id);
  }

  for (const [moduleId, toFolder] of dedup) {
    const mod = byId.get(moduleId);
    if (!mod) continue;
    const fromFolder = directoryOf(mod.path);
    const toPath = joinFolderFile(toFolder, basename(mod.path));
    if (occupiedPaths.has(toPath)) {
      warnings.push(`Path collision: ${toPath} already exists in the repository.`);
    } else {
      occupiedPaths.set(toPath, moduleId);
    }
    const crossesPackage = packageRootOf(mod.path) !== packageRootOf(toPath);
    if (crossesPackage) {
      warnings.push(
        `Moving ${mod.path} → ${toPath} crosses package boundary (${packageRootOf(mod.path)} → ${packageRootOf(toPath)}).`,
      );
    }
    pathOverride.set(moduleId, toPath);
    plannedMoves.push({
      moduleId,
      fromPath: mod.path,
      toPath,
      fromFolder,
      toFolder,
      crossesPackage,
    });
  }

  const virtualIndex = buildVirtualIndex(index, pathOverride);
  const afterFolders = analyzeFolderBoundaries(virtualIndex);

  const crossBefore = countCrossFolderEdges(index, new Map());
  const crossAfter = countCrossFolderEdges(index, pathOverride);
  const crossDelta = crossAfter - crossBefore;

  // Compute exact import rewrites for every dependency touching any moved module.
  const rewrites: ImportRewrite[] = [];
  const affectedFiles = new Set<string>(plannedMoves.map((m) => m.moduleId));

  for (const mod of index.modules) {
    const fromMoved = pathOverride.has(mod.id);
    const fileNewPath = pathOverride.get(mod.id) ?? mod.path;
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === mod.id) continue;
      const targetMod = byId.get(dep.target);
      if (!targetMod) continue;
      const toMoved = pathOverride.has(targetMod.id);
      if (!fromMoved && !toMoved) continue;

      const targetNewPath = pathOverride.get(targetMod.id) ?? targetMod.path;
      const crossesPkg =
        packageRootOf(mod.path) !== packageRootOf(fileNewPath) ||
        packageRootOf(targetMod.path) !== packageRootOf(targetNewPath);
      const calc = computeRewrittenSpecifier(dep.specifier, fileNewPath, targetNewPath, crossesPkg);
      const changed = calc.newSpecifier !== dep.specifier;
      if (changed || calc.requiresManualReview) {
        affectedFiles.add(mod.id);
        rewrites.push({
          fileId: mod.id,
          filePath: mod.path,
          fileNewPath,
          targetId: targetMod.id,
          targetNewPath,
          kind: dep.kind,
          oldSpecifier: dep.specifier,
          newSpecifier: calc.newSpecifier,
          changed,
          requiresManualReview: calc.requiresManualReview,
          ...(calc.note ? { note: calc.note } : {}),
          range: dep.range,
        });
      }
    }
  }

  // Per-folder cohesion deltas for every source & target folder touched by the plan.
  const touchedFolders = new Set<string>();
  for (const mv of plannedMoves) {
    touchedFolders.add(mv.fromFolder);
    touchedFolders.add(mv.toFolder);
  }
  const folderDeltas: FolderCohesionDelta[] = [...touchedFolders].sort().map((folder) => {
    const b = beforeFolders.folders[folder];
    const a = afterFolders.folders[folder];
    return {
      folder,
      isNewFolder: !b,
      filesBefore: b?.modules.length ?? 0,
      filesAfter: a?.modules.length ?? 0,
      cohesionBefore: b?.cohesion ?? null,
      cohesionAfter: a?.cohesion ?? null,
      gradeBefore: b?.cohesionGrade ?? null,
      gradeAfter: a?.cohesionGrade ?? null,
    };
  });

  // Reverse-impacted Platform Features (transitively downstream of any moved module).
  const consumersByModule = new Map<string, Set<string>>();
  for (const mod of index.modules) {
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === mod.id) continue;
      const set = consumersByModule.get(dep.target) ?? new Set<string>();
      set.add(mod.id);
      consumersByModule.set(dep.target, set);
    }
  }
  const reachable = new Set<string>(plannedMoves.map((m) => m.moduleId));
  const queue = [...reachable];
  for (let i = 0; i < queue.length; i++) {
    const cur = queue[i];
    if (!cur) continue;
    for (const consumer of consumersByModule.get(cur) ?? []) {
      if (!reachable.has(consumer)) {
        reachable.add(consumer);
        queue.push(consumer);
      }
    }
  }
  const impactedFeatures = features
    .filter((f) => reachable.has(f.moduleId))
    .slice(0, 12)
    .map((f) => ({
      title: f.title,
      filePath: f.filePath,
      moduleId: f.moduleId,
    }));

  const rewritesRequired = rewrites.filter((r) => r.changed || r.requiresManualReview).length;
  const crossSummary =
    crossDelta < 0
      ? `reduces cross-folder links by ${Math.abs(crossDelta)}`
      : crossDelta > 0
        ? `adds ${crossDelta} cross-folder ${crossDelta === 1 ? "link" : "links"}`
        : "keeps cross-folder links unchanged";

  const summary = plannedMoves.length
    ? `Moving ${plural(plannedMoves.length, "file")} ${crossSummary}, updates ${plural(rewritesRequired, "import")} across ${plural(affectedFiles.size, "file")}, and touches ${plural(impactedFeatures.length, "platform feature")}.`
    : "No file moves staged yet.";

  return {
    repository: index.repository,
    revision: index.revision,
    provenance: "deterministic",
    moves: plannedMoves,
    metrics: {
      crossFolderEdgesBefore: crossBefore,
      crossFolderEdgesAfter: crossAfter,
      crossFolderDelta: crossDelta,
      misplacedBefore: beforeFolders.misplaced.length,
      misplacedAfter: afterFolders.misplaced.length,
      rewritesRequired,
      affectedFilesCount: affectedFiles.size,
    },
    folderDeltas,
    rewrites,
    impactedFeatures,
    warnings,
    summary,
  };
}

/**
 * Auto-ranks the strongest candidate destination folders for moving a given module,
 * prioritizing cross-folder link reduction, cohesion gains, and minimal import churn.
 */
export function recommendMoveTargets(
  index: ProjectIndex,
  moduleId: string,
  existingIntent?: ArchitectureIntent,
  existingFolders?: FolderAnalysis,
  limit = 5,
): readonly MoveRecommendation[] {
  const intent = existingIntent ?? analyzeArchitectureIntent(index);
  const folders = existingFolders ?? analyzeFolderBoundaries(index, intent);
  const mod = index.modules.find((m) => m.id === moduleId);
  if (!mod) return [];

  const currentFolder = directoryOf(mod.path);
  const byId = new Map(index.modules.map((m) => [m.id, m]));

  // Candidate folders: directly connected neighbor folders + suggested folder (if flagged).
  const candidateFolders = new Set<string>();
  const placement = folders.misplacedByModule[moduleId];
  if (placement) candidateFolders.add(placement.suggestedFolder);

  for (const dep of mod.dependencies) {
    if (!dep.target || dep.target === mod.id) continue;
    const target = byId.get(dep.target);
    if (target) {
      const dir = directoryOf(target.path);
      if (dir !== currentFolder) candidateFolders.add(dir);
    }
  }
  for (const other of index.modules) {
    if (other.id === mod.id) continue;
    if (other.dependencies.some((d) => d.target === mod.id)) {
      const dir = directoryOf(other.path);
      if (dir !== currentFolder) candidateFolders.add(dir);
    }
  }

  // Fallback to same-package sibling folders if the module is currently isolated.
  if (candidateFolders.size < 3) {
    const pkg = packageRootOf(mod.path);
    for (const folder of folders.folderOrder) {
      if (folder !== currentFolder && packageRootOf(`${folder}/x`) === pkg) {
        candidateFolders.add(folder);
      }
    }
  }

  const recommendations: MoveRecommendation[] = [];
  for (const targetFolder of candidateFolders) {
    const plan = simulateFolderRefactor(index, [{ moduleId, targetFolder }], intent, folders, []);
    const srcDelta = plan.folderDeltas.find((d) => d.folder === currentFolder);
    const tgtDelta = plan.folderDeltas.find((d) => d.folder === targetFolder);
    const targetGain = (tgtDelta?.cohesionAfter ?? 0) - (tgtDelta?.cohesionBefore ?? 0);
    const sourceGain = (srcDelta?.cohesionAfter ?? 0) - (srcDelta?.cohesionBefore ?? 0);
    const misplacedGain = plan.metrics.misplacedBefore - plan.metrics.misplacedAfter;
    const crossPenalty = plan.moves[0]?.crossesPackage ? 8 : 0;

    const score =
      -plan.metrics.crossFolderDelta * 20 +
      misplacedGain * 25 +
      targetGain * 0.6 +
      sourceGain * 0.4 -
      plan.metrics.rewritesRequired * 1.5 -
      crossPenalty;

    const reasons: string[] = [];
    if (plan.metrics.crossFolderDelta < 0) {
      reasons.push(
        `eliminates ${plural(Math.abs(plan.metrics.crossFolderDelta), "cross-folder link")}`,
      );
    }
    if (targetGain > 0) reasons.push(`+${targetGain}% target cohesion`);
    if (sourceGain > 0) reasons.push(`+${sourceGain}% source cohesion`);
    if (misplacedGain > 0) reasons.push("resolves misplaced flag");
    if (!reasons.length) {
      reasons.push(
        plan.metrics.crossFolderDelta === 0
          ? "neutral boundary impact"
          : `adds ${plural(plan.metrics.crossFolderDelta, "cross-folder link")}`,
      );
    }

    recommendations.push({
      targetFolder,
      score: Math.round(score * 10) / 10,
      crossFolderDelta: plan.metrics.crossFolderDelta,
      targetCohesionBefore: tgtDelta?.cohesionBefore ?? null,
      targetCohesionAfter: tgtDelta?.cohesionAfter ?? null,
      sourceCohesionBefore: srcDelta?.cohesionBefore ?? null,
      sourceCohesionAfter: srcDelta?.cohesionAfter ?? null,
      rewriteCount: plan.metrics.rewritesRequired,
      reason: reasons.join(" · "),
    });
  }

  return recommendations
    .sort((a, b) => b.score - a.score || a.targetFolder.localeCompare(b.targetFolder))
    .slice(0, limit);
}

/**
 * Formats a deterministic RefactorPlan into a clean, copy-pasteable Markdown brief
 * ready for an engineer or AI coding agent to execute safely with verification.
 */
export function formatRefactorBrief(plan: RefactorPlan): string {
  const lines: string[] = [
    `# Architectural Refactor Plan — ${plan.repository}`,
    "",
    `- **Revision**: \`${plan.revision}\``,
    `- **Summary**: ${plan.summary}`,
    `- **Cross-folder links**: ${plan.metrics.crossFolderEdgesBefore} → ${plan.metrics.crossFolderEdgesAfter} (${plan.metrics.crossFolderDelta > 0 ? `+${plan.metrics.crossFolderDelta}` : plan.metrics.crossFolderDelta})`,
    `- **Misplaced modules**: ${plan.metrics.misplacedBefore} → ${plan.metrics.misplacedAfter}`,
    "",
    "## File Moves",
  ];

  for (const mv of plan.moves) {
    lines.push(
      `- \`${mv.fromPath}\` → \`${mv.toPath}\`${mv.crossesPackage ? " *(crosses package boundary)*" : ""}`,
    );
  }

  if (plan.folderDeltas.length) {
    lines.push("", "## Folder Cohesion Impact");
    for (const d of plan.folderDeltas) {
      const before = d.cohesionBefore === null ? "—" : `${d.cohesionBefore}%`;
      const after = d.cohesionAfter === null ? "—" : `${d.cohesionAfter}%`;
      lines.push(
        `- \`${d.folder}/\`: ${d.filesBefore} → ${d.filesAfter} files, cohesion ${before} → ${after}`,
      );
    }
  }

  if (plan.rewrites.length) {
    lines.push("", `## Import Rewrites (${plan.rewrites.length})`);
    for (const r of plan.rewrites) {
      const flag = r.requiresManualReview ? ` ⚠️ ${r.note ?? "Verify manually"}` : "";
      lines.push(`- \`${r.fileNewPath}\`: \`${r.oldSpecifier}\` → \`${r.newSpecifier}\`${flag}`);
    }
  }

  if (plan.impactedFeatures.length) {
    lines.push("", "## Impacted Platform Features (Verify After Move)");
    for (const f of plan.impactedFeatures) {
      lines.push(`- **${f.title}** (\`${f.filePath}\`)`);
    }
  }

  if (plan.warnings.length) {
    lines.push("", "## Warnings");
    for (const w of plan.warnings) lines.push(`- ⚠️ ${w}`);
  }

  lines.push(
    "",
    "## Verification Checklist",
    "1. Move the listed files preserving git history (`git mv`).",
    "2. Apply all listed import specifier rewrites (and verify any flagged package/alias imports).",
    "3. Run typecheck, lint, and tests — then refresh CodeMap to confirm updated folder cohesion.",
  );

  return lines.join("\n");
}
