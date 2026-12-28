import type { Diagnostics } from "./diagnostics.js";
import { type DetectedFramework, detectFrameworks, type FrameworkContext } from "./frameworks.js";
import type { IndexedModule, ProjectIndex } from "./project.js";

export type ModuleRole =
  "main-export" | "entry-point" | "core-hub" | "feature" | "test" | "benchmark";

export interface ModuleIntent {
  readonly id: string;
  readonly path: string;
  readonly group: string;
  readonly role: ModuleRole;
  readonly roleLabel: string;
  readonly importance: number;
  readonly fanIn: number;
  readonly fanOut: number;
  readonly externalConsumers: number;
  readonly reExportCount: number;
  readonly primarySymbols: readonly string[];
  readonly intent: string;
}

export interface GroupIntent {
  readonly key: string;
  readonly name: string;
  readonly kind: "foundation" | "engine" | "app" | "tests" | "benchmarks" | "package";
  readonly roleLabel: string;
  readonly mainModuleId: string | null;
  readonly mainModulePath: string | null;
  readonly entryPoints: readonly string[];
  readonly feedsGroups: readonly string[];
  readonly usesGroups: readonly string[];
  readonly summary: string;
}

export interface ArchitectureIntent {
  readonly repository: string;
  readonly revision: string;
  readonly frameworks: readonly DetectedFramework[];
  readonly modules: Readonly<Record<string, ModuleIntent>>;
  readonly groups: Readonly<Record<string, GroupIntent>>;
}

function basename(path: string) {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

export function groupKeyOf(file: IndexedModule) {
  const dir = file.config.slice(0, Math.max(0, file.config.lastIndexOf("/")));
  return dir || (file.path.includes("/") ? (file.path.split("/")[0] ?? ".") : ".");
}

function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

const roleLabels: Record<ModuleRole, string> = {
  "main-export": "Main Export",
  "entry-point": "Entry Point",
  "core-hub": "Core Hub",
  feature: "Module",
  test: "Test Suite",
  benchmark: "Benchmark",
};

/**
 * Deterministically infers architectural roles, main exports, entry points,
 * and plain-English intent summaries from static graph topology, exports,
 * symbol references, and optional declared diagnostics/policy.
 */
export function analyzeArchitectureIntent(
  index: ProjectIndex,
  report?: Diagnostics,
  frameworks?: FrameworkContext,
): ArchitectureIntent {
  const fw = frameworks ?? detectFrameworks(index);
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const groupOf = new Map<string, string>();
  const groupFiles = new Map<string, IndexedModule[]>();
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();
  const externalIncoming = new Map<string, Set<string>>();
  const symbolRefCount = new Map<string, number>();

  for (const mod of index.modules) {
    const g = groupKeyOf(mod);
    groupOf.set(mod.id, g);
    const list = groupFiles.get(g) ?? [];
    list.push(mod);
    groupFiles.set(g, list);
    incoming.set(mod.id, new Set());
    outgoing.set(mod.id, new Set());
    externalIncoming.set(mod.id, new Set());
  }

  for (const mod of index.modules) {
    const fromGroup = groupOf.get(mod.id);
    for (const dep of mod.dependencies) {
      if (!dep.target || dep.target === mod.id || !byId.has(dep.target)) continue;
      outgoing.get(mod.id)?.add(dep.target);
      incoming.get(dep.target)?.add(mod.id);
      if (groupOf.get(dep.target) !== fromGroup) {
        externalIncoming.get(dep.target)?.add(mod.id);
      }
    }
    for (const ref of mod.references) {
      symbolRefCount.set(ref.target, (symbolRefCount.get(ref.target) ?? 0) + 1);
    }
  }

  const declaredRole = new Map<string, string>();
  const moduleWorkflows = new Map<string, readonly string[]>();
  if (report) {
    for (const profile of report.profiles) {
      if (profile.role) declaredRole.set(profile.module, profile.role);
      if (profile.workflows.length) moduleWorkflows.set(profile.module, profile.workflows);
    }
  }

  const modules: Record<string, ModuleIntent> = {};
  const groups: Record<string, GroupIntent> = {};

  for (const [gKey, files] of groupFiles) {
    const gName = gKey === "." ? index.repository : basename(gKey);
    const isTestGroup = /(^|\/)(test|tests|__tests__)$/i.test(gKey);
    const isBenchGroup = /(^|\/)(bench|benchmarks)$/i.test(gKey);

    const feeds = new Set<string>();
    const uses = new Set<string>();
    for (const f of files) {
      for (const consumerId of externalIncoming.get(f.id) ?? []) {
        const cg = groupOf.get(consumerId);
        if (cg && cg !== gKey) feeds.add(cg);
      }
      for (const targetId of outgoing.get(f.id) ?? []) {
        const tg = groupOf.get(targetId);
        if (tg && tg !== gKey) uses.add(tg);
      }
    }

    // Score each file inside the group to identify main exports, entry points, and core hubs.
    const scored: {
      file: IndexedModule;
      role: ModuleRole;
      importance: number;
      reExports: number;
    }[] = [];

    for (const file of files) {
      const base = basename(file.path);
      const inSet = incoming.get(file.id) ?? new Set<string>();
      const outSet = outgoing.get(file.id) ?? new Set<string>();
      const extIn = externalIncoming.get(file.id) ?? new Set<string>();
      const reExports = file.dependencies.filter((d) => d.kind === "re-export").length;
      const roleFromPolicy = declaredRole.get(file.id);
      const isTestFile =
        isTestGroup ||
        /(^|\/)(test|tests|__tests__|spec|specs|__mocks__|fixtures?)\//i.test(file.path) ||
        /\.(test|spec|stories)\.[jt]sx?$/i.test(base) ||
        /^test_.*\.py$|_test\.py$|_test\.go$/i.test(base);
      const isBenchFile = isBenchGroup || /benchmark/i.test(file.path);
      const isIndexName = /^(index\.[jt]sx?|__init__\.py|mod\.rs|lib\.rs)$/i.test(base);
      const fileDir = file.path.includes("/")
        ? file.path.slice(0, file.path.lastIndexOf("/"))
        : ".";
      const isGroupRootFile = gKey === "." || fileDir === gKey || fileDir === `${gKey}/src`;
      const isExplicitEntryName =
        /^(main|app|server|manage|cli|wsgi|asgi|__main__)\.py$/i.test(base) ||
        /^(main|app|server|cli|entry|bootstrap)\.[cm]?[jt]sx?$/i.test(base) ||
        /(?:^|[-_])worker\.[cm]?[jt]sx?$/i.test(base) ||
        /[a-z]Worker\.[cm]?[jt]sx?$/.test(base) ||
        /^(main\.go|main\.rs)$/i.test(base);

      let role: ModuleRole = "feature";
      if (isTestFile) {
        role = "test";
      } else if (isBenchFile) {
        role = "benchmark";
      } else if (
        (isIndexName && isGroupRootFile && (extIn.size > 0 || reExports > 0)) ||
        (reExports >= 2 && extIn.size > 0 && isGroupRootFile)
      ) {
        role = "main-export";
      } else if (
        roleFromPolicy === "external" ||
        isExplicitEntryName ||
        (isIndexName && inSet.size === 0 && outSet.size > 0) ||
        (inSet.size === 0 && outSet.size >= 2 && /^(apps|artifacts|services|packages)\//.test(gKey))
      ) {
        role = "entry-point";
      } else if (inSet.size >= 3 || extIn.size >= 2) {
        role = "core-hub";
      }

      const importance =
        (role === "main-export" ? 40 : role === "entry-point" ? 30 : role === "core-hub" ? 20 : 0) +
        (isExplicitEntryName ? 12 : 0) +
        extIn.size * 5 +
        inSet.size * 3 +
        reExports * 4 +
        (moduleWorkflows.get(file.id)?.length ?? 0) * 2;

      scored.push({ file, role, importance, reExports });
    }

    scored.sort((a, b) => b.importance - a.importance || a.file.path.localeCompare(b.file.path));

    for (const { file, role, importance, reExports } of scored) {
      const inSet = incoming.get(file.id) ?? new Set<string>();
      const outSet = outgoing.get(file.id) ?? new Set<string>();
      const extIn = externalIncoming.get(file.id) ?? new Set<string>();
      const workflows = moduleWorkflows.get(file.id) ?? [];

      const exportedNames = new Set(file.exports.map((e) => e.name));
      const rankedSymbols = [...file.symbols]
        .sort((a, b) => {
          const aScore = (exportedNames.has(a.name) ? 10 : 0) + (symbolRefCount.get(a.id) ?? 0);
          const bScore = (exportedNames.has(b.name) ? 10 : 0) + (symbolRefCount.get(b.id) ?? 0);
          return bScore - aScore || a.name.localeCompare(b.name);
        })
        .map((s) => s.name)
        .filter((n) => n !== "default")
        .slice(0, 4);

      const symPreview = rankedSymbols.length ? rankedSymbols.slice(0, 3).join(", ") : "";
      const consumerNames = [...inSet]
        .slice(0, 2)
        .map((cid) => basename(byId.get(cid)?.path ?? cid));
      const suffix = inSet.size > 2 ? ` +${inSet.size - 2} more` : "";

      const fwHint = fw.moduleHints[file.id];
      const baseRoleLabel = fwHint && role === "feature" ? fwHint.roleLabel : roleLabels[role];
      let intent: string;
      if (fwHint && role !== "main-export" && role !== "test" && role !== "benchmark") {
        const feedsPart = inSet.size
          ? ` → feeds ${consumerNames.join(", ")}${suffix}`
          : outSet.size
            ? ` combining ${plural(outSet.size, "module")}`
            : "";
        intent = `${fwHint.intentPrefix}${feedsPart}.`;
      } else if (role === "main-export") {
        const sources = outSet.size ? ` from ${plural(outSet.size, "internal script")}` : "";
        const targets = extIn.size
          ? ` for ${plural(extIn.size, "external file")}`
          : " as this package's public API";
        intent = `Main export of ${gName} — exposes ${plural(file.exports.length, "symbol")}${sources}${targets}.`;
      } else if (role === "entry-point") {
        const wf = workflows[0] ? ` Drives "${workflows[0]}".` : "";
        intent = outSet.size
          ? `Entry point — orchestrates ${plural(outSet.size, "module")} (${symPreview || basename(file.path)}).${wf}`
          : `Standalone entry script.${wf}`;
      } else if (role === "core-hub") {
        intent = `Shared hub — supplies ${symPreview || "shared logic"} to ${plural(inSet.size, "file")} (${consumerNames.join(", ")}${suffix}).`;
      } else if (role === "test") {
        intent = outSet.size
          ? `Verifies ${plural(outSet.size, "module")} (${[...outSet]
              .slice(0, 2)
              .map((tid) => basename(byId.get(tid)?.path ?? tid))
              .join(", ")}).`
          : "Automated test suite.";
      } else if (role === "benchmark") {
        intent = "Performance benchmark measuring speed and memory limits.";
      } else if (inSet.size > 0) {
        intent = `${symPreview ? `Provides ${symPreview}` : "Helper logic"} → feeds ${consumerNames.join(", ")}${suffix}.`;
      } else if (outSet.size > 0) {
        intent = `Combines ${plural(outSet.size, "dependency", "dependencies")}${symPreview ? ` (${symPreview})` : ""}.`;
      } else {
        intent = symPreview ? `Defines ${symPreview}.` : "Standalone script.";
      }

      modules[file.id] = {
        id: file.id,
        path: file.path,
        group: gKey,
        role,
        roleLabel: baseRoleLabel,
        importance,
        fanIn: inSet.size,
        fanOut: outSet.size,
        externalConsumers: extIn.size,
        reExportCount: reExports,
        primarySymbols: rankedSymbols,
        intent,
      };
    }

    const mainEntry =
      scored.find((s) => s.role === "main-export") ??
      scored.find((s) => s.role === "entry-point") ??
      scored[0];
    const entryPoints = scored
      .filter((s) => s.role === "main-export" || s.role === "entry-point")
      .map((s) => s.file.id);

    let kind: GroupIntent["kind"] = "package";
    let roleLabel = "Module";
    if (isTestGroup) {
      kind = "tests";
      roleLabel = "Verification";
    } else if (isBenchGroup) {
      kind = "benchmarks";
      roleLabel = "Benchmarks";
    } else if (feeds.size > 0 && uses.size === 0) {
      kind = "foundation";
      roleLabel = "Core Foundation";
    } else if (feeds.size > 0 && uses.size > 0) {
      kind = "engine";
      roleLabel = "Core Engine";
    } else if (gKey.startsWith("apps/")) {
      kind = "app";
      roleLabel = "Application";
    }

    const mainFile = mainEntry?.file;
    const feedNames = [...feeds].map(basename);
    const useNames = [...uses].map(basename);
    let summary: string;
    if (kind === "foundation") {
      summary = `Foundation layer — feeds ${feedNames.join(", ")}${mainFile ? ` via ${basename(mainFile.path)}` : ""}.`;
    } else if (kind === "engine") {
      summary = `Transforms ${useNames.join(", ")} → feeds ${feedNames.join(", ")}${mainFile ? ` via ${basename(mainFile.path)}` : ""}.`;
    } else if (kind === "app") {
      summary =
        entryPoints.length > 1
          ? `Runnable app with ${plural(entryPoints.length, "entry point")} built on ${useNames.join(", ") || "internal modules"}.`
          : `User-facing app starting at ${mainFile ? basename(mainFile.path) : gName}${useNames.length ? `, powered by ${useNames.join(", ")}` : ""}.`;
    } else if (kind === "tests") {
      summary = `Tests covering ${useNames.join(", ") || "the codebase"}.`;
    } else if (kind === "benchmarks") {
      summary = `Performance checks for ${useNames.join(", ") || "core analysis"}.`;
    } else {
      summary = mainFile
        ? `${plural(files.length, "file")} centered around ${basename(mainFile.path)}.`
        : `${plural(files.length, "file")}.`;
    }

    groups[gKey] = {
      key: gKey,
      name: gName,
      kind,
      roleLabel,
      mainModuleId: mainFile?.id ?? null,
      mainModulePath: mainFile?.path ?? null,
      entryPoints,
      feedsGroups: [...feeds].sort(),
      usesGroups: [...uses].sort(),
      summary,
    };
  }

  return {
    repository: index.repository,
    revision: index.revision,
    frameworks: fw.frameworks,
    modules,
    groups,
  };
}
