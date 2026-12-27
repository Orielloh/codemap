import { createHash } from "node:crypto";
import {
  coverageFor,
  type EvaluationCase,
  evaluationCaseLimit,
  evaluationPlan,
  moduleId,
  readEvaluation,
  type Step,
} from "@codemap/air";
import ts from "typescript";
import { emitSuite } from "./implementation.js";
import { AnalysisInputError } from "./input.js";
import { type Body, implementation } from "./operations.js";
import type { TypeScriptProject } from "./project.js";

type Declaration = Pick<EvaluationCase, "range" | "line">;
export type Probe = { step: Step; slot: number };

function suiteCases(
  file: ts.SourceFile,
  wrap: (node: ts.Node, prefix: string) => void,
  identity: ReturnType<typeof createHash>,
) {
  const imports = new Set<string>();
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "node:test" ||
      statement.importClause?.isTypeOnly
    )
      continue;
    const clause = statement.importClause;
    if (clause?.name) imports.add(clause.name.text);
    const names = clause?.namedBindings;
    if (names && ts.isNamedImports(names))
      for (const item of names.elements)
        if (!item.isTypeOnly && (item.propertyName ?? item.name).text === "test")
          imports.add(item.name.text);
  }
  const cases: Declaration[] = [];
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement)) continue;
    const call = statement.expression;
    if (
      !ts.isCallExpression(call) ||
      !ts.isIdentifier(call.expression) ||
      !imports.has(call.expression.text)
    )
      continue;
    const [name, callback] = call.arguments;
    if (
      call.arguments.length !== 2 ||
      !name ||
      !ts.isStringLiteral(name) ||
      !callback ||
      !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
      callback.parameters.length > 1 ||
      callback.asteriskToken
    )
      throw new AnalysisInputError(
        "Expected test('name', callback) with at most one context parameter.",
      );
    const start = call.getStart(file);
    identity.update(JSON.stringify([0, name.text]));
    wrap(callback, `__codemapEvaluation.test(${cases.length},`);
    cases.push({
      range: { start, end: call.end },
      line: file.getLineAndCharacterOfPosition(start).line + 1,
    });
  }
  if (!cases.length || cases.length > evaluationCaseLimit)
    throw new AnalysisInputError(
      `Choose a suite with 1–${evaluationCaseLimit} direct, named node:test declarations.`,
    );
  return cases;
}

// All coordinates refer to the original text. Outer probes open first, including when
// an expression-bodied arrow, its returned call and a predicate share a start offset.
function instrument(
  file: ts.SourceFile,
  probes: Probe[],
  runtime: boolean,
  assertions?: ReadonlySet<number>,
) {
  const inserts: { at: number; order: number; text: string }[] = [];
  function wrap(node: ts.Node, prefix: string) {
    inserts.push(
      // The original expression may touch a keyword, e.g. return(x).
      { at: node.getStart(file), order: -node.end, text: `(${prefix}(` },
      { at: node.end, order: 1, text: ")))" },
    );
  }
  const identity = createHash("sha256");
  const cases = assertions ? suiteCases(file, wrap, identity) : [];
  const locations = new Map<string, ts.Node>();
  const starts = new Set(probes.map(({ step }) => step.range.start));
  const entries = new Map<number, Body>();
  function visit(node: ts.Node) {
    if (!runtime && assertions && ts.isCallExpression(node)) {
      const offset = node.getStart(file);
      if (
        assertions.has(offset) &&
        cases.some(({ range }) => offset >= range.start && node.end <= range.end)
      )
        wrap(node, `__codemapEvaluation.assertion(${offset},`);
    }
    if (ts.isIdentifier(node) && node.text === "__codemapEvaluation")
      throw new AnalysisInputError("Reserved evaluation name in source.");
    const fn = implementation(node);
    if (fn?.body) {
      const name = fn.name ?? (ts.isVariableDeclaration(node) ? node.name : fn);
      entries.set(name.getStart(file), fn);
    }
    if (
      (ts.isExpression(node) ||
        ts.isReturnStatement(node) ||
        ts.isThrowStatement(node) ||
        ts.isCatchClause(node) ||
        ts.isVariableDeclaration(node)) &&
      starts.has(node.getStart(file))
    ) {
      // A catch declaration and its identifier can have identical ranges.
      const key = `${node.getStart(file)}:${node.end}`;
      if (!locations.has(key)) locations.set(key, node);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  // At equal source ranges the consuming operation must wrap its input, so it records last.
  const ordered = runtime
    ? [
        ...probes.filter((p) => p.step.kind === "entry"),
        ...probes.filter((p) => p.step.kind !== "entry").reverse(),
      ]
    : probes;
  for (const { step, slot } of ordered) {
    const { start, end } = step.range;
    const hit = runtime
      ? `__codemapEvaluation.mark("${step.kind}",${slot}`
      : `__codemapEvaluation.hit(${slot}`;
    if (step.kind === "entry") {
      const fn = entries.get(start);
      const body = fn?.body;
      if (!body) throw new AnalysisInputError("Missing implementation body.");
      if (runtime && fn.asteriskToken)
        throw new AnalysisInputError("Generators require a separate execution model.");
      const asyncBody = !!fn.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.AsyncKeyword);
      const span = `__codemapEvaluation.span(${slot},${asyncBody},${asyncBody ? "async " : ""}()=>`;
      if (ts.isBlock(body)) {
        let at = body.getStart(file) + 1;
        for (const statement of body.statements) {
          if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression))
            break;
          at = statement.end;
        }
        if (runtime) {
          inserts.push(
            { at, order: -Infinity, text: `;return ${span}{` },
            { at: body.end - 1, order: 2, text: "});" },
          );
        } else inserts.push({ at, order: -Infinity, text: `;${hit});` });
      } else wrap(body, runtime ? span : `(${hit}),`);
      continue;
    }
    const node = locations.get(`${start}:${end}`);
    if (!node) throw new AnalysisInputError("Missing evaluation target.");
    if (runtime && step.kind === "decision" && step.predicate === "catch") {
      const clause = ts.isCatchClause(node) ? node : node.parent;
      if (!ts.isCatchClause(clause)) throw new AnalysisInputError("Missing catch clause.");
      const name = clause.variableDeclaration?.name;
      inserts.push({
        at: clause.block.getStart(file) + 1,
        order: -Infinity,
        text: `;__codemapEvaluation.mark("catch",${slot},${name && ts.isIdentifier(name) ? name.text : "void 0"});`,
      });
      continue;
    }
    if (runtime && ts.isVariableDeclaration(node)) {
      const value = node.initializer;
      if (
        value &&
        ts.isIdentifier(node.name) &&
        !ts.isFunctionLike(value) &&
        !ts.isClassExpression(value)
      )
        wrap(value, `${hit},`);
      continue;
    }
    if (runtime && step.kind === "await" && ts.isAwaitExpression(node)) {
      wrap(node.expression, `__codemapEvaluation.mark("suspend",${slot},`);
      wrap(node, `__codemapEvaluation.mark("resume",${slot},`);
      continue;
    }
    if (ts.isReturnStatement(node) && !node.expression) {
      inserts.push({ at: start + 6, order: 0, text: ` void ${hit})` });
      continue;
    }
    const expression =
      ts.isThrowStatement(node) || ts.isReturnStatement(node) ? node.expression : node;
    if (!expression) throw new AnalysisInputError("Missing exit expression.");
    wrap(
      expression,
      step.kind === "decision" ? `__codemapEvaluation.${step.predicate}(${slot},` : `${hit},`,
    );
  }
  inserts.sort((a, b) => a.at - b.at || a.order - b.order);
  const parts = [];
  let cursor = 0;
  for (const { at, text } of inserts) {
    parts.push(file.text.slice(cursor, at), text);
    cursor = at;
  }
  parts.push(file.text.slice(cursor));
  return { cases, text: parts.join(""), identity: identity.digest("hex") };
}

export function emitProbedSuite(
  analysis: ReturnType<TypeScriptProject["analyze"]>,
  files: ReadonlyMap<string, string>,
  suite: string,
  points: Probe[],
  execution: boolean,
) {
  if (!/\.(test|spec)\.ts$/.test(suite))
    throw new AnalysisInputError("Select an indexed TypeScript test suite.");
  const { index } = analysis;
  const probes = new Map<string, Probe[]>();
  for (const { step, slot } of points) {
    const id = step.symbol.split("#")[0];
    if (!id) throw new AnalysisInputError("Missing evaluation module.");
    const group = probes.get(id) ?? [];
    group.push({ step, slot });
    probes.set(id, group);
  }
  let cases: Declaration[] = [];
  let identity = "";
  const runtime = emitSuite(index, files, suite, (path, source) => {
    const group = probes.get(moduleId(index.repository, path));
    if (!group && path !== suite) return source;
    const sourceFile = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const output = instrument(
      sourceFile,
      group ?? [],
      execution,
      path === suite ? (execution ? new Set<number>() : analysis.assertionSites(suite)) : undefined,
    );
    if (path === suite) {
      cases = output.cases;
      identity = output.identity;
    }
    return output.text;
  });
  return { runtime, cases, identity };
}

export function prepareEvaluation(
  analysis: ReturnType<TypeScriptProject["analyze"]>,
  files: ReadonlyMap<string, string>,
  entry: string,
  suite: string,
) {
  const { index } = analysis;
  const trace = analysis.trace({ entry, direction: "forward" });
  const plan = evaluationPlan(trace);
  // One predicate probe selects between two adjacent outcome slots.
  const points = plan.targets.flatMap(({ step }, slot) =>
    plan.targets[slot - 1]?.step === step ? [] : [{ step, slot }],
  );
  const { runtime, cases } = emitProbedSuite(analysis, files, suite, points, false);
  const { repository, revision, analyzer, config } = index;
  const review = {
    schemaVersion: 1,
    scope: "functionality-evaluation",
    repository,
    revision,
    analyzer,
    config,
    entry,
    suite,
    targets: plan.targets.map((t) => t.id),
    cases,
    truncated: trace.truncated,
    unknown: plan.unknown.length,
  };
  function report(
    node: string,
    recordedAt: string,
    baseline: string,
    instrumented: string,
    observations: unknown,
  ) {
    if (!Array.isArray(observations) || observations.length !== cases.length)
      throw new AnalysisInputError("Incomplete test observations.");
    const evidence = readEvaluation(
      {
        ...review,
        status: "passed",
        node,
        recordedAt,
        baseline,
        instrumented,
        cases: cases.map((item, i) => {
          const result: unknown = observations[i];
          if (
            !result ||
            typeof result !== "object" ||
            !("hits" in result) ||
            !("assertions" in result)
          )
            throw new AnalysisInputError("Invalid case observations.");
          return { ...item, hits: result.hits, assertions: result.assertions };
        }),
      },
      index,
      trace,
    );
    const coverage = coverageFor(plan, evidence.cases);
    return {
      ...evidence,
      truncated: trace.truncated,
      observed: coverage.observed,
      entryCases: coverage.entryCases,
      gaps: coverage.gaps,
    };
  }
  return { review, runtime, report };
}
