import { strict as assert } from "node:assert";
import {
  coverageFor,
  evaluationCaseLimit,
  evaluationPlan,
  moduleId,
  Proposal,
  proposalBase,
  traceLimit,
} from "@codemap/air";
import { TypeScriptProject } from "@codemap/typescript-analysis";

// One configured entry reaches a long cycle. A recursive file walk overflowed the stack at this size.
const count = 2_000;
const files = new Map([["tsconfig.json", '{"files":["src/m0.ts"]}']]);
for (let i = 0; i < count; i++) {
  const next = (i + 1) % count;
  files.set(
    `src/m${i}.ts`,
    `import { step as next } from './m${next}.js'; export function step(){return next()}`,
  );
}

const project = new TypeScriptProject("cycle");
function measure(label: string) {
  const start = performance.now();
  const analysis = project.analyze(files);
  const snapshot = analysis.index;
  const ms = performance.now() - start;
  assert.equal(snapshot.modules.length, count);
  const ids = new Set(
    snapshot.modules.flatMap((module) => module.symbols.map((symbol) => symbol.id)),
  );
  assert.equal(ids.size, count);
  for (const module of snapshot.modules) {
    const target = module.dependencies[0]?.bindings[0]?.target;
    assert.ok(target && ids.has(target));
    assert.equal(module.references[0]?.target, target);
  }
  console.log(
    `${label}, ${count} modules, ${ms.toFixed(1)} ms, ${Math.round(process.memoryUsage().rss / 1024 / 1024)} MiB process RSS`,
  );
  assert.ok(ms < 5000, "Project index exceeded the 5 second regression budget");
  const diagnosticStart = performance.now();
  const report = analysis.diagnostics();
  const elapsed = performance.now() - diagnosticStart;
  assert.equal(report.profiles.length, count);
  assert.equal(report.regions[0]?.components.length, 1);
  const cycles = report.findings.filter((f) => f.rule === "cycle");
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0]?.links.length, count);
  assert.equal(cycles[0]?.modules.length, count);
  assert.ok(elapsed < 2000, "Diagnostics exceeded the two second regression budget");
  console.log(`  diagnostics, ${report.findings.length} findings, ${elapsed.toFixed(1)} ms`);
  const draft = new Proposal(
    proposalBase(snapshot, report),
    "Preview a shortcut",
    "Check the return path.",
  );
  const port = { kind: "port", name: "next", channel: "request", contract: "Step@1" } as const;
  draft.record({ ...port, component: moduleId("cycle", "src/m0.ts"), direction: "output" });
  draft.record({ ...port, component: moduleId("cycle", "src/m2.ts"), direction: "input" });
  const previewStart = performance.now();
  const warnings = draft.preview({ kind: "connect", output: 1, input: 2, replace: null });
  const previewTime = performance.now() - previewStart;
  assert.match(warnings.join(" "), /cycle/);
  assert.equal(draft.head, 2);
  assert.ok(previewTime < 100, "Connection preview exceeded the 100 ms regression budget");
  console.log(`  proposal preview, ${previewTime.toFixed(1)} ms`);
  const entry = analysis.functions[0];
  assert.ok(entry);
  for (const direction of ["forward", "reverse", "both"] as const) {
    const started = performance.now();
    const trace = analysis.trace({ entry, direction });
    const duration = performance.now() - started;
    assert.ok(trace.truncated);
    // The raw traversal budget applies before filtering unrelated caller statements.
    assert.ok(trace.steps.length <= traceLimit);
    assert.equal(
      trace.steps.filter((step) => step.kind === "entry").length,
      Math.ceil(traceLimit / 3),
    );
    assert.ok(
      trace.steps.filter((step) => step.kind === "call").length >= Math.floor(traceLimit / 3),
    );
    assert.ok(trace.steps.every((s) => s.kind !== "call" || ids.has(s.target)));
    assert.ok(duration < 2000, "Trace exceeded the two second regression budget");
    console.log(`  ${direction}, ${trace.steps.length} steps, ${duration.toFixed(1)} ms`);
    if (direction === "forward") {
      const start = performance.now();
      const plan = evaluationPlan(trace);
      const cases = Array.from({ length: evaluationCaseLimit }, (_, i) => ({
        range: { start: i, end: i + 1 },
        line: 1,
        hits: plan.targets.map((_, slot) => slot),
        assertions: [],
      }));
      const coverage = coverageFor(plan, cases);
      const elapsed = performance.now() - start;
      assert.ok(plan.truncated);
      assert.equal(coverage.entryCases.length, evaluationCaseLimit);
      assert.equal(coverage.observed, plan.targets.length);
      assert.ok(elapsed < 100, "Coverage aggregation exceeded 100 ms");
      console.log(
        `  coverage, ${coverage.observed} targets × ${cases.length} tests, ${elapsed.toFixed(1)} ms`,
      );
    }
  }
}

measure("Cold project");
files.set(
  "src/m1.ts",
  "import { step as next } from './m2.js'; export function step(){return next()+1}",
);
measure("Single edit");
