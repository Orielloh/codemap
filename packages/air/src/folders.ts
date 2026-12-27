import { components } from "./connectivity.js";
import { type ArchitectureIntent, analyzeArchitectureIntent } from "./intent.js";
import type { IndexedModule, ProjectIndex } from "./project.js";

export type CohesionGrade = "high" | "mixed" | "low" | "isolated";

export interface PlacementCandidate {
  readonly moduleId: string;
  readonly path: string;
  readonly currentFolder: string;
  readonly suggestedFolder: string;
  readonly sameFolderConnections: number;
  readonly targetFolderConnections: number;
  readonly direction: "supplies" | "depends-on" | "both";
  readonly reason: string;
}

export interface FolderBoundary {
  readonly path: string;
  readonly name: string;
  readonly parent: string | null;
  readonly modules: readonly string[];
  readonly internalLinks: number;
  readonly incomingLinks: number;
  readonly outgoingLinks: number;
  readonly cohesion: number | null;
  readonly cohesionGrade: CohesionGrade;
  readonly cohesionLabel: string;
  readonly clusters: number;
  readonly misplaced: readonly PlacementCandidate[];
}

export interface FolderAnalysis {
  readonly repository: string;
  readonly revision: string;
  readonly folders: Readonly<Record<string, FolderBoundary>>;
  readonly folderOrder: readonly string[];
  readonly misplaced: readonly PlacementCandidate[];
  readonly misplacedByModule: Readonly<Record<string, PlacementCandidate>>;
}

export function directoryOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : ".";
}

function parentOf(folder: string): string | null {
  if (folder === "." || !folder.includes("/")) return null;
  return folder.slice(0, folder.lastIndexOf("/"));
}

function leafName(folder: string, fallback: string): string {
  if (folder === ".") return fallback;
  const i = folder.lastIndexOf("/");
  return i >= 0 ? folder.slice(i + 1) : folder;
}

function isNonProductionFolder(folder: string): boolean {
  return /(^|\/)(test|tests|__tests__|spec|specs|bench|benchmarks|fixtures?)$/i.test(folder);
}

function plural(n: number, singular: string, many = `${singular}s`) {
  return `${n} ${n === 1 ? singular : many}`;
}

/**
 * Deterministically analyzes real directory boundaries, internal vs cross-folder
 * cohesion, disconnected clusters, and misplaced-module refactoring candidates.
 */
export function analyzeFolderBoundaries(
  index: ProjectIndex,
  existingIntent?: ArchitectureIntent,
): FolderAnalysis {
  const intent = existingIntent ?? analyzeArchitectureIntent(index);
  const byId = new Map<string, IndexedModule>(index.modules.map((m) => [m.id, m]));
  const folderOf = new Map<string, string>();
  const membersByFolder = new Map<string, string[]>();
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();

  for (const mod of index.modules) {
    const dir = directoryOf(mod.path);
    folderOf.set(mod.id, dir);
    const list = membersByFolder.get(dir) ?? [];
    list.push(mod.id);
    membersByFolder.set(dir, list);
    outgoing.set(mod.id, new Set());
    incoming.set(mod.id, new Set());
  }

  for (const mod of index.modules) {
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === mod.id || !byId.has(dep.target)) continue;
      outgoing.get(mod.id)?.add(dep.target);
      incoming.get(dep.target)?.add(mod.id);
    }
  }

  const folders: Record<string, FolderBoundary> = {};
  const allMisplaced: PlacementCandidate[] = [];
  const misplacedByModule: Record<string, PlacementCandidate> = {};
  const folderOrder = [...membersByFolder.keys()].sort();

  for (const folderPath of folderOrder) {
    const members = membersByFolder.get(folderPath) ?? [];
    const memberSet = new Set(members);

    let internalLinks = 0;
    let outgoingLinks = 0;
    let incomingLinks = 0;

    for (const id of members) {
      for (const target of outgoing.get(id) ?? []) {
        if (memberSet.has(target)) internalLinks++;
        else outgoingLinks++;
      }
      for (const source of incoming.get(id) ?? []) {
        if (!memberSet.has(source)) incomingLinks++;
      }
    }

    const totalLinks = internalLinks + outgoingLinks + incomingLinks;
    const cohesion = totalLinks > 0 ? Math.round((internalLinks / totalLinks) * 100) : null;
    let cohesionGrade: CohesionGrade;
    let cohesionLabel: string;
    if (cohesion === null) {
      cohesionGrade = "isolated";
      cohesionLabel = "Standalone";
    } else if (cohesion >= 60) {
      cohesionGrade = "high";
      cohesionLabel = `${cohesion}% internal`;
    } else if (cohesion >= 30) {
      cohesionGrade = "mixed";
      cohesionLabel = `${cohesion}% internal`;
    } else {
      cohesionGrade = "low";
      cohesionLabel = `${cohesion}% internal`;
    }

    const clusters = components(members, (id) => [
      ...(outgoing.get(id) ?? []),
      ...(incoming.get(id) ?? []),
    ]).length;

    const folderMisplaced: PlacementCandidate[] = [];
    const folderIsTestOrBench = isNonProductionFolder(folderPath);

    if (!folderIsTestOrBench && members.length >= 2) {
      for (const id of members) {
        const mod = byId.get(id);
        const modIntent = intent.modules[id];
        if (!mod) continue;
        // Never flag tests, benchmarks, package public barrels, or runnable entry points.
        if (
          modIntent &&
          (modIntent.role === "test" ||
            modIntent.role === "benchmark" ||
            modIntent.role === "main-export" ||
            modIntent.role === "entry-point")
        ) {
          continue;
        }

        const sameFolderNeighbors = new Set<string>();
        const externalByFolder = new Map<
          string,
          { supplies: Set<string>; depends: Set<string>; total: Set<string> }
        >();

        for (const consumerId of incoming.get(id) ?? []) {
          const cf = folderOf.get(consumerId);
          if (!cf) continue;
          if (cf === folderPath) {
            sameFolderNeighbors.add(consumerId);
          } else if (!isNonProductionFolder(cf)) {
            const entry = externalByFolder.get(cf) ?? {
              supplies: new Set<string>(),
              depends: new Set<string>(),
              total: new Set<string>(),
            };
            entry.supplies.add(consumerId);
            entry.total.add(consumerId);
            externalByFolder.set(cf, entry);
          }
        }

        for (const depId of outgoing.get(id) ?? []) {
          const df = folderOf.get(depId);
          if (!df) continue;
          if (df === folderPath) {
            sameFolderNeighbors.add(depId);
          } else if (!isNonProductionFolder(df)) {
            const entry = externalByFolder.get(df) ?? {
              supplies: new Set<string>(),
              depends: new Set<string>(),
              total: new Set<string>(),
            };
            entry.depends.add(depId);
            entry.total.add(depId);
            externalByFolder.set(df, entry);
          }
        }

        if (!externalByFolder.size) continue;

        // Rank external folders by strongest connection count.
        const ranked = [...externalByFolder.entries()].sort(
          (a, b) => b[1].total.size - a[1].total.size || a[0].localeCompare(b[0]),
        );
        const top = ranked[0];
        if (!top) continue;
        const [targetFolder, counts] = top;
        const sameCount = sameFolderNeighbors.size;
        const targetCount = counts.total.size;
        const secondCount = ranked[1]?.[1].total.size ?? 0;

        // Evidence-backed placement criteria:
        // 1. Completely disconnected from its own folder, and exclusively/predominantly coupled to one external folder.
        // 2. Or tightly coupled to one external folder (>= 2 files, strictly dominant over any other external folder, and >= 2x its own folder connections with <= 1 same-folder link).
        const stranded = sameCount === 0 && targetCount >= 1 && targetCount > secondCount;
        const heavilyPulled =
          sameCount <= 1 &&
          targetCount >= 2 &&
          targetCount >= sameCount * 2 &&
          targetCount > secondCount;

        if (!stranded && !heavilyPulled) continue;

        const direction: PlacementCandidate["direction"] =
          counts.supplies.size > 0 && counts.depends.size > 0
            ? "both"
            : counts.supplies.size > 0
              ? "supplies"
              : "depends-on";

        const relationPhrase =
          direction === "supplies"
            ? `supplies ${plural(counts.supplies.size, "file")} in ${targetFolder}`
            : direction === "depends-on"
              ? `depends on ${plural(counts.depends.size, "file")} in ${targetFolder}`
              : `shares ${plural(targetCount, "connection")} with ${targetFolder}`;

        const ownPhrase =
          sameCount === 0
            ? `No connections inside ${folderPath}`
            : `Only 1 connection inside ${folderPath}`;

        const candidate: PlacementCandidate = {
          moduleId: id,
          path: mod.path,
          currentFolder: folderPath,
          suggestedFolder: targetFolder,
          sameFolderConnections: sameCount,
          targetFolderConnections: targetCount,
          direction,
          reason: `${ownPhrase} — ${relationPhrase}. Consider moving to ${targetFolder}.`,
        };
        folderMisplaced.push(candidate);
        allMisplaced.push(candidate);
        misplacedByModule[id] = candidate;
      }
    }

    folders[folderPath] = {
      path: folderPath,
      name: leafName(folderPath, index.repository),
      parent: parentOf(folderPath),
      modules: members,
      internalLinks,
      incomingLinks,
      outgoingLinks,
      cohesion,
      cohesionGrade,
      cohesionLabel,
      clusters,
      misplaced: folderMisplaced,
    };
  }

  return {
    repository: index.repository,
    revision: index.revision,
    folders,
    folderOrder,
    misplaced: allMisplaced,
    misplacedByModule,
  };
}
