import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import {
  compareExecutions,
  cpuCostUsd,
  type ExecutionCase,
  executionLimit,
  failureImpact,
  moduleId,
  readExecution,
  symbolId,
  timeline,
} from "@codemap/air";
import { TypeScriptProject } from "@codemap/typescript-analysis";

const files = new Map([
  ["tsconfig.json", "{}"],
  [
    "charge.ts",
    `import { reserve } from "./stock.js";
let total=0;
export async function charge(q:number){
  const first=reserve(q);
  const audit=reserve(0);
  try {
    const [units] = await Promise.all([first,audit]);
    total += units;
    return units;
  } catch (error) {
    total = 0;
    if (q < -1) throw error;
    return 0;
  }
}`,
  ],
  [
    "stock.ts",
    `export async function reserve(q:number) {
  await new Promise(r=>setTimeout(r,4));
  if (q<0) throw new Error("private detail");
  return q;
}`,
  ],
  [
    "charge.test.ts",
    `import test from "node:test";
import assert from "node:assert/strict";
import {charge} from "./charge.js";
test("success",async()=>assert.equal(await charge(3),3));
test("fallback",async()=>assert.equal(await charge(-1),0));
test("unhandled",async()=>{await charge(-2)});`,
  ],
]);

const entry = symbolId(moduleId("shop", "charge.ts"), "charge");
const reserve = symbolId(moduleId("shop", "stock.ts"), "reserve");
const analysis = new TypeScriptProject("shop").analyze(files);
const trace = analysis.trace({ entry, direction: "forward" });

function fixture(t: TestContext, source = files) {
  const cwd = mkdtempSync(join(tmpdir(), "codemap-runtime-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [path, text] of source) writeFileSync(join(cwd, path), text);
  function run(status: number, ...args: string[]) {
    const result = spawnSync(
      process.execPath,
      [resolve("apps/cli/dist/evaluate.js"), "--runtime", "shop", entry, "charge.test.ts", ...args],
      { cwd, encoding: "utf8", timeout: 40000 },
    );
    assert.ifError(result.error);
    const json = result.stdout || result.stderr;
    assert.equal(result.status, status, json.slice(0, 350));
    return JSON.parse(json);
  }
  const review = run(0);
  assert.equal(review.status, "awaiting-approval");
  assert.equal(review.review.scope, "runtime-execution");
  return { run, cwd, capture: (status: number) => run(status, "--approve", review.approvalDigest) };
}

test("two parallel branches, a contained failure and an escaping error stay distinct", (t) => {
  const { capture } = fixture(t);
  const raw = capture(2);
  assert.doesNotMatch(JSON.stringify(raw), /private detail|unhandled|Error:|stack/);
  const report = readExecution(raw, analysis.index, trace);
  const [ok, recovered, failed] = report.cases;
  assert.ok(ok && recovered && failed);
  assert.deepEqual(
    report.cases.map((c) => c.status),
    ["passed", "passed", "failed"],
  );
  const normal = timeline(trace, ok);
  assert.equal(normal.spans.length, 3);
  assert.deepEqual(
    normal.spans.map((s) => s.parent),
    [null, 0, 0],
  );
  assert.equal(normal.summary.peakSiblings, 2);
  assert.equal(normal.summary.pending, 0);
  assert.ok(normal.summary.coveredUs <= ok.elapsedUs);
  assert.equal(normal.waits.size, 3);
  assert.ok(
    ok.events.findIndex((e) => e.kind === "call") < ok.events.findIndex((e) => e.kind === "bind"),
  );
  assert.equal(normal.state.size, 3);
  const path = timeline(trace, recovered).failures.get(1);
  assert.ok(path);
  assert.deepEqual(
    path.map((i) => recovered.events[i]?.kind),
    ["throw", "fail", "catch"],
  );
  assert.deepEqual(failureImpact(trace, recovered, path), {
    escaped: [reserve],
    possible: [entry],
  });
  const rethrow = timeline(trace, failed).failures.get(1);
  assert.ok(rethrow);
  assert.deepEqual(
    rethrow.map((i) => failed.events[i]?.kind),
    ["throw", "fail", "catch", "throw", "fail"],
  );
  assert.deepEqual(failureImpact(trace, failed, rethrow), {
    escaped: [reserve, entry],
    possible: [],
  });
  assert.notEqual(compareExecutions(ok, failed).divergence, null);
  const events = ok.events;
  for (const patch of [
    { revision: "stale" },
    { operations: [] },
    { scope: "functionality-evaluation" },
    ...[
      [{ ...events[0], parent: 0 }],
      [events[0], { ...events[1], atUs: -1 }],
      [{ ...events[0], payload: "x" }],
      [{ ...events[0], step: 1 }],
      [events[0], { ...events[1], atUs: ok.elapsedUs + 1 }],
      [events[0], { ...events[1], frame: 99 }],
    ].map((events) => ({ cases: [{ ...ok, events }] })),
  ])
    assert.throws(() => readExecution({ ...report, ...patch }, analysis.index, trace));
});

test("state versions stay local to a binding and excessive events leave an explicit gap", (t) => {
  const source = new Map(files);
  source.set(
    "charge.ts",
    `let balance=0;
export function charge(q:number){
 let count=0;
 while(count<q){balance+=1;count++}
 return count;
}`,
  );
  source.set(
    "charge.test.ts",
    `import test from "node:test";
import {charge} from "./charge.js";
test("repeat",()=>{charge(2);charge(2000)});`,
  );
  const { capture, cwd } = fixture(t, source);
  const project = new TypeScriptProject("shop").analyze(source);
  const flow = project.trace({ entry, direction: "forward" });
  const sample = readExecution(capture(0), project.index, flow).cases[0];
  assert.ok(sample);
  assert.equal(sample.events.length, executionLimit);
  assert.ok(sample.dropped > 0);
  const { state, summary } = timeline(flow, sample);
  const [init, balance, count, nextBalance, nextCount, secondInit, shared, local] = [
    ...state.keys(),
  ];
  assert.ok(init && balance && count && nextBalance && nextCount && secondInit && shared && local);
  assert.equal(sample.events[secondInit]?.kind, "bind");
  assert.notEqual(sample.events[init]?.frame, sample.events[secondInit]?.frame);
  assert.deepEqual([...state.values()].slice(0, 8), [
    null,
    null,
    init,
    balance,
    count,
    null,
    nextBalance,
    secondInit,
  ]);
  assert.equal(summary.pending, 1);
  writeFileSync(join(cwd, "charge.ts"), "export function charge(){}");
  assert.match(capture(1).error, /Approval/);
});

test("overlapping time is counted once, rate estimates use CPU and divergence ignores clocks", () => {
  const sample: ExecutionCase = {
    elapsedUs: 120,
    cpuUs: 80,
    line: 1,
    range: { start: 0, end: 5 },
    status: "passed",
    dropped: 0,
    events: [
      { atUs: 1, frame: 0, parent: null, step: 0, kind: "enter" },
      { atUs: 8, frame: 1, parent: 0, step: 0, kind: "enter" },
      { atUs: 30, frame: 0, step: 0, kind: "exit" },
      { atUs: 50, frame: 1, step: 0, kind: "exit" },
    ],
  };
  assert.equal(timeline(trace, sample).summary.coveredUs, 49);
  assert.equal(cpuCostUsd(3600000, 2), 0.002);
  assert.throws(() => cpuCostUsd(5, -1));
  assert.equal(
    compareExecutions(sample, {
      ...sample,
      events: sample.events.map((e) => ({ ...e, atUs: e.atUs + 3 })),
    }).divergence,
    null,
  );
  assert.equal(
    compareExecutions(sample, { ...sample, events: sample.events.slice(0, 1), dropped: 3 })
      .divergence,
    null,
  );
});
