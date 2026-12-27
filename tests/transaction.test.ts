import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type TestContext, test } from "node:test";
import { moduleId, Proposal, proposalBase, transactionChanges } from "@codemap/air";
import {
  planImplementation,
  TypeScriptProject,
  verifyImplementation,
} from "@codemap/typescript-analysis";

const cli = resolve("apps/cli/dist/transaction.js");
const start = moduleId("fixture", "start.ts");
const original =
  "\uFEFFimport { fee } from './legacy.js';\r\nimport './audit.js';\r\nexport function total(value:number){return fee(value)}\r\n";
const tests = `import {test} from "node:test";
import {strict as assert} from "node:assert";
import {total} from "./start.js";
test("zero",()=>assert.equal(total(0),0));
test("standard rate",()=>assert.equal(total(50),100));`;

function setup(replacement = "export function fee(n:number){return 2*n}", suite = tests) {
  const files = new Map([
    ["tsconfig.json", "{}"],
    ["start.ts", original],
    ["audit.ts", "export {};"],
    ["legacy.ts", "export function fee(value:number){return value*2}"],
    ["next.ts", replacement],
    ["price.test.ts", suite],
  ]);
  const analysis = new TypeScriptProject("fixture").analyze(files);
  const base = proposalBase(analysis.index, analysis.diagnostics());
  const [first, second] = base.outgoing.get(start) ?? [];
  assert.ok(first && second);
  const draft = new Proposal(base, "Use the new pricing policy", "Preserve both rates.");
  draft.record({
    kind: "port",
    component: start,
    name: "quote",
    direction: "output",
    channel: "request",
    contract: "Price@1",
  });
  draft.record({
    kind: "port",
    component: moduleId("fixture", "next.ts"),
    name: "fee",
    direction: "input",
    channel: "request",
    contract: "Price@1",
  });
  draft.record({ kind: "connect", output: 1, input: 2, replace: first });
  draft.record({ kind: "disconnect", link: second });
  return { files, draft, analysis };
}

function fixture(t: TestContext, replacement?: string, suite?: string) {
  const { files, draft } = setup(replacement, suite);
  const cwd = mkdtempSync(join(tmpdir(), "codemap-fixture-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [path, text] of files) writeFileSync(join(cwd, path), text);
  const proposal = join(cwd, "proposal.json");
  writeFileSync(proposal, JSON.stringify(draft.document()));
  const args = ["fixture", "proposal.json", "price.test.ts"];
  function run(status: number, ...argv: string[]) {
    const result = spawnSync(process.execPath, [cli, ...argv], {
      cwd,
      encoding: "utf8",
      timeout: 30000,
    });
    assert.ifError(result.error);
    const raw = result.stdout || result.stderr;
    const resultBody = JSON.parse(raw);
    if (resultBody.source) {
      assert.match(resultBody.id, /^codemap-work-[a-zA-Z0-9]{6}$/);
      const root = join(realpathSync(tmpdir()), resultBody.id);
      assert.equal(resultBody.source, join(root, "source"));
      t.after(() => rmSync(root, { recursive: true, force: true }));
    }
    assert.equal(result.status, status, raw);
    return resultBody;
  }
  const review = run(0, "review", ...args);
  assert.equal(review.status, "awaiting-approval");
  assert.equal(review.edits.length, 2);
  const apply = (status: number) =>
    run(status, "apply", ...args, "--approve", review.approvalDigest);
  return { cwd, proposal, run, args, review, apply };
}

test("only the selected branch produces edits and reanalysis detects an unchanged dependency", () => {
  const { draft, analysis, files } = setup();
  draft.undo();
  const plan = planImplementation(analysis, files, draft.document(), "price.test.ts");
  assert.equal(plan.review.edits.length, 1);
  assert.equal(plan.sources.get("start.ts"), original.replace("'./legacy.js'", '"./next.js"'));
  assert.equal(verifyImplementation(analysis, analysis, plan).passed, false);
  draft.redo();
  const full = planImplementation(analysis, files, draft.document(), "price.test.ts");
  const partial = new TypeScriptProject("fixture").analyze(new Map([...files, ...plan.sources]));
  assert.equal(verifyImplementation(analysis, partial, full).passed, false);
  draft.record({ kind: "component", path: "new.ts" });
  assert.throws(() => transactionChanges(draft), /explicit implementation/);
});

test("chained redirects preserve the original declaration across proposal branches", () => {
  const { draft } = setup();
  draft.undo();
  const target = moduleId("fixture", "audit.ts");
  const input = draft.record({
    kind: "port",
    component: target,
    name: "auditFee",
    direction: "input",
    channel: "request",
    contract: "Price@1",
  });
  draft.record({ kind: "connect", output: 1, input: input.id, replace: "connection:3" });
  const changes = transactionChanges(draft);
  assert.equal(changes.length, 1);
  assert.equal(changes[0]?.declaration, draft.base.outgoing.get(start)?.[0]);
  assert.equal(changes[0]?.target, target);
});

test("approval covers the exact document, suite and live checkout before staging", (t) => {
  const { cwd, proposal, run, args, apply } = fixture(t);
  assert.match(run(1, "apply", ...args).error, /approve|transaction/);
  assert.match(run(1, "apply", ...args, "--approve", "0".repeat(64)).error, /Approval/);
  const saved = readFileSync(proposal, "utf8");
  writeFileSync(proposal, `${saved}\n`);
  assert.match(apply(1).error, /Approval/);
  writeFileSync(proposal, saved);
  writeFileSync(join(cwd, "audit.ts"), "export const v=1;");
  assert.match(apply(1).error, /revision/);
  assert.equal(readFileSync(join(cwd, "start.ts"), "utf8"), original);
  assert.equal(readdirSync(cwd).length, 7);
});

test("approved edits execute only in isolation, retain a verified receipt and support guarded recovery", (t) => {
  const { cwd, run, apply } = fixture(t);
  const outcome = apply(0);
  assert.equal(outcome.status, "verified-in-isolation");
  assert.equal(outcome.baseline.tests.passed, 2);
  assert.deepEqual(outcome.baseline, outcome.candidate);
  assert.equal(outcome.structural.operations.length, 2);
  assert.ok(outcome.structural.passed);
  const path = join(outcome.source, "start.ts");
  const changed = readFileSync(path, "utf8");
  assert.equal(
    changed,
    original.replace("'./legacy.js'", '"./next.js"').replace("import './audit.js';", ""),
  );
  assert.equal(readFileSync(join(cwd, "start.ts"), "utf8"), original);
  assert.match(run(3, "rollback", outcome.id, "invalid").error, /receipt/);
  writeFileSync(path, "export const localEdit = true;");
  const rollback = (status: number) => run(status, "rollback", outcome.id, outcome.receipt);
  assert.match(rollback(3).error, /conflict/);
  assert.equal(readFileSync(path, "utf8"), "export const localEdit = true;");
  writeFileSync(path, changed);
  assert.equal(rollback(0).revision, outcome.authorization.revision);
  assert.equal(readFileSync(path, "utf8"), original);
  assert.equal(rollback(0).status, "rolled-back");
});

test("structural success with behavioral regression rolls back to the independently indexed base", (t) => {
  const { apply } = fixture(t, "export function fee(n:number){return 3*n}");
  const result = apply(2);
  assert.equal(result.status, "rolled-back");
  assert.equal(result.structural.passed, true);
  assert.equal(result.candidate.tests.failed, 1);
  assert.equal(result.recovery.revision, result.authorization.revision);
  assert.equal(readFileSync(join(result.source, "start.ts"), "utf8"), original);
});

test("a passing candidate with different test identities cannot claim preservation", (t) => {
  const suite = tests
    .replace('test("standard rate",', 'test("rate " + total(50),')
    .replace("assert.equal(total(50),100)", "assert.ok(total(50)>0)");
  const { apply } = fixture(t, "export function fee(n:number){return 3*n}", suite);
  const result = apply(2);
  assert.equal(result.status, "rolled-back");
  assert.equal(result.baseline.passed, true);
  assert.equal(result.candidate.passed, true);
  assert.notEqual(result.baseline.tests.identity, result.candidate.tests.identity);
  assert.equal(result.recovery.revision, result.authorization.revision);
});

test("a missing export fails structural checks before running candidate tests", (t) => {
  const { apply } = fixture(t, "export const other = 2;");
  const result = apply(2);
  assert.equal(result.status, "rolled-back");
  assert.equal(result.structural.passed, false);
  assert.equal(result.candidate, undefined);
  assert.equal(readFileSync(join(result.source, "start.ts"), "utf8"), original);
});

test("empty, failing and skipped baselines never produce a candidate", (t) => {
  for (const suite of [
    "import './start.js';",
    "import {test} from 'node:test';test('unrelated',()=>{});",
    "import {total} from './start.js';import {test} from 'node:test';test('erased import',()=>{});",
    "import './start.js';import {writeFileSync} from 'node:fs';import {test} from 'node:test';test('write',()=>writeFileSync('probe','x'));",
    tests.replace("100", "101"),
    tests.replace('test("zero"', 'test.skip("zero"'),
  ]) {
    const { apply } = fixture(t, undefined, suite);
    const result = apply(2);
    assert.equal(result.status, "baseline-failed");
    assert.equal(result.source, undefined);
  }
});
