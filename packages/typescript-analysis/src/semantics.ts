import {
  diagnose,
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
) {
  const { repository, revision, analyzer } = index;
  const context = { repository, revision, analyzer };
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
  return { functions: [...bodies.keys()], trace, diagnostics };
}
