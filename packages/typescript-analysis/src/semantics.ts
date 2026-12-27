import {
  analyzeArchitectureIntent,
  analyzeFolderBoundaries,
  buildFeatureEvolution,
  buildFeatureMap,
  buildLogicDiagram,
  detectFrameworks,
  diagnose,
  discoverPlatformFeatures,
  type ProjectIndex,
  type TraceQuery,
  traceFunctions,
  traceLimit,
  UnknownOperationError,
} from "@codemap/air";
import ts from "typescript";
import { AnalysisInputError } from "./input.js";
import { type Body, implementation, operations } from "./operations.js";
import { readPolicy } from "./policy.js";
import { passthroughWrappers, similarBodies } from "./similarity.js";
import type { indexModules } from "./symbols.js";

export function semanticQueries(
  index: ProjectIndex,
  { ids, resolve, checker }: ReturnType<typeof indexModules>,
  policyText: string | undefined,
  packageDeps: readonly string[] = [],
) {
  const { repository, revision, analyzer } = index;
  const context = { repository, revision, analyzer };
  const frameworkContext = detectFrameworks(index, packageDeps);
  const bodies = new Map<string, Body>();
  const ambiguous = new Set<string>();
  for (const [node, id] of ids) {
    const body = implementation(node);
    if (!body) continue;
    if (bodies.has(id)) ambiguous.add(id);
    bodies.set(id, body);
  }
  for (const id of ambiguous) bodies.delete(id);

  function target(call: ts.CallExpression) {
    const expression = call.expression;
    if (call.questionDotToken) return;
    let name: ts.Node = expression;
    if (ts.isPropertyAccessExpression(expression)) {
      // A namespace or class names a declaration. Instance dispatch may be overridden.
      const receiver = expression.expression;
      if (!ts.isIdentifier(receiver) || expression.questionDotToken) return;
      const owner = checker.getSymbolAtLocation(receiver);
      if (owner?.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return;
      const actual =
        owner && owner.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(owner) : owner;
      if (!actual?.declarations?.some((d) => ts.isSourceFile(d) || ts.isClassDeclaration(d)))
        return;
      name = expression.name;
    } else if (!ts.isIdentifier(expression)) return;
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol?.declarations?.some(ts.isTypeOnlyImportOrExportDeclaration)) return;
    const id = resolve(symbol);
    return id && bodies.has(id) ? id : undefined;
  }

  // Build the reverse index only when requested. Publish it after a complete scan.
  let reverse: { incoming: Map<string, Set<string>>; truncated: boolean } | undefined;
  function callers(symbol: string, signal?: AbortSignal) {
    if (!reverse) {
      const incoming = new Map<string, Set<string>>();
      let truncated = false;
      for (const [owner, fn] of bodies) {
        signal?.throwIfAborted();
        const steps = operations(owner, fn, checker, target, signal);
        if (steps.length > traceLimit) truncated = true;
        for (const step of steps.slice(0, traceLimit)) {
          if (step.kind !== "call") continue;
          const sites = incoming.get(step.target) ?? new Set<string>();
          sites.add(owner);
          incoming.set(step.target, sites);
        }
      }
      reverse = { incoming, truncated };
    }
    return { symbols: reverse.incoming.get(symbol) ?? [], truncated: reverse.truncated };
  }
  function trace(query: TraceQuery, signal?: AbortSignal) {
    try {
      return traceFunctions(
        context,
        query,
        (id) => {
          const fn = bodies.get(id);
          if (!fn) throw new AnalysisInputError("Unknown or unsupported trace entry.");
          return operations(id, fn, checker, target, signal);
        },
        (id) => callers(id, signal),
        signal,
      );
    } catch (error) {
      if (error instanceof UnknownOperationError) throw new AnalysisInputError(error.message);
      throw error;
    }
  }
  function diagnostics(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const policy = readPolicy(policyText);
    return diagnose(
      index,
      {
        policy,
        clones: similarBodies(bodies, checker, signal),
        wrappers: passthroughWrappers(bodies, checker, target, signal),
        forward: (entry) =>
          bodies.has(entry) ? trace({ entry, direction: "forward" }, signal) : undefined,
      },
      signal,
    );
  }
  function fileLogic(moduleId: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const mod = index.modules.find((m) => m.id === moduleId);
    if (!mod) throw new AnalysisInputError("Module not found in index.");
    const symbolInfo = new Map<string, { name: string; moduleId: string; modulePath: string }>();
    for (const file of index.modules) {
      for (const sym of file.symbols) {
        symbolInfo.set(sym.id, { name: sym.name, moduleId: file.id, modulePath: file.path });
      }
    }
    const localIds = new Set(mod.symbols.map((s) => s.id));
    const internalEdges = new Map<string, { from: string; to: string; count: number }>();
    const functions = [];

    for (const sym of mod.symbols) {
      const fn = bodies.get(sym.id);
      if (!fn) continue;
      const steps = operations(sym.id, fn, checker, target, signal);
      const diagram = buildLogicDiagram(steps, sym.name);
      const calls: { target: string; name: string; moduleId: string; modulePath: string }[] = [];
      const seenCalls = new Set<string>();
      for (const step of steps) {
        if (step.kind !== "call") continue;
        if (localIds.has(step.target) && step.target !== sym.id) {
          const key = `${sym.id}\0${step.target}`;
          const edge = internalEdges.get(key) ?? { from: sym.id, to: step.target, count: 0 };
          edge.count++;
          internalEdges.set(key, edge);
        }
        if (!seenCalls.has(step.target)) {
          seenCalls.add(step.target);
          const info = symbolInfo.get(step.target);
          if (info) calls.push({ target: step.target, ...info });
        }
      }
      const externalCalls = [
        ...new Set(
          steps
            .filter((s) => s.kind === "unresolved")
            .map((s) => s.label.split("(")[0]?.trim() ?? s.label)
            .filter(Boolean),
        ),
      ].slice(0, 8);
      functions.push({
        id: sym.id,
        name: sym.name,
        range: sym.declarations[0]?.range ?? { start: 0, end: 0 },
        params: diagram.params,
        summary: {
          steps: diagram.nodes.length,
          branches: diagram.nodes.filter((n) => n.kind === "decision").length,
          calls: calls.length,
          externalCalls: externalCalls.length,
          returns: diagram.nodes.filter((n) => n.kind === "return").length,
          throws: diagram.nodes.filter((n) => n.kind === "throw").length,
        },
        calls,
        externalCalls,
        diagram,
      });
    }

    return {
      repository,
      revision,
      analyzer,
      moduleId: mod.id,
      path: mod.path,
      functions,
      internalEdges: [...internalEdges.values()],
    };
  }
  function intent(signal?: AbortSignal) {
    return analyzeArchitectureIntent(index, diagnostics(signal), frameworkContext);
  }
  function folders(signal?: AbortSignal) {
    return analyzeFolderBoundaries(index, intent(signal));
  }
  function featureCatalog(signal?: AbortSignal) {
    const report = diagnostics(signal);
    const arch = analyzeArchitectureIntent(index, report, frameworkContext);
    const features = discoverPlatformFeatures(index, arch, report, frameworkContext);
    return { repository, revision, analyzer, intent: arch, features };
  }
  function featureEvolution(
    options: {
      readonly moduleId?: string;
      readonly entry?: string;
      readonly query?: string;
      readonly title?: string;
    },
    signal?: AbortSignal,
  ) {
    const report = diagnostics(signal);
    const arch = analyzeArchitectureIntent(index, report, frameworkContext);
    const byId = new Map(index.modules.map((m) => [m.id, m]));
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
  }
  function featureMap(
    options: { readonly entry?: string; readonly query?: string; readonly title?: string },
    signal?: AbortSignal,
  ) {
    const report = diagnostics(signal);
    const arch = analyzeArchitectureIntent(index, report);
    let entry = options.entry;
    let title = options.title;
    if (!entry && options.query) {
      const term = options.query.trim().toLowerCase();
      if (!term) throw new AnalysisInputError("Provide a feature query or symbol entry.");
      const wfMatch = report.workflows.find(
        (w) => w.entry && bodies.has(w.entry) && w.name.toLowerCase().includes(term),
      );
      if (wfMatch?.entry) {
        entry = wfMatch.entry;
        title ??= wfMatch.name;
      } else {
        let best: { id: string; score: number; label: string } | undefined;
        for (const mod of index.modules) {
          const modInfo = arch.modules[mod.id];
          const baseScore = modInfo ? modInfo.importance : 0;
          const fileHits = mod.path.toLowerCase().includes(term);
          for (const sym of mod.symbols) {
            if (!bodies.has(sym.id)) continue;
            const symLower = sym.name.toLowerCase();
            if (!fileHits && !symLower.includes(term)) continue;
            const score =
              (symLower === term ? 200 : symLower.includes(term) ? 100 : 30) + baseScore;
            if (!best || score > best.score) {
              best = { id: sym.id, score, label: `${sym.name}()` };
            }
          }
        }
        if (!best) {
          throw new AnalysisInputError(`No traceable feature found matching "${options.query}".`);
        }
        entry = best.id;
        title ??= best.label;
      }
    }
    if (!entry || !bodies.has(entry)) {
      throw new AnalysisInputError("Unknown or unsupported feature entry.");
    }
    const forward = trace({ entry, direction: "forward" }, signal);
    return buildFeatureMap(index, forward, arch, title);
  }
  return {
    functions: [...bodies.keys()],
    frameworks: frameworkContext.frameworks,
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
