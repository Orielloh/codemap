import { posix } from "node:path";
import {
  type DeclarationChange,
  type ModuleDependency,
  type ProjectIndex,
  Proposal,
  proposalBase,
  transactionChanges,
} from "@codemap/air";
import ts from "typescript";
import { AnalysisInputError, maxSourceBytes } from "./input.js";
import type { TypeScriptProject } from "./project.js";
import { staticDeclarations } from "./static-declarations.js";

type Analysis = ReturnType<TypeScriptProject["analyze"]>;
interface Edit extends DeclarationChange {
  readonly path: string;
  readonly start: number;
  readonly end: number;
  readonly before: string;
  readonly after: string;
}

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new AnalysisInputError(message);
}

function replacement(
  path: string,
  file: ts.SourceFile,
  literal: ts.StringLiteralLike,
  dependency: ModuleDependency,
  destination: string,
) {
  ensure(
    destination.endsWith(".ts") && !destination.endsWith(".d.ts"),
    "Redirects require a TypeScript implementation.",
  );
  let relative = posix.relative(posix.dirname(path), destination);
  if (!relative.startsWith(".")) relative = `./${relative}`;
  if (!dependency.specifier.endsWith(".ts")) relative = relative.replace(/\.ts$/, ".js");
  const original = dependency.range;
  return (
    file.text.slice(original.start, literal.getStart(file)) +
    JSON.stringify(relative) +
    file.text.slice(literal.end, original.end)
  );
}

function editsFor(
  filePath: string,
  source: string,
  changes: DeclarationChange[],
  index: ProjectIndex,
  paths: ReadonlyMap<string, string>,
) {
  const file = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true);
  const literals = new Map(
    [...staticDeclarations(file)].map(({ node, literal }) => [node.getStart(file), literal]),
  );
  const module = index.modules.find((m) => m.path === filePath);
  const declarations = new Map(module?.dependencies.map((d) => [d.id, d]));
  return changes.map((change) => {
    const dependency = declarations.get(change.declaration);
    ensure(dependency?.target === change.previous, "The original dependency no longer matches.");
    const { start, end } = dependency.range;
    const literal = literals.get(start);
    ensure(
      literal && literal.text === dependency.specifier,
      "The original module specifier no longer matches.",
    );
    const after = change.target
      ? replacement(filePath, file, literal, dependency, paths.get(change.target) ?? "")
      : "";
    return { ...change, path: filePath, start, end, before: source.slice(start, end), after };
  });
}

export function planImplementation(
  analysis: Analysis,
  files: ReadonlyMap<string, string>,
  document: unknown,
  suite: string,
) {
  const report = analysis.diagnostics();
  const base = proposalBase(analysis.index, report);
  const draft = Proposal.restore(base, document);
  const changes = transactionChanges(draft);
  ensure(
    /\.(test|spec)\.ts$/.test(suite) && analysis.index.modules.some((m) => m.path === suite),
    "Select an indexed .test.ts or .spec.ts suite.",
  );
  const groups = new Map<string, DeclarationChange[]>();
  for (const change of changes) {
    const path = base.paths.get(change.from) ?? "";
    ensure(
      path.endsWith(".ts") && !/\.(d|test|spec)\.ts$/.test(path),
      "Only non-test TypeScript implementation files can change.",
    );
    const edits = groups.get(path) ?? [];
    edits.push(change);
    groups.set(path, edits);
  }
  const edits: Edit[] = [];
  const sources = new Map<string, string>();
  for (const [path, group] of groups) {
    const original = files.get(path);
    ensure(original !== undefined, "Missing source file.");
    const selected = editsFor(path, original, group, analysis.index, base.paths).sort(
      (a, b) => a.start - b.start,
    );
    const chunks: string[] = [];
    let cursor = 0;
    for (const edit of selected) {
      ensure(edit.start >= cursor, "Overlapping declarations.");
      chunks.push(original.slice(cursor, edit.start), edit.after);
      cursor = edit.end;
    }
    chunks.push(original.slice(cursor));
    edits.push(...selected);
    sources.set(path, chunks.join(""));
  }
  const affected = new Set(changes.flatMap((c) => [c.from, c.previous, c.target]));
  const workflows = [
    ...new Set(report.profiles.filter((p) => affected.has(p.module)).flatMap((p) => p.workflows)),
  ];
  const review = {
    base: base.context,
    config: analysis.index.config,
    version: draft.head,
    objective: draft.objective,
    acceptance: draft.acceptance,
    suite,
    edits,
    workflows,
    declaredPorts: [...draft.design.ports].map(([version, port]) => ({ version, ...port })),
    warnings: draft.versions
      .filter((v) => draft.design.connections.has(`connection:${v.id}`))
      .flatMap((v) => v.warnings),
    limitations: [
      "Port labels and prose acceptance checks require human review.",
      "An import can have initialization effects. Review affected callers and privileges.",
      "The approved suite executes trusted code. File rollback cannot reverse external effects.",
    ],
  };
  return { review, sources };
}
export type ImplementationPlan = ReturnType<typeof planImplementation>;

function semanticRegressions(before: Analysis, after: Analysis) {
  const counts = new Map<string, number>();
  for (const issue of before.semanticIssues()) {
    const key = JSON.stringify(issue);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return after
    .semanticIssues()
    .filter((issue) => {
      const key = JSON.stringify(issue);
      const remaining = counts.get(key) ?? 0;
      counts.set(key, remaining - 1);
      return remaining <= 0;
    })
    .map(({ path, code }) => ({ path, code }));
}

// Declaration offsets shift after edits. Compare the full ordered declarations per file,
// consuming each surviving occurrence once, including parallel imports.
export function verifyImplementation(before: Analysis, after: Analysis, plan: ImplementationPlan) {
  const expected = new Map(plan.review.edits.map((edit) => [edit.declaration, edit]));
  const modules = new Map(after.index.modules.map((m) => [m.id, m]));
  const divergent: string[] = [];
  for (const original of before.index.modules) {
    const current = modules.get(original.id);
    if (!current) {
      divergent.push(original.path);
      continue;
    }
    modules.delete(original.id);
    let position = 0;
    const matches = original.dependencies.every((dep) => {
      const edit = expected.get(dep.id);
      if (edit?.target === null) return true;
      const actual = current.dependencies[position++];
      return (
        actual &&
        actual.kind === dep.kind &&
        actual.typeOnly === dep.typeOnly &&
        actual.target === (edit?.target ?? dep.target) &&
        (edit || actual.specifier === dep.specifier) &&
        actual.bindings.length === dep.bindings.length &&
        actual.bindings.every((binding, i) => {
          const previous = dep.bindings[i];
          return (
            previous &&
            binding.name === previous.name &&
            binding.typeOnly === previous.typeOnly &&
            (edit ? binding.target !== null : !previous.target || binding.target !== null)
          );
        })
      );
    });
    if (!matches || current.dependencies.length !== position) divergent.push(original.path);
  }
  for (const added of modules.values()) divergent.push(added.path);
  const regressions = semanticRegressions(before, after);
  const violations = after
    .diagnostics()
    .findings.filter((f) => f.rule === "denied")
    .map((f) => f.title);
  const operations = plan.review.edits.map((edit) => ({
    declaration: edit.declaration,
    connection: edit.connection,
    conforms: !divergent.includes(edit.path),
  }));
  return {
    passed: !divergent.length && !violations.length && !regressions.length,
    operations,
    divergent,
    violations,
    regressions,
  };
}

// Emit only the statically reachable test closure. Never load project plugins or build scripts.
export function emitSuite(
  index: ProjectIndex,
  files: ReadonlyMap<string, string>,
  suite: string,
  instrument?: (path: string, source: string) => string,
) {
  const modules = new Map(index.modules.map((m) => [m.id, m]));
  const entry = index.modules.find((m) => m.path === suite);
  ensure(entry, "Missing behavioral suite.");
  const pending = new Set([entry]);
  const emitted = new Map<string, string>();
  let bytes = 0;
  for (const file of pending) {
    ensure(
      file.path.endsWith(".ts") && !file.path.endsWith(".d.ts"),
      "The suite requires executable .ts modules.",
    );
    const source = files.get(file.path);
    ensure(source !== undefined, "Missing test dependency.");
    bytes += Buffer.byteLength(source);
    ensure(bytes <= maxSourceBytes, "Test suite exceeds the 4 MiB source budget.");
    const result = ts.transpileModule(instrument ? instrument(file.path, source) : source, {
      fileName: file.path,
      compilerOptions: {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        rewriteRelativeImportExtensions: true,
      },
      reportDiagnostics: true,
    });
    ensure(
      !result.diagnostics?.some((d) => d.category === ts.DiagnosticCategory.Error),
      "Unable to compile the test closure.",
    );
    // TypeScript elides unused imports. Only follow declarations that survive emission.
    const jsPath = file.path.replace(/\.ts$/, ".js");
    const js = ts.createSourceFile(jsPath, result.outputText, ts.ScriptTarget.ES2023);
    const indexed = new Map(
      file.dependencies
        .filter((dependency) => !dependency.typeOnly)
        .map(({ specifier, target }) => [specifier.replace(/\.ts$/, ".js"), target]),
    );
    for (const { literal } of staticDeclarations(js)) {
      const specifier = literal.text;
      if (specifier.startsWith("node:")) continue;
      const id = indexed.get(specifier);
      const target = id && modules.get(id);
      ensure(
        target && /^\.{1,2}\/.*\.js$/.test(specifier),
        "Behavioral tests support relative .ts and .js imports and Node built-ins.",
      );
      ensure(
        posix.join(posix.dirname(file.path), specifier).replace(/\.js$/, ".ts") === target.path,
        "The runtime path must match the indexed dependency.",
      );
      pending.add(target);
      ensure(pending.size <= 256, "Test suite exceeds 256 reachable modules.");
    }
    emitted.set(jsPath, result.outputText);
  }
  return emitted;
}
