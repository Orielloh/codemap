import { strict as assert } from "node:assert";
import { test } from "node:test";
import { moduleId, symbolId } from "@codemap/air";
import { AnalysisInputError, TypeScriptProject } from "@codemap/typescript-analysis";

const id = (path: string) => moduleId("fixture", path);
const policy = {
  version: 1,
  boundaries: [
    { from: "core", to: "ui", level: "required", reason: "Keep core independent." },
    { from: "ui", to: "core", level: "advisory", reason: "Prefer the gateway." },
    { from: "core", to: "u", level: "required", reason: "A prefix is not a directory." },
  ],
  workflows: [{ name: "Submit", file: "core/start.ts", symbol: "submit" }],
  roles: [{ file: "core/standby.ts", kind: "isolated", reason: "Emergency recovery." }],
};
const files = new Map([
  ["tsconfig.json", "{}"],
  ["codemap.json", JSON.stringify(policy)],
  [
    "core/start.ts",
    `import {store} from './store.js'; import './store.js'; import type {Shape} from '../ui/api.js';
  import 'external'; export function submit(input:number){return store(input)}`,
  ],
  ["core/store.ts", "export function store(amount:number){return amount+1}"],
  ["core/standby.ts", "export const offline=true;"],
  ["ui/api.ts", "export {submit} from '../core/start.js'; export type Shape = number;"],
  ["ui2/extra.ts", "export const extra = 42;"],
]);

test("diagnostics retain parallel evidence, distinct peer counts, weak regions and directed cycles", () => {
  const analysis = new TypeScriptProject("fixture").analyze(files);
  const report = analysis.diagnostics();
  assert.equal(report.revision, analysis.index.revision);
  assert.deepEqual(
    report.profiles.find((p) => p.module === id("core/start.ts")),
    {
      module: id("core/start.ts"),
      fanIn: 1,
      fanOut: 2,
      crossDirectory: 1,
      unresolved: 1,
      workflows: ["Submit"],
      role: null,
    },
  );
  assert.deepEqual(report.regions.find((r) => r.directory === "core")?.components, [
    [id("core/standby.ts")],
    [id("core/start.ts"), id("core/store.ts")],
  ]);
  const cycle = report.findings.find((f) => f.rule === "cycle");
  assert.deepEqual(new Set(cycle?.modules), new Set([id("core/start.ts"), id("ui/api.ts")]));
  assert.equal(cycle?.links.length, 2);
  assert.equal(report.findings.find((f) => f.rule === "disconnected")?.links.length, 2);
  assert.deepEqual(
    report.boundaries.map((b) => [b.matches, b.inScope]),
    [
      [1, true],
      [1, true],
      [0, false],
    ],
  );
  const denied = report.findings.find((f) => f.rule === "denied");
  const start = analysis.index.modules.find((m) => m.path === "core/start.ts");
  const link = start?.dependencies.find((d) => d.id === denied?.links[0]);
  assert.ok(link?.typeOnly);
  assert.equal(
    files.get("core/start.ts")?.slice(link.range.start, link.range.end),
    "import type {Shape} from '../ui/api.js';",
  );
  assert.ok(report.findings.some((f) => f.rule === "advisory"));
  const unchecked = report.findings.find((f) => f.rule === "unchecked");
  assert.deepEqual(
    unchecked?.modules,
    analysis.index.modules.filter((m) => m.path.startsWith("core/")).map((m) => m.id),
  );
  assert.deepEqual(unchecked?.links, []);
  assert.deepEqual(analysis.diagnostics(), report);
  assert.throws(() => analysis.diagnostics(AbortSignal.abort()), /abort/i);
});

test("declared contribution traverses calls, excludes import-only files and keeps isolation distinct from missing consumers", () => {
  const report = new TypeScriptProject("fixture").analyze(files).diagnostics();
  assert.deepEqual(report.workflows[0]?.symbols, [
    symbolId(id("core/start.ts"), "submit"),
    symbolId(id("core/store.ts"), "store"),
  ]);
  assert.deepEqual(report.profiles.find((p) => p.module === id("ui/api.ts"))?.workflows, []);
  assert.equal(report.profiles.find((p) => p.module === id("core/standby.ts"))?.role, "isolated");
  assert.deepEqual(
    report.findings.filter((f) => f.rule === "noConsumer").map((f) => f.title),
    ["ui2/extra.ts"],
  );
  assert.ok(report.findings.some((f) => f.rule === "unmapped" && f.title === "ui/api.ts"));
  assert.ok(report.findings.every((f) => report.rules[f.rule].verify.length > 0));
});

test("structural candidates tolerate renamed bindings, retain changed operators, literals and keys, and exclude tiny getters", () => {
  const code = `
  function discount(price:number){const fee=price*2;return fee+3;}
  function similar(cost:number){ const tax = cost * 2; /* note */ return tax + 3; }
  function changed(price:number){const fee=price/2;return fee+3;}
  function literal(price:number){const fee=price*2;return fee+4;}
  function key(price:number){const fee=price*2;return {fee};}
  function other(price:number){const tax=price*2;return {tax};}
  function calculate(a:number){const sum=a*4;return sum+9;}
  function bareReturn(a:number){const sum=a*4;return
    sum+9;}
  const one=()=>1, two=()=>1;`;
  const analysis = new TypeScriptProject("fixture").analyze(
    new Map([
      ["tsconfig.json", "{}"],
      ["math.ts", code],
    ]),
  );
  const report = analysis.diagnostics();
  const matches = report.findings.filter((f) => f.rule === "similar");
  assert.deepEqual(
    matches.map((f) => f.symbols),
    [[symbolId(id("math.ts"), "discount"), symbolId(id("math.ts"), "similar")]],
  );
  assert.equal(report.rules.similar.confidence, "Candidate");
  assert.equal(report.workflows.length, 0);
});

test("policy edits invalidate the revision, unresolved entries remain explicit and malformed rules fail closed", () => {
  const project = new TypeScriptProject("fixture");
  const original = project.index(files);
  const input = new Map(files);
  input.set(
    "codemap.json",
    JSON.stringify({
      ...policy,
      workflows: [{ name: "Missing", file: "core/start.ts", symbol: "gone" }],
    }),
  );
  const next = project.analyze(input);
  assert.notEqual(original.revision, next.index.revision);
  assert.equal(next.diagnostics().workflows[0]?.entry, null);
  for (const text of [
    "{",
    '{"version":2}',
    '{"version":1,"typo":[]}',
    JSON.stringify({ ...policy, workflows: [...policy.workflows, ...policy.workflows] }),
    JSON.stringify({ ...policy, boundaries: [{ ...policy.boundaries[0], from: "../private" }] }),
  ]) {
    input.set("codemap.json", text);
    assert.throws(() => project.analyze(input).diagnostics(), AnalysisInputError);
  }
});

test("a self-import is a cycle but adds no peer, and a diamond remains acyclic", () => {
  const project = new TypeScriptProject("fixture");
  const entries = new Map([
    ["tsconfig.json", "{}"],
    ["self.ts", "import './self.js';"],
    ["a.ts", "import './b.js'; import './c.js';"],
    ["b.ts", "import './d.js';"],
    ["c.ts", "import './d.js';"],
    ["d.ts", "export const value=1;"],
  ]);
  const report = project.analyze(entries).diagnostics();
  assert.deepEqual(
    report.findings.filter((f) => f.rule === "cycle").map((f) => f.modules),
    [[id("self.ts")]],
  );
  assert.equal(report.profiles.find((p) => p.module === id("self.ts"))?.fanIn, 0);
  assert.equal(report.profiles.find((p) => p.module === id("d.ts"))?.fanIn, 2);
  assert.deepEqual(project.analyze(new Map([...entries].reverse())).diagnostics(), report);
});

test("a module can participate in a workflow without its other implementations contributing", () => {
  const analysis = new TypeScriptProject("fixture").analyze(
    new Map([
      ["tsconfig.json", "{}"],
      [
        "codemap.json",
        JSON.stringify({ version: 1, roles: policy.roles, workflows: policy.workflows }),
      ],
      [
        "core/start.ts",
        `function submit(){remote();${"inner();".repeat(340)}}
 function inner(){return 1;}
 function discount(x:number){const value=x+1;return value*3;}
 function other(y:number){const fee=y+1;return fee*3;}`,
      ],
    ]),
  );
  const report = analysis.diagnostics();
  assert.ok(report.workflows[0]?.truncated);
  assert.ok(report.workflows[0]?.gaps);
  assert.ok(report.findings.some((f) => f.rule === "missingRole"));
  assert.deepEqual(report.profiles[0]?.workflows, ["Submit"]);
  const matches = report.findings.find((f) => f.rule === "similar");
  assert.equal(matches?.symbols.length, 2);
  assert.ok(matches?.symbols.every((s) => !report.workflows[0]?.symbols.includes(s)));
});

test("pass-through wrappers are flagged as candidates while transforms, guards, async and defaults are excluded", () => {
  const code = `
  export function target(a: number, b: number) { return a + b; }
  export function pureWrapper(a: number, b: number) { return target(a, b); }
  export const arrowWrapper = (a: number, b: number) => target(a, b);
  export function transformed(a: number, b: number) { return target(a + 1, b); }
  export function reordered(a: number, b: number) { return target(b, a); }
  export function guarded(a: number, b: number) { if (a < 0) return 0; return target(a, b); }
  export async function asyncWrapper(a: number, b: number) { return target(a, b); }
  export function defaulted(a: number, b = 1) { return target(a, b); }`;
  const analysis = new TypeScriptProject("fixture").analyze(
    new Map([
      ["tsconfig.json", "{}"],
      ["wrap.ts", code],
    ]),
  );
  const report = analysis.diagnostics();
  const wrappers = report.findings.filter((f) => f.rule === "wrapper");
  assert.deepEqual(
    wrappers.map((f) => f.symbols),
    [
      [symbolId(id("wrap.ts"), "pureWrapper"), symbolId(id("wrap.ts"), "target")],
      [symbolId(id("wrap.ts"), "arrowWrapper"), symbolId(id("wrap.ts"), "target")],
    ],
  );
  assert.equal(report.rules.wrapper.confidence, "Candidate");
  assert.equal(report.rules.wrapper.severity, "Review");
});
