import { createHash } from "node:crypto";
import {
  analyzeArchitectureIntent,
  analyzeFolderBoundaries,
  analyzeGoProject,
  analyzePythonProject,
  analyzeRustProject,
  buildFeatureEvolution,
  buildGoFileLogic,
  buildPythonFileLogic,
  buildRustFileLogic,
  detectFrameworks,
  diagnose,
  discoverPlatformFeatures,
  extractGoManifestDeps,
  extractPythonManifestDeps,
  extractRustManifestDeps,
  type ProjectIndex,
  type TraceQuery,
} from "@codemap/air";
import {
  AnalysisInputError,
  isGoManifest,
  isGoSource,
  isJavaScriptSource,
  isProjectInput,
  isPythonManifest,
  isPythonSource,
  isRustManifest,
  isRustSource,
  isTypeScriptSource,
  validateRepository,
} from "./input.js";
import { readPolicy } from "./policy.js";
import { TypeScriptProject } from "./project.js";

/**
 * Unified multi-language project analyzer composing TypeScript/JavaScript and
 * zero-dependency Python static analysis into a single ProjectIndex & query API.
 */
export class PolyglotProject {
  readonly #repository: string;
  readonly #config: string | undefined;
  readonly #allowEmpty: boolean;
  #tsProjects = new Map<string, TypeScriptProject>();

  constructor(repository: string, config?: string, options?: { readonly allowEmpty?: boolean }) {
    validateRepository(repository);
    this.#repository = repository;
    this.#config = config;
    this.#allowEmpty = options?.allowEmpty ?? false;
  }

  #getTsProject(config: string): TypeScriptProject {
    let proj = this.#tsProjects.get(config);
    if (!proj) {
      proj = new TypeScriptProject(this.#repository, config);
      this.#tsProjects.set(config, proj);
    }
    return proj;
  }

  #discoverWorkspaceTsConfigs(tsFiles: ReadonlyMap<string, string>): readonly string[] {
    // Only auto-discover sibling workspace tsconfigs when not explicitly pinned to a nested config.
    if (this.#config && this.#config !== "tsconfig.json") {
      return [this.#config];
    }
    const nested: string[] = [];
    for (const path of tsFiles.keys()) {
      if (path === "tsconfig.json") continue;
      if (!path.endsWith("/tsconfig.json")) continue;
      const dir = path.slice(0, path.lastIndexOf("/"));
      // Skip test/fixture/example/template sub-configs from polluting workspace discovery.
      if (/(^|\/)(fixtures?|__fixtures__|templates?|e2e|cypress|playwright)(\/|$)/i.test(dir)) {
        continue;
      }
      nested.push(path);
    }
    nested.sort();
    const configs: string[] = [];
    if (tsFiles.has("tsconfig.json")) configs.push("tsconfig.json");
    configs.push(...nested);
    return configs.length ? configs : [this.#config ?? "tsconfig.json"];
  }

  #linkWorkspacePackages(
    modules: readonly ProjectIndex["modules"][number][],
    tsFiles: ReadonlyMap<string, string>,
  ): ProjectIndex["modules"] {
    // Build package name -> directory map from all package.json manifests in the workspace.
    const pkgByName = new Map<string, { dir: string; entry?: string }>();
    const byPath = new Map(modules.map((m) => [m.path, m]));
    for (const [path, text] of tsFiles) {
      if (path !== "package.json" && !path.endsWith("/package.json")) continue;
      const dir = path === "package.json" ? "" : path.slice(0, path.lastIndexOf("/"));
      try {
        const parsed = JSON.parse(text.replace(/^\uFEFF/, "")) as Record<string, unknown>;
        const name = typeof parsed["name"] === "string" ? parsed["name"].trim() : "";
        if (!name || !dir) continue;
        // Prefer real source index files in src/ or package root.
        const candidates = [
          `${dir}/src/index.ts`,
          `${dir}/src/index.tsx`,
          `${dir}/src/index.js`,
          `${dir}/index.ts`,
          `${dir}/index.tsx`,
          `${dir}/index.js`,
        ];
        const mainField =
          typeof parsed["source"] === "string"
            ? parsed["source"]
            : typeof parsed["main"] === "string"
              ? parsed["main"]
              : undefined;
        if (mainField) {
          const clean = mainField.replace(/^\.\//, "").replace(/^dist\//, "src/");
          candidates.unshift(`${dir}/${clean}`, `${dir}/${clean.replace(/\.js$/, ".ts")}`);
        }
        const entry = candidates.find((c) => byPath.has(c));
        pkgByName.set(name, entry ? { dir, entry } : { dir });
      } catch {
        // Ignore malformed package.json
      }
    }
    if (!pkgByName.size) return modules;

    const resolveWorkspaceSpecifier = (spec: string): string | null => {
      if (spec.startsWith(".") || spec.startsWith("/")) return null;
      const parts = spec.split("/");
      const pkgName =
        spec.startsWith("@") && parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0];
      if (!pkgName) return null;
      const pkg = pkgByName.get(pkgName);
      if (!pkg) return null;
      const subpath = spec.slice(pkgName.length).replace(/^\//, "");
      if (!subpath) {
        return pkg.entry ? (byPath.get(pkg.entry)?.id ?? null) : null;
      }
      const noExt = subpath.replace(/\.(?:[cm]?js|jsx)$/, "");
      const probes = [
        `${pkg.dir}/src/${noExt}.ts`,
        `${pkg.dir}/src/${noExt}.tsx`,
        `${pkg.dir}/src/${noExt}/index.ts`,
        `${pkg.dir}/${noExt}.ts`,
        `${pkg.dir}/${noExt}.tsx`,
        `${pkg.dir}/${noExt}/index.ts`,
        `${pkg.dir}/src/${subpath}`,
        `${pkg.dir}/${subpath}`,
      ];
      for (const p of probes) {
        const hit = byPath.get(p);
        if (hit) return hit.id;
      }
      return pkg.entry ? (byPath.get(pkg.entry)?.id ?? null) : null;
    };

    let changed = false;
    const linked = modules.map((mod) => {
      let modChanged = false;
      const deps = mod.dependencies.map((dep) => {
        if (dep.target) return dep;
        const resolvedId = resolveWorkspaceSpecifier(dep.specifier);
        if (!resolvedId || resolvedId === mod.id) return dep;
        modChanged = true;
        changed = true;
        return { ...dep, target: resolvedId };
      });
      return modChanged ? { ...mod, dependencies: deps } : mod;
    });
    return changed ? linked : modules;
  }

  index(input: ReadonlyMap<string, string>, signal?: AbortSignal): ProjectIndex {
    return this.analyze(input, signal).index;
  }

  analyze(input: ReadonlyMap<string, string>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const tsFiles = new Map<string, string>();
    const pyFiles = new Map<string, string>();
    const goFiles = new Map<string, string>();
    const rsFiles = new Map<string, string>();
    let hasTsCode = false;
    let hasPyCode = false;
    let hasGoCode = false;
    let hasRsCode = false;

    for (const [path, text] of input) {
      if (isPythonSource(path)) {
        pyFiles.set(path, text);
        hasPyCode = true;
      } else if (isPythonManifest(path)) {
        pyFiles.set(path, text);
      } else if (isGoSource(path)) {
        goFiles.set(path, text);
        hasGoCode = true;
      } else if (isGoManifest(path)) {
        goFiles.set(path, text);
      } else if (isRustSource(path)) {
        rsFiles.set(path, text);
        hasRsCode = true;
      } else if (isRustManifest(path)) {
        rsFiles.set(path, text);
      } else if (isProjectInput(path) || isJavaScriptSource(path)) {
        tsFiles.set(path, text);
        if (isTypeScriptSource(path) || isJavaScriptSource(path)) hasTsCode = true;
      }
    }

    // Greenfield / empty workspace support (0 indexed source files yet).
    if (this.#allowEmpty && !hasTsCode && !hasPyCode && !hasGoCode && !hasRsCode) {
      const hash = createHash("sha256").update(`empty:${this.#repository}`);
      const emptyIndex: ProjectIndex = {
        schemaVersion: 2,
        scope: "polyglot-project",
        evidence: "static",
        repository: this.#repository,
        config: "blueprint",
        analyzer: "codemap-greenfield",
        revision: `sha256:${hash.digest("hex")}`,
        modules: [],
      };
      return this.#buildMergedAnalysis(emptyIndex, input, [], []);
    }

    const tsConfigs = hasTsCode ? this.#discoverWorkspaceTsConfigs(tsFiles) : [];
    const tsAnalyses: ReturnType<TypeScriptProject["analyze"]>[] = [];
    const indexedTsPaths = new Set<string>();

    if (hasTsCode) {
      const primaryCfg = tsConfigs[0] ?? this.#config ?? "tsconfig.json";
      if (tsConfigs.length > 1) {
        try {
          const primaryAnalysis = this.#getTsProject(primaryCfg).analyze(tsFiles, signal);
          if (primaryAnalysis.index.modules.length > 0) {
            tsAnalyses.push(primaryAnalysis);
            for (const m of primaryAnalysis.index.modules) indexedTsPaths.add(m.path);
          }
        } catch {
          // Root tsconfig may be a base/solution config; continue compiling workspace sub-configs.
        }
      } else {
        const primaryAnalysis = this.#getTsProject(primaryCfg).analyze(tsFiles, signal);
        tsAnalyses.push(primaryAnalysis);
        for (const m of primaryAnalysis.index.modules) indexedTsPaths.add(m.path);
      }

      // Compile any sibling workspace tsconfig.json files not already covered by root references.
      for (const extraCfg of tsConfigs.slice(1)) {
        const dir = extraCfg.slice(0, extraCfg.lastIndexOf("/"));
        const hasUncovered = [...tsFiles.keys()].some(
          (p) =>
            p.startsWith(`${dir}/`) &&
            (isTypeScriptSource(p) || isJavaScriptSource(p)) &&
            !indexedTsPaths.has(p),
        );
        if (!hasUncovered) continue;
        try {
          const sub = this.#getTsProject(extraCfg).analyze(tsFiles, signal);
          if (sub.index.modules.length > 0) {
            tsAnalyses.push(sub);
            for (const m of sub.index.modules) indexedTsPaths.add(m.path);
          }
        } catch {
          // Skip broken/isolated auxiliary sub-tsconfigs without failing the whole monorepo.
        }
      }

      if (tsAnalyses.length === 0) {
        // Re-run primary so the authentic configuration error is surfaced cleanly.
        tsAnalyses.push(this.#getTsProject(primaryCfg).analyze(tsFiles, signal));
      }
    }

    // Pure single-config TypeScript / JavaScript repository: delegate directly with zero overhead.
    if (!hasPyCode && !hasGoCode && !hasRsCode && tsAnalyses.length === 1 && tsAnalyses[0]) {
      return tsAnalyses[0];
    }

    const subIndexes: ProjectIndex[] = [];
    const deps: string[] = [];

    for (const analysis of tsAnalyses) {
      subIndexes.push(analysis.index);
      deps.push(...analysis.frameworks.map((f) => f.id));
    }

    if (hasPyCode) {
      const pyConfig = pyFiles.has("pyproject.toml")
        ? "pyproject.toml"
        : pyFiles.has("requirements.txt")
          ? "requirements.txt"
          : "python";
      subIndexes.push(analyzePythonProject(this.#repository, pyFiles, pyConfig));
      deps.push(...extractPythonManifestDeps(pyFiles));
    }

    if (hasGoCode) {
      subIndexes.push(analyzeGoProject(this.#repository, goFiles));
      deps.push(...extractGoManifestDeps(goFiles));
    }

    if (hasRsCode) {
      subIndexes.push(analyzeRustProject(this.#repository, rsFiles));
      deps.push(...extractRustManifestDeps(rsFiles));
    }

    const first = subIndexes[0];
    if (!first) {
      return this.#getTsProject(this.#config ?? "tsconfig.json").analyze(tsFiles, signal);
    }

    if (subIndexes.length === 1) {
      return this.#buildMergedAnalysis(first, input, [...new Set(deps)], tsAnalyses);
    }

    const hash = createHash("sha256");
    for (const idx of subIndexes) hash.update(idx.revision).update("\0");
    // Deduplicate modules across overlapping workspace tsconfigs, preferring deeper owning config.
    const dedup = new Map<string, ProjectIndex["modules"][number]>();
    for (const idx of subIndexes) {
      for (const mod of idx.modules) {
        const prev = dedup.get(mod.id);
        if (!prev || mod.config.length > prev.config.length) {
          dedup.set(mod.id, mod);
        }
      }
    }
    const sortedModules = [...dedup.values()].sort((a, b) => a.path.localeCompare(b.path));
    const linkedModules = this.#linkWorkspacePackages(sortedModules, tsFiles);
    const uniqueAnalyzers = [...new Set(subIndexes.map((idx) => idx.analyzer))];
    const mergedIndex: ProjectIndex = {
      schemaVersion: 2,
      scope: "polyglot-project",
      evidence: "static",
      repository: this.#repository,
      config: first.config,
      analyzer: uniqueAnalyzers.join("+"),
      revision: `sha256:${hash.digest("hex")}`,
      modules: linkedModules,
    };

    return this.#buildMergedAnalysis(mergedIndex, input, [...new Set(deps)], tsAnalyses);
  }

  #buildMergedAnalysis(
    index: ProjectIndex,
    sources: ReadonlyMap<string, string>,
    manifestDeps: readonly string[],
    tsAnalyses: readonly ReturnType<TypeScriptProject["analyze"]>[],
  ) {
    const byId = new Map(index.modules.map((m) => [m.id, m]));
    const pyModIds = new Set(index.modules.filter((m) => isPythonSource(m.path)).map((m) => m.id));
    const goModIds = new Set(index.modules.filter((m) => isGoSource(m.path)).map((m) => m.id));
    const rsModIds = new Set(index.modules.filter((m) => isRustSource(m.path)).map((m) => m.id));
    const tsOwnerByModId = new Map<string, ReturnType<TypeScriptProject["analyze"]>>();
    const tsOwnerByFnId = new Map<string, ReturnType<TypeScriptProject["analyze"]>>();
    const tsOwnerByPath = new Map<string, ReturnType<TypeScriptProject["analyze"]>>();
    for (const analysis of tsAnalyses) {
      for (const mod of analysis.index.modules) {
        if (
          !tsOwnerByModId.has(mod.id) ||
          mod.config.length > (byId.get(mod.id)?.config.length ?? 0)
        ) {
          tsOwnerByModId.set(mod.id, analysis);
          tsOwnerByPath.set(mod.path, analysis);
        }
      }
      for (const fnId of analysis.functions) {
        if (!tsOwnerByFnId.has(fnId)) tsOwnerByFnId.set(fnId, analysis);
      }
    }
    const allFunctions = [...tsOwnerByFnId.keys()].sort();
    const frameworkContext = detectFrameworks(index, manifestDeps);
    const policyText = sources.get("codemap.json");
    let cachedDiagnostics: ReturnType<typeof diagnose> | undefined;

    const diagnostics = (signal?: AbortSignal) => {
      if (cachedDiagnostics) return cachedDiagnostics;
      const policy =
        policyText === undefined
          ? { boundaries: [], roles: [], workflows: [] }
          : readPolicy(policyText);
      const result = diagnose(
        index,
        {
          policy,
          clones: [],
          forward: (entry) => {
            const owner = tsOwnerByFnId.get(entry);
            return owner ? owner.trace({ entry, direction: "forward" }, signal) : undefined;
          },
        },
        signal,
      );
      cachedDiagnostics = result;
      return result;
    };

    const intent = (signal?: AbortSignal) =>
      analyzeArchitectureIntent(index, diagnostics(signal), frameworkContext);

    const folders = (signal?: AbortSignal) => analyzeFolderBoundaries(index, intent(signal));

    const featureCatalog = (signal?: AbortSignal) => {
      const report = diagnostics(signal);
      const arch = analyzeArchitectureIntent(index, report, frameworkContext);
      const features = discoverPlatformFeatures(index, arch, report, frameworkContext);
      return {
        repository: index.repository,
        revision: index.revision,
        analyzer: index.analyzer,
        intent: arch,
        features,
      };
    };

    const featureEvolution = (
      options: {
        readonly moduleId?: string;
        readonly entry?: string;
        readonly query?: string;
        readonly title?: string;
      },
      signal?: AbortSignal,
    ) => {
      const report = diagnostics(signal);
      const arch = analyzeArchitectureIntent(index, report, frameworkContext);
      let rootModuleId = options.moduleId;
      let title = options.title;

      if (!rootModuleId && options.entry) {
        const hash = options.entry.indexOf("#");
        const candidateId = hash >= 0 ? options.entry.slice(0, hash) : options.entry;
        if (byId.has(candidateId)) rootModuleId = candidateId;
      }

      if (!rootModuleId && options.query) {
        const term = options.query.trim().toLowerCase();
        if (!term) throw new AnalysisInputError("Provide a feature query or module ID.");
        const catalog = discoverPlatformFeatures(index, arch, report, frameworkContext);
        const exactTitle = catalog.find((f) => f.title.toLowerCase() === term);
        const titleHit =
          exactTitle ??
          catalog.find(
            (f) => f.title.toLowerCase().includes(term) || f.filePath.toLowerCase().includes(term),
          );
        if (titleHit) {
          rootModuleId = titleHit.moduleId;
          title ??= titleHit.title;
        } else {
          const modMatch =
            index.modules.find((m) => m.path.toLowerCase() === term) ??
            index.modules.find((m) => m.path.toLowerCase().includes(term)) ??
            index.modules.find((m) => m.symbols.some((s) => s.name.toLowerCase().includes(term)));
          if (!modMatch) {
            throw new AnalysisInputError(`No feature or module found matching "${options.query}".`);
          }
          rootModuleId = modMatch.id;
        }
      }

      if (!rootModuleId || !byId.has(rootModuleId)) {
        throw new AnalysisInputError("Unknown feature module.");
      }
      return buildFeatureEvolution(index, rootModuleId, arch, title);
    };

    const fileLogic = (moduleId: string, signal?: AbortSignal) => {
      const mod = byId.get(moduleId);
      if (!mod) throw new AnalysisInputError("Unknown module.");
      if (pyModIds.has(moduleId)) {
        return buildPythonFileLogic(index, mod, sources.get(mod.path) ?? "");
      }
      if (goModIds.has(moduleId)) {
        return buildGoFileLogic(index, mod, sources.get(mod.path) ?? "");
      }
      if (rsModIds.has(moduleId)) {
        return buildRustFileLogic(index, mod, sources.get(mod.path) ?? "");
      }
      const tsOwner = tsOwnerByModId.get(moduleId);
      if (tsOwner) {
        const tsLogic = tsOwner.fileLogic(moduleId, signal);
        return {
          ...tsLogic,
          revision: index.revision,
          analyzer: index.analyzer,
        };
      }
      throw new AnalysisInputError("File logic unavailable for this module.");
    };

    const trace = (query: TraceQuery, signal?: AbortSignal) => {
      const tsOwner = tsOwnerByFnId.get(query.entry);
      if (tsOwner) {
        return {
          ...tsOwner.trace(query, signal),
          revision: index.revision,
          analyzer: index.analyzer,
        };
      }
      throw new AnalysisInputError(
        "Static step-by-step call tracing is available for TypeScript/JavaScript functions; use Internals/Logic Diagram or Features for Python modules.",
      );
    };

    const featureMap = (
      options: { readonly entry?: string; readonly query?: string; readonly title?: string },
      signal?: AbortSignal,
    ) => {
      const targetOwner = options.entry ? tsOwnerByFnId.get(options.entry) : tsAnalyses[0];
      if (targetOwner) {
        return {
          ...targetOwner.featureMap(options, signal),
          revision: index.revision,
          analyzer: index.analyzer,
        };
      }
      throw new AnalysisInputError("Use featureEvolution for Python modules.");
    };

    return {
      index,
      functions: allFunctions,
      frameworks: frameworkContext.frameworks,
      semanticIssues: () => tsAnalyses.flatMap((a) => a.semanticIssues()),
      assertionSites: (path: string) => tsOwnerByPath.get(path)?.assertionSites(path) ?? [],
      trace,
      diagnostics,
      fileLogic,
      intent,
      folders,
      featureCatalog,
      featureEvolution,
      featureMap,
    };
  }
}
