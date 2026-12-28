import { execFileSync } from "node:child_process";
import type { ProjectIndex } from "@codemap/typescript-analysis";

export interface FileHotspot {
  readonly moduleId: string;
  readonly path: string;
  readonly commits: number;
  readonly linesAdded: number;
  readonly linesDeleted: number;
  readonly churn: number;
  readonly fanIn: number;
  readonly heat: "high" | "medium" | "low";
  readonly riskScore: number;
}

export interface CoChangePair {
  readonly fileA: string;
  readonly fileB: string;
  readonly moduleIdA: string;
  readonly moduleIdB: string;
  readonly sharedCommits: number;
  readonly commitsA: number;
  readonly commitsB: number;
  readonly confidence: number;
  readonly hasStaticImport: boolean;
}

export interface GitOverlayReport {
  readonly available: boolean;
  readonly commitsAnalyzed: number;
  readonly hotspots: readonly FileHotspot[];
  readonly coChanges: readonly CoChangePair[];
  readonly hiddenCouplings: readonly CoChangePair[];
  readonly summary: string;
}

/**
 * Pure parser for `git log --numstat --format=COMMIT:%H` output so both real
 * repos and deterministic unit tests exercise the exact same logic.
 */
export function parseGitChurnAndCoChange(
  rawLog: string,
  index: ProjectIndex,
  options?: { readonly minSharedCommits?: number; readonly maxCommitFiles?: number },
): GitOverlayReport {
  const minSharedCommits = options?.minSharedCommits ?? 3;
  const maxCommitFiles = options?.maxCommitFiles ?? 35;

  const byPath = new Map(index.modules.map((m) => [m.path, m]));
  const fanInCount = new Map<string, number>();
  const staticEdges = new Set<string>();

  for (const mod of index.modules) {
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === mod.id) continue;
      fanInCount.set(dep.target, (fanInCount.get(dep.target) ?? 0) + 1);
      const edgeKey = [mod.id, dep.target].sort().join("\0");
      staticEdges.add(edgeKey);
    }
  }

  const fileStats = new Map<string, { commits: number; added: number; deleted: number }>();
  const pairCounts = new Map<string, number>();
  let commitsAnalyzed = 0;
  let currentCommitFiles = new Set<string>();

  const flushCommit = () => {
    if (currentCommitFiles.size === 0) return;
    commitsAnalyzed += 1;
    const files = [...currentCommitFiles].sort();
    for (const f of files) {
      const st = fileStats.get(f) ?? { commits: 0, added: 0, deleted: 0 };
      st.commits += 1;
      fileStats.set(f, st);
    }
    // Skip giant formatting/bulk-rename commits when computing co-change coupling.
    if (files.length >= 2 && files.length <= maxCommitFiles) {
      for (let i = 0; i < files.length; i++) {
        for (let j = i + 1; j < files.length; j++) {
          const key = `${files[i]}\0${files[j]}`;
          pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
        }
      }
    }
    currentCommitFiles = new Set<string>();
  };

  for (const line of rawLog.split(/\r?\n/)) {
    if (line.startsWith("COMMIT:")) {
      flushCommit();
      continue;
    }
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const addNum = Number.parseInt(parts[0] ?? "0", 10);
    const delNum = Number.parseInt(parts[1] ?? "0", 10);
    const rawPath = (parts[2] ?? "").trim().replaceAll("\\", "/");
    if (!rawPath || !byPath.has(rawPath)) continue;
    currentCommitFiles.add(rawPath);
    const st = fileStats.get(rawPath) ?? { commits: 0, added: 0, deleted: 0 };
    if (Number.isFinite(addNum)) st.added += addNum;
    if (Number.isFinite(delNum)) st.deleted += delNum;
    fileStats.set(rawPath, st);
  }
  flushCommit();

  const maxCommits = Math.max(1, ...[...fileStats.values()].map((s) => s.commits));
  const hotspots: FileHotspot[] = [];
  for (const [path, st] of fileStats) {
    const mod = byPath.get(path);
    if (!mod) continue;
    const churn = st.added + st.deleted;
    const fanIn = fanInCount.get(mod.id) ?? 0;
    const ratio = st.commits / maxCommits;
    const heat: FileHotspot["heat"] =
      ratio >= 0.55 || st.commits >= 10
        ? "high"
        : ratio >= 0.25 || st.commits >= 4
          ? "medium"
          : "low";
    // Risk score weights both change velocity and architectural fan-in blast radius.
    const riskScore = Math.round(st.commits * (1 + fanIn * 0.4) + Math.log1p(churn));
    hotspots.push({
      moduleId: mod.id,
      path,
      commits: st.commits,
      linesAdded: st.added,
      linesDeleted: st.deleted,
      churn,
      fanIn,
      heat,
      riskScore,
    });
  }
  hotspots.sort(
    (a, b) => b.riskScore - a.riskScore || b.commits - a.commits || a.path.localeCompare(b.path),
  );

  const coChanges: CoChangePair[] = [];
  for (const [pairKey, sharedCommits] of pairCounts) {
    if (sharedCommits < minSharedCommits) continue;
    const [fileA, fileB] = pairKey.split("\0");
    if (!fileA || !fileB) continue;
    const modA = byPath.get(fileA);
    const modB = byPath.get(fileB);
    if (!modA || !modB) continue;
    const commitsA = fileStats.get(fileA)?.commits ?? sharedCommits;
    const commitsB = fileStats.get(fileB)?.commits ?? sharedCommits;
    const denom = Math.min(commitsA, commitsB);
    const confidence = denom > 0 ? Math.round((sharedCommits / denom) * 100) : 0;
    if (confidence < 40) continue;
    const edgeKey = [modA.id, modB.id].sort().join("\0");
    const hasStaticImport = staticEdges.has(edgeKey);
    coChanges.push({
      fileA,
      fileB,
      moduleIdA: modA.id,
      moduleIdB: modB.id,
      sharedCommits,
      commitsA,
      commitsB,
      confidence,
      hasStaticImport,
    });
  }
  coChanges.sort(
    (a, b) =>
      Number(a.hasStaticImport) - Number(b.hasStaticImport) ||
      b.sharedCommits - a.sharedCommits ||
      b.confidence - a.confidence ||
      a.fileA.localeCompare(b.fileA),
  );

  const hiddenCouplings = coChanges.filter((c) => !c.hasStaticImport);
  const summary =
    commitsAnalyzed === 0
      ? "No git commit history touching indexed modules."
      : `Analyzed ${commitsAnalyzed} commits · ${hotspots.filter((h) => h.heat === "high").length} high-churn hotspots · ${hiddenCouplings.length} hidden co-change pairs (no direct import).`;

  return {
    available: commitsAnalyzed > 0,
    commitsAnalyzed,
    hotspots: hotspots.slice(0, 60),
    coChanges: coChanges.slice(0, 60),
    hiddenCouplings: hiddenCouplings.slice(0, 40),
    summary,
  };
}

/**
 * Computes local Git churn hotspots and co-change coupling for a workspace using
 * bounded `git log` history (never contacts any remote or external service).
 */
export function analyzeGitOverlays(
  rootDir: string,
  index: ProjectIndex,
  maxCommits = 200,
): GitOverlayReport {
  try {
    const raw = execFileSync(
      "git",
      [
        "log",
        `-n`,
        String(Math.max(10, Math.min(500, maxCommits))),
        "--numstat",
        "--format=COMMIT:%H",
      ],
      {
        cwd: rootDir,
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    return parseGitChurnAndCoChange(raw, index);
  } catch {
    return {
      available: false,
      commitsAnalyzed: 0,
      hotspots: [],
      coChanges: [],
      hiddenCouplings: [],
      summary: "Git history unavailable for this directory.",
    };
  }
}
