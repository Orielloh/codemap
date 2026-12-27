import { strict as assert } from "node:assert";
import { test } from "node:test";
import { moduleId, type Step, symbolId, traceLimit } from "@codemap/air";
import { TypeScriptProject } from "@codemap/typescript-analysis";

const entry = `import { store as save } from './api.js';
export function submit(user: string, ok: boolean, hook: () => void) {
  if (!ok) throw new Error('denied');
  const ignored = 123;
  hook();
  const clean = user.trim();
  return save(clean);
}
export const run = () => submit("A",true,()=>other());
function other() { return 42; }`;
const files = new Map([
  ["tsconfig.json", "{}"],
  ["entry.ts", entry],
  ["api.ts", "export { store } from './store.js'"],
  ["store.ts", "export function store(name:string) { const row = {name}; return row; }"],
]);
const id = (name: string, path = "entry.ts") => symbolId(moduleId("review", path), name);
const submit = id("submit"),
  store = id("store", "store.ts");
const analysis = new TypeScriptProject("review").analyze(files);

test("trace follows aliases through a barrel, distinguishes guard exits and preserves exact evidence", () => {
  const trace = analysis.trace({ entry: submit, direction: "forward" });
  assert.equal(trace.revision, analysis.index.revision);
  assert.equal(trace.truncated, false);
  assert.deepEqual(
    trace.steps.filter((s) => s.kind === "entry").map((s) => s.symbol),
    [submit, store],
  );
  const guard = trace.steps.find((s) => s.kind === "decision");
  assert.equal(guard?.label, "!ok");
  const call = trace.steps.find((s) => s.kind === "call");
  assert.ok(call);
  assert.equal(call.target, store);
  assert.deepEqual(call.guards, [{ decision: guard?.id, branch: "false" }]);
  assert.deepEqual(trace.steps.find((s) => s.kind === "throw")?.guards, [
    { decision: guard?.id, branch: "true" },
  ]);
  assert.deepEqual(
    trace.steps.filter((s) => s.kind === "unresolved").map((s) => s.label),
    ["new Error('denied')", "hook()", "user.trim()"],
  );
  for (const s of trace.steps) {
    const text = s.symbol === submit ? entry : files.get("store.ts");
    assert.equal(text?.slice(s.range.start, s.range.end).split("\n")[0], s.label);
  }
});

test("slicing walks control, value and return dependencies without pulling in unrelated statements", () => {
  const query = { entry: submit, direction: "forward" } as const;
  const criterion = analysis.trace(query).steps.find((s) => s.kind === "return");
  assert.ok(criterion);
  const trace = analysis.trace({ ...query, criterion: criterion.id });
  const selected = trace.steps.filter((s) => trace.slice?.includes(s.id)).map((s) => s.label);
  assert.deepEqual(selected, [
    "user: string",
    "ok: boolean",
    "!ok",
    "user.trim()",
    "clean = user.trim()",
    "save(clean)",
    "return save(clean);",
    "name:string",
    "row = {name}",
    "return row;",
  ]);
  assert.throws(
    () => analysis.trace({ ...query, criterion: "unknown" }),
    /Unknown trace operation/,
  );
});

test("reverse and two-way neighborhoods stop at nested callbacks, preserve directions and support cancellation", () => {
  const owners = (steps: readonly Step[]) => [...new Set(steps.map((s) => s.symbol))];
  assert.deepEqual(owners(analysis.trace({ entry: submit, direction: "reverse" }).steps), [
    submit,
    id("run"),
  ]);
  const both = analysis.trace({ entry: submit, direction: "both" });
  assert.deepEqual(owners(both.steps), [submit, store, id("run")]);
  assert.ok(both.steps.some((s) => s.kind === "boundary"));
  assert.deepEqual(owners(analysis.trace({ entry: id("other"), direction: "reverse" }).steps), [
    id("other"),
  ]);
  assert.throws(
    () => analysis.trace({ entry: submit, direction: "forward" }, AbortSignal.abort()),
    /abort/i,
  );
  assert.throws(() => analysis.trace({ entry: "missing", direction: "forward" }), /unsupported/);
});

test("cycles terminate, updates replace old relationships, and oversized traces are explicitly partial", () => {
  const project = new TypeScriptProject("review");
  const build = (text: string) =>
    project.analyze(
      new Map([
        ["tsconfig.json", "{}"],
        ["entry.ts", text],
      ]),
    );
  const query = { entry: id("a"), direction: "both" } as const;
  const before = build("function a(){b()} function b(){a()}");
  assert.equal(before.trace(query).steps.length, 4);
  const after = build("function a(){} function b(){a()}");
  assert.equal(after.trace(query).steps.length, 3);
  assert.notEqual(before.index.revision, after.index.revision);
  const huge = build("function a(){" + "unknown();".repeat(500) + "}");
  assert.equal(huge.trace(query).steps.length, traceLimit);
  assert.equal(huge.trace(query).truncated, true);
});

test("reverse lookup excludes dead calls, mutable inputs keep guarded writes and slicing avoids sibling invocations", () => {
  const text = `function twice(x:number){return x*2;}
  function dead(){return 0; twice(123);}
  function update(ok:boolean){
    let total=0;
    if(ok)total=twice(4);
    twice(77);
    return total;
  }`;
  const project = new TypeScriptProject("review").analyze(
    new Map([
      ["tsconfig.json", "{}"],
      ["entry.ts", text],
    ]),
  );
  const reverse = project.trace({ entry: id("twice"), direction: "reverse" });
  assert.deepEqual([...new Set(reverse.steps.map((s) => s.symbol))], [id("twice"), id("update")]);
  const query = { entry: id("update"), direction: "forward" } as const;
  const exit = project.trace(query).steps.find((s) => s.label === "return total;");
  assert.ok(exit);
  const result = project.trace({ ...query, criterion: exit.id });
  const labels = result.steps.filter((s) => result.slice?.includes(s.id)).map((s) => s.label);
  assert.ok(labels.includes("total=twice(4)"));
  assert.ok(labels.includes("ok"));
  assert.ok(labels.includes("return x*2;"));
  assert.ok(!labels.includes("twice(77)"));
});

test("optional dispatch, overridden instance calls and nested callbacks stay unresolved", () => {
  const text = `class A { value(){return 1} static make(){return 2} }
    async function task(a:A, notify=()=>0){
      try { if (a && notify()) return await A.make(); return a.value(); }
      catch(error){ notify?.(); throw error; }
    }`;
  const project = new TypeScriptProject("review").analyze(
    new Map([
      ["tsconfig.json", "{}"],
      ["entry.ts", text],
    ]),
  );
  const { steps } = project.trace({ entry: id("task"), direction: "forward" });
  assert.deepEqual(
    steps.filter((s) => s.kind === "call").map((s) => s.target),
    [id("A.make")],
  );
  assert.deepEqual(
    steps.filter((s) => s.kind === "unresolved").map((s) => s.label),
    ["notify()", "a.value()", "notify?.()"],
  );
  assert.equal(steps.find((s) => s.kind === "throw")?.guards[0]?.branch, "catch");
  assert.equal(steps.find((s) => s.kind === "await")?.guards[0]?.branch, "true");
  assert.equal(steps.find((s) => s.kind === "boundary")?.guards[0]?.branch, "default");
});

test("reverse tracing selects the contributing invocation, control guard and arguments", () => {
  const code = `import type {external} from "./api.js";
 function submit(input:number){return external(input);}
 function log(){}
 function caller(ok:boolean,raw:number){
   log();
   const payload=raw+3;
   if(ok)submit(payload);
 }`;
  const project = new TypeScriptProject("review").analyze(
    new Map([
      ["tsconfig.json", "{}"],
      ["entry.ts", code],
      ["api.ts", "export function external(n:number){return n}"],
    ]),
  );
  const reverse = project.trace({ entry: submit, direction: "reverse" });
  assert.deepEqual(
    reverse.steps.map((s) => s.label),
    [
      "submit",
      "input:number",
      "caller",
      "ok:boolean",
      "raw:number",
      "payload=raw+3",
      "ok",
      "submit(payload)",
    ],
  );
  const both = project.trace({ entry: submit, direction: "both" });
  assert.ok(!both.steps.some((s) => s.label === "log()"));
  assert.ok(both.steps.some((s) => s.kind === "unresolved" && s.label === "external(input)"));
});
