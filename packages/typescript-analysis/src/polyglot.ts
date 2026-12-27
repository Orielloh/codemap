import { createHash } from "node:crypto";
import {
  analyzeArchitectureIntent,
  analyzeFolderBoundaries,
  analyzePythonProject,
  buildFeatureEvolution,
  buildPythonFileLogic,
  detectFrameworks,
  diagnose,
  discoverPlatformFeatures,
  extractPythonManifestDeps,
  type ProjectIndex,
  type TraceQuery,
} from "@codemap/air";
import {
  AnalysisInputError,
  isJavaScriptSource,
  isProjectInput,
  isPythonManifest,
  isPythonSource,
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
  #tsProject?: TypeScriptProject;

  constructor(repository: string, config?: string) {
    validateRepository(repository);
    this.#repository = repository;
    this.#config = config;
  }

  index(input: ReadonlyMap<string, string>, signal?: AbortSignal): ProjectIndex {
    return this.analyze(input, signal).index;
  }

  analyze(input: ReadonlyMap<string, string>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const tsFiles = new Map<string, string>();
    const pyFiles = new Map<string, string>();
    let hasTsCode = false;
    let hasPyCode = false;

    for (const [path, text] of input) {
      if (isPythonSource(path)) {
        pyFiles.set(path, text);
        hasPyCode = true;
      } else if (isPythonManifest(path)) {
        pyFiles.set(path, text);
      } else if (isProjectInput(path) || isJavaScriptSource(path)) {
        tsFiles.set(path, text);
        if (isTypeScriptSource(path) || isJavaScriptSource(path)) hasTsCode = true;
      }
    }

    // Pure TypeScript / JavaScript repository: delegate directly with zero overhead.
    if (!hasPyCode) {
      this.#tsProject ??= new TypeScriptProject(this.#repository, this.#config);
      return this.#tsProject.analyze(tsFiles, signal);
    }

    const pyConfig = pyFiles.has("pyproject.toml")
      ? "pyproject.toml"
      : pyFiles.has("requirements.txt")
        ? "requirements.txt"
        : "python";
    const pyIndex = analyzePythonProject(this.#repository, pyFiles, pyConfig);
    const pyDeps = extractPythonManifestDeps(pyFiles);

    // Pure Python repository (no TS/JS sources).
    if (!hasTsCode) {
      return this.#buildMergedAnalysis(pyIndex, input, pyDeps, undefined);
    }

    // Polyglot repository (both TS/JS and Python in one workspace!).
    this.#tsProject ??= new TypeScriptProject(this.#repository, this.#config);
    const tsAnalysis = this.#tsProject.analyze(tsFiles, signal);
    const tsIndex = tsAnalysis.index;

    const hash = createHash("sha256")
      .update(tsIndex.revision)
      .update("\0")
      .update(pyIndex.revision)
      .digest("hex");

    const mergedModules = [...tsIndex.modules, ...pyIndex.modules].sort((a, b) =>
      a.path.localeCompare(b.path),
    );
    const mergedIndex: ProjectIndex = {
      schemaVersion: 2,
      scope: "polyglot-project",
      evidence: "static",
      repository: this.#repository,
      config: tsIndex.config,
      analyzer: `${tsIndex.analyzer}+${pyIndex.analyzer}`,
      revision: `sha256:${hash}`,
      modules: mergedModules,
    };

    const allDeps = [...new Set([...tsAnalysis.frameworks.map((f) => f.id), ...pyDeps])];
    return this.#buildMergedAnalysis(mergedIndex, input, allDeps, tsAnalysis);
  }

  #buildMergedAnalysis(
    index: ProjectIndex,
    sources: ReadonlyMap<string, string>,
    manifestDeps: readonly string[],
    tsAnalysis: ReturnType<TypeScriptProject["analyze"]> | undefined,
  ) {
    const byId = new Map(index.modules.map((m) => [m.id, m]));
    const pyModIds = new Set(index.modules.filter((m) => isPythonSource(m.path)).map((m) => m.id));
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
          forward: (entry) =>
            tsAnalysis?.functions.includes(entry)
              ? tsAnalysis.trace({ entry, direction: "forward" }, signal)
              : undefined,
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
        const text = sources.get(mod.path) ?? "";
        return buildPythonFileLogic(index, mod, text);
      }
      if (tsAnalysis) {
        const tsLogic = tsAnalysis.fileLogic(moduleId, signal);
        return {
          ...tsLogic,
          revision: index.revision,
          analyzer: index.analyzer,
        };
      }
      throw new AnalysisInputError("File logic unavailable for this module.");
    };

    const trace = (query: TraceQuery, signal?: AbortSignal) => {
      if (tsAnalysis?.functions.includes(query.entry)) {
        return {
          ...tsAnalysis.trace(query, signal),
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
      if (tsAnalysis) {
        return {
          ...tsAnalysis.featureMap(options, signal),
          revision: index.revision,
          analyzer: index.analyzer,
        };
      }
      throw new AnalysisInputError("Use featureEvolution for Python modules.");
    };

    return {
      index,
      functions: tsAnalysis?.functions ?? [],
      frameworks: frameworkContext.frameworks,
      semanticIssues: () => tsAnalysis?.semanticIssues() ?? [],
      assertionSites: (path: string) => tsAnalysis?.assertionSites(path) ?? [],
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
