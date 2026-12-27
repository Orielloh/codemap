import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { coverageFor, evaluationPlan, moduleId, readEvaluation, symbolId } from "@codemap/air";
import { prepareEvaluation, TypeScriptProject } from "@codemap/typescript-analysis";

const files = new Map([
  ["tsconfig.json", "{}"],
  [
    "checkout.ts",
    `import { price } from "./pricing.js";
export function checkout(units:number, discount?:number){
  if(units < 0) throw new Error("invalid units");
  const rate = discount ?? 1;
  return price(units) * rate;
}`,
  ],
  ["pricing.ts", "export const price = (units:number) => units > 9 ? units * 8 : units * 10;"],
  [
    "checkout.test.ts",
    `import {test} from "node:test";
import {strict as assert} from "node:assert";
import {checkout} from "./checkout.js";
import {price} from "./pricing.js";
checkout(12,0.5);
test("standard",async()=>{await Promise.resolve();assert.equal(checkout(5),50)});
test("zero discount",()=>assert.equal(checkout(5,0),0));
test("other functionality",()=>assert.equal(price(12),96));`,
  ],
]);

const suite = "checkout.test.ts";
const entry = symbolId(moduleId("shop", "checkout.ts"), "checkout");
const analysis = new TypeScriptProject("shop").analyze(files);
const trace = analysis.trace({ entry, direction: "forward" });
const plan = evaluationPlan(trace);

function checkout(t: TestContext, source = files) {
  const cwd = mkdtempSync(join(tmpdir(), "codemap-evaluation-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [path, text] of source) writeFileSync(join(cwd, path), text);
  function run(code: number, ...args: string[]) {
    const result = spawnSync(
      process.execPath,
      [resolve("apps/cli/dist/evaluate.js"), "shop", entry, suite, ...args],
      { cwd, encoding: "utf8", timeout: 40000 },
    );
    assert.ifError(result.error);
    const text = result.stdout || result.stderr;
    assert.equal(result.status, code, text);
    return JSON.parse(text);
  }
  const review = run(0);
  assert.equal(review.status, "awaiting-approval");
  assert.equal(review.review.cases.length, 3);
  return { cwd, run, measure: (status: number) => run(status, "--approve", review.approvalDigest) };
}

test("per-test observations separate entry paths, module initialization and unrelated callers", (t) => {
  const { measure } = checkout(t);
  const raw = measure(0);
  const result = readEvaluation(raw, analysis.index, trace);
  const coverage = coverageFor(plan, result.cases);
  assert.deepEqual(coverage.entryCases, [0, 1]);
  assert.deepEqual(coverage.unchecked, []);
  assert.deepEqual(
    result.cases.map((c) => c.assertions.length),
    [1, 1, 1],
  );
  assert.equal(result.cases.length, 3);
  assert.equal(coverage.observed, 9);
  assert.equal(coverage.missing, 3);
  assert.equal(plan.unknown[0]?.kind, "unresolved");
  const outcomes = plan.targets.map(({ step, outcome }, i) => [
    step.label,
    outcome,
    coverage.byTarget[i],
  ]);
  assert.deepEqual(
    outcomes.filter(([label]) => label === "discount"),
    [
      ["discount", "nullish", [0]],
      ["discount", "present", [1]],
    ],
  );
  assert.deepEqual(
    outcomes.find(([label]) => label === "price(units)"),
    ["price(units)", "call returned", [0, 1]],
  );
  assert.deepEqual(
    outcomes.find(([label, outcome]) => label === "units > 9" && outcome === "true"),
    ["units > 9", "true", []],
  );
  assert.ok(raw.gaps.some((gap: { check: string }) => gap.check.includes("assert the error")));
  assert.equal(JSON.stringify(raw).includes("invalid units"), false);
  for (const patch of [
    { revision: "other" },
    { entry: "other" },
    { status: "failed" },
    { cases: [{ ...result.cases[0], assertions: [-1] }] },
    { instrumented: "invalid" },
    { cases: [] },
    { targets: [...result.targets].reverse() },
    { cases: [result.cases[0], result.cases[0]] },
    { cases: [{ ...result.cases[0], hits: [0, 0] }] },
    { cases: [{ ...result.cases[0], hits: [result.targets.length] }] },
  ])
    assert.throws(() => readEvaluation({ ...result, ...patch }, analysis.index, trace));
});

test("a negative test exercises the throw without completing the pricing call", (t) => {
  const modified = new Map(files);
  modified.set(
    suite,
    files
      .get(suite)
      ?.replace("assert.equal(price(12),96)", "assert.throws(()=>checkout(-1),/invalid units/)") ??
      "",
  );
  const result = checkout(t, modified).measure(0);
  const snapshot = new TypeScriptProject("shop").analyze(modified);
  const current = snapshot.trace({ entry, direction: "forward" });
  const negative = readEvaluation(result, snapshot.index, current).cases[2];
  assert.ok(negative);
  assert.equal(negative.assertions.length, 1);
  assert.deepEqual(
    negative.hits.map((i) => evaluationPlan(current).targets[i]?.outcome),
    ["entered", "true", "throw reached"],
  );
});

test("passing without a completed Node assertion leaves a gap, including shadowed names and late work", (t) => {
  const source = new Map(files);
  source.set(
    suite,
    `import test from "node:test";
import {strict as assert} from "node:assert";
import {checkout} from "./checkout.js";
test("no check",()=>{checkout(2); if (false) assert.ok(false)});
test("shadow",()=>{const assert={ok(value:number){return value}}; assert.ok(checkout(3))});
test("detached",()=>{queueMicrotask(()=>checkout(10))});`,
  );
  const raw = checkout(t, source).measure(0);
  assert.deepEqual(raw.entryCases, [0, 1]);
  assert.deepEqual(raw.cases[2].hits, []);
  assert.deepEqual(
    raw.gaps
      .filter((g: { id: string }) => g.id.startsWith("case:"))
      .map((g: { id: string }) => g.id),
    ["case:0", "case:1"],
  );
});

test("probes preserve token boundaries, short circuiting, writes and bare returns", (t) => {
  const source = new Map(files);
  source.set(
    "checkout.ts",
    `export function checkout(x:number){
    if(x<0)return;
    let seen=0;
    return(x && ++seen);
  }`,
  );
  source.set(
    suite,
    `import {test} from "node:test";
import {equal} from "node:assert/strict";
import {checkout} from "./checkout.js";
test("empty",()=>equal(checkout(-1),undefined));
test("skip",()=>equal(checkout(0),0));
test("take",()=>equal(checkout(2),1));`,
  );
  const result = checkout(t, source).measure(0);
  assert.equal(result.status, "passed");
  assert.deepEqual(result.gaps, []);
  const write = result.targets.findIndex((id: string) => id.endsWith("/write completed"));
  assert.ok(write >= 0);
  assert.equal(result.cases[1].hits.includes(write), false);
  assert.equal(result.cases[2].hits.includes(write), true);
});

test("instrumentation-sensitive behavior rejects the entire measurement", (t) => {
  const source = new Map(files);
  source.set(
    suite,
    files
      .get(suite)
      ?.replace(
        "assert.equal(price(12),96)",
        'assert.equal("__codemapEvaluation" in globalThis,false)',
      ) ?? "",
  );
  const raw = checkout(t, source).measure(2);
  assert.equal(raw.status, "measurement-rejected");
  assert.equal(raw.cases, undefined);
});

test("stale approval and failing tests produce no passing evidence", (t) => {
  const broken = new Map(files);
  broken.set(suite, files.get(suite)?.replace("checkout(5),50", "checkout(5),51") ?? "");
  const { run, cwd, measure } = checkout(t, broken);
  assert.match(run(1, "--approve", "x").error, /Approval/);
  const failed = measure(2);
  assert.equal(failed.status, "baseline-rejected");
  assert.equal(failed.cases, undefined);
  writeFileSync(join(cwd, "pricing.ts"), "export const price=(x:number)=>x");
  assert.match(measure(1).error, /Approval/);
});

test("unsupported decisions and dispatch remain unknown, slices and unsupported suites fail closed", () => {
  const project = new TypeScriptProject("shop").analyze(
    new Map([
      ...files,
      ["checkout.ts", `export function checkout(items = []){for(const item of items) item();}`],
    ]),
  );
  const full = project.trace({ entry, direction: "forward" });
  assert.deepEqual(
    evaluationPlan(full).unknown.map((s) => s.kind),
    ["decision", "decision", "unresolved"],
  );
  assert.throws(() => evaluationPlan({ ...trace, slice: [] }), /forward/);
  assert.throws(() => prepareEvaluation(analysis, files, entry, "pricing.ts"), /test suite/);
});
