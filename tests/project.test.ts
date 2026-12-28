import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  AnalysisInputError,
  PolyglotProject,
  TypeScriptProject,
} from "@codemap/typescript-analysis";

const entry =
  "import { publicRun as execute, missing } from '@sample/lib';\nexport const result = execute();";
function fixture() {
  return new Map([
    [
      "tsconfig.json",
      JSON.stringify({ files: [], references: [{ path: "app" }, { path: "lib" }] }),
    ],
    ["tsconfig.base.json", '{ "compilerOptions": { "module": "NodeNext", "strict": true } }'],
    [
      "lib/tsconfig.json",
      JSON.stringify({
        extends: "../tsconfig.base.json",
        compilerOptions: {
          rootDir: "src",
          outDir: "dist",
          composite: true,
          paths: { "@impl/*": ["./src/*.ts"] },
        },
        include: ["src/**/*.ts"],
        exclude: ["src/generated"],
      }),
    ],
    [
      "lib/package.json",
      JSON.stringify({
        name: "@sample/lib",
        exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
      }),
    ],
    ["lib/src/index.ts", "export { run as publicRun } from '@impl/run';"],
    ["lib/src/run.ts", "export function run() { return 1 }"],
    ["lib/src/generated/stale.ts", "const ignored = ;"],
    ["app/tsconfig.json", '{"extends":"../tsconfig.base.json","include":["src"]}'],
    ["app/src/main.ts", entry],
  ]);
}

test("a referenced workspace resolves through public exports and aliases to one declaration", () => {
  const files = fixture();
  const snapshot = new TypeScriptProject("sample").index(files);
  assert.deepEqual(
    snapshot.modules.map((m) => m.path),
    ["app/src/main.ts", "lib/src/index.ts", "lib/src/run.ts"],
  );
  const [app, barrel, implementation] = snapshot.modules;
  const fn = implementation?.symbols[0];
  assert.ok(app && barrel && fn);
  assert.equal(fn.name, "run");
  assert.equal(barrel.exports.find((e) => e.name === "publicRun")?.target, fn.id);
  const dependency = app.dependencies[0];
  assert.equal(dependency?.target, barrel.id);
  assert.deepEqual(
    dependency?.bindings.map((b) => [b.name, b.target]),
    [
      ["execute", fn.id],
      ["missing", null],
    ],
  );
  const call = app.references.find((r) => r.target === fn.id);
  assert.ok(call);
  assert.equal(entry.slice(call.range.start, call.range.end), "execute");
  assert.deepEqual(new TypeScriptProject("sample").index(new Map([...files].reverse())), snapshot);
  assert.notEqual(new TypeScriptProject("other").index(files).modules[0]?.id, app.id);
});

test("refresh matches a clean index across edits, deletion, rename and changed configuration", () => {
  const files = fixture();
  const project = new TypeScriptProject("sample");
  function refresh() {
    const next = project.index(files);
    assert.deepEqual(next, new TypeScriptProject("sample").index(files));
    return next;
  }
  const baseline = refresh();
  const original = baseline.modules[2]?.symbols[0];
  assert.ok(original);
  const edited = "// shifted\nexport function run() { return 2 }";
  files.set("lib/src/run.ts", edited);
  const changed = refresh();
  assert.notEqual(changed.revision, baseline.revision);
  assert.equal(changed.modules[2]?.symbols[0]?.id, original.id);
  assert.notDeepEqual(changed.modules[2]?.symbols[0]?.declarations, original.declarations);
  files.delete("lib/src/run.ts");
  assert.equal(refresh().modules[0]?.dependencies[0]?.bindings[0]?.target, null);
  files.set("lib/src/moved.ts", edited);
  files.set("lib/src/index.ts", "export { run as publicRun } from '@impl/moved';");
  const renamed = refresh().modules[0]?.dependencies[0]?.bindings[0]?.target;
  assert.ok(renamed && renamed !== original.id);
  files.set("lib/package.json", '{"name":"@sample/lib","exports":{"./private":"./src/run.ts"}}');
  assert.equal(refresh().modules[0]?.dependencies[0]?.target, null);
});

test("a nested project owns its sources while conflicting sibling ownership fails", () => {
  const files = fixture();
  files.set(
    "tsconfig.json",
    '{"include":["app/src"],"references":[{"path":"app"},{"path":"lib"}]}',
  );
  const project = new TypeScriptProject("sample");
  assert.equal(project.index(files).modules[0]?.config, "app/tsconfig.json");
  files.set("app/tsconfig.json", '{"files":["../lib/src/run.ts"]}');
  assert.throws(() => project.index(files), /Ambiguous project owner/);
});

test("missing or invalid configuration and broken syntax cannot publish partial facts", () => {
  const project = new TypeScriptProject("sample");
  for (const path of ["tsconfig.json", "lib/tsconfig.json", "tsconfig.base.json"]) {
    const files = fixture();
    files.delete(path);
    assert.throws(() => project.index(files), AnalysisInputError);
  }
  const files = fixture();
  files.set("app/src/main.ts", "const x = ;");
  assert.throws(() => project.index(files), AnalysisInputError);
  assert.equal(project.index(fixture()).modules.length, 3);
});

test("a static import can extend the configured roots, including scripts and anonymous defaults", () => {
  const files = new Map([
    ["tsconfig.json", '{"files":["main.ts"]}'],
    ["main.ts", "import run, * as lib from './lib'; import './init'; run(); lib.check(0);"],
    [
      "lib.ts",
      "export default function () {} export function check(n:number):void; export function check(n:number){}",
    ],
    ["init.ts", "throw new Error('never executed');"],
    ["outside.ts", "invalid {"],
  ]);
  const { modules } = new TypeScriptProject("example").index(files);
  const [init, lib, main] = modules;
  assert.ok(init && lib && main);
  assert.equal(modules.length, 3);
  assert.equal(main.dependencies[1]?.target, init.id);
  assert.deepEqual(
    main.dependencies[0]?.bindings.map((binding) => binding.target),
    [lib.symbols[0]?.id, lib.id],
  );
  assert.equal(lib.symbols[0]?.name, "default");
  assert.equal(lib.symbols[1]?.declarations.length, 2);
  assert.ok(main.references.some((reference) => reference.target === lib.symbols[1]?.id));
});

test("identical names, shadowed locals, type bindings and static members remain distinct", () => {
  const source = "import { type T, run } from './a'; function f(run:T) {return run} run();";
  const { modules } = new TypeScriptProject("example").index(
    new Map([
      ["tsconfig.json", "{}"],
      ["a.ts", "export type T = number; export function run() {}"],
      ["b.ts", "export function run() {} export class A { static go(){} go(){} }"],
      ["main.ts", source],
    ]),
  );
  const [a, b, main] = modules;
  assert.ok(a && b && main);
  const ids = modules.flatMap((m) => [
    m.id,
    ...m.symbols.map((s) => s.id),
    ...m.dependencies.map((d) => d.id),
  ]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(main.dependencies[0]?.bindings[0]?.typeOnly, true);
  assert.equal(main.dependencies[0]?.bindings[0]?.target, a.symbols[0]?.id);
  assert.deepEqual(
    main.references.filter((r) => r.target === a.symbols[1]?.id).map((r) => r.range.start),
    [source.lastIndexOf("run")],
  );
  assert.deepEqual(
    b.symbols.map((s) => s.name),
    ["run", "A", "A.go", "A#go"],
  );
});

test("a missing module appearing on refresh invalidates prior unresolved links", () => {
  const project = new TypeScriptProject("sample");
  const files = new Map([
    ["tsconfig.json", "{}"],
    ["app.ts", "import { item } from './late'; item();"],
  ]);
  assert.equal(project.index(files).modules[0]?.dependencies[0]?.target, null);
  files.set("late.ts", "export function item() {}");
  const result = project.index(files);
  assert.deepEqual(result, new TypeScriptProject("sample").index(files));
  assert.equal(result.modules[0]?.references[0]?.target, result.modules[1]?.symbols[0]?.id);
  assert.throws(() => project.index(files, AbortSignal.abort()), { name: "AbortError" });
  assert.deepEqual(project.index(files), result);
});

test("conflicting package names, config cycles and ambiguous paths fail explicitly", () => {
  const project = new TypeScriptProject("sample");
  const files = fixture();
  files.set("app/package.json", '{"name":"@sample/lib"}');
  assert.throws(() => project.index(files), /Ambiguous workspace package/);
  files.delete("app/package.json");
  files.set("app/tsconfig.json", '{"references":[{"path":".."}]}');
  assert.throws(() => project.index(files), /Circular project reference/);
  for (const path of ["../secret.ts", "/absolute.ts", "APP/src/main.ts", "node_modules/fake.ts"]) {
    assert.throws(() => project.index(new Map(fixture()).set(path, "")), /project path/);
  }
});

test("allowJs indexes plain JavaScript and JSX modules and detects package.json frameworks", () => {
  const project = new TypeScriptProject("jsapp");
  const files = new Map([
    [
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { allowJs: true, jsx: "preserve", moduleResolution: "bundler" },
        include: ["src/**/*"],
      }),
    ],
    [
      "package.json",
      JSON.stringify({ name: "jsapp", dependencies: { react: "^19.0.0", express: "^5.0.0" } }),
    ],
    ["src/hooks/usePrice.js", "export function usePrice(n) { return n * 2; }"],
    [
      "src/pages/Shop.jsx",
      "import { usePrice } from '../hooks/usePrice.js'; export function Shop() { return usePrice(5); }",
    ],
  ]);
  const analysis = project.analyze(files);
  assert.equal(analysis.index.modules.length, 2);
  const shop = analysis.index.modules.find((m) => m.path === "src/pages/Shop.jsx");
  assert.equal(shop?.dependencies[0]?.target, "module:jsapp/src/hooks/usePrice.js");
  assert.ok(analysis.frameworks.some((f) => f.id === "react"));
  assert.ok(analysis.frameworks.some((f) => f.id === "express"));
  assert.ok(analysis.featureCatalog().features.some((f) => f.title === "Shop View"));
});

test("PolyglotProject merges TypeScript and Python workspaces into one unified index and logic API", () => {
  const poly = new PolyglotProject("fullstack");
  const files = new Map([
    [
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { jsx: "preserve" }, include: ["frontend/**/*"] }),
    ],
    ["package.json", JSON.stringify({ name: "fullstack", dependencies: { react: "^19.0.0" } })],
    ["frontend/pages/Home.tsx", "export function Home() { return 1; }"],
    ["requirements.txt", "fastapi==0.115.0\n"],
    [
      "backend/services/auth_service.py",
      "def verify(token):\n    if not token:\n        raise ValueError('no')\n    return True\n",
    ],
    [
      "backend/routers/auth.py",
      "from ..services.auth_service import verify\ndef login(t):\n    return verify(t)\n",
    ],
  ]);

  const analysis = poly.analyze(files);
  assert.equal(analysis.index.scope, "polyglot-project");
  assert.equal(analysis.index.modules.length, 3);
  assert.ok(analysis.frameworks.some((f) => f.id === "react"));
  assert.ok(analysis.frameworks.some((f) => f.id === "fastapi"));
  assert.ok(analysis.frameworks.some((f) => f.id === "python"));

  const pyMod = analysis.index.modules.find((m) => m.path === "backend/services/auth_service.py");
  const tsMod = analysis.index.modules.find((m) => m.path === "frontend/pages/Home.tsx");
  assert.ok(pyMod && tsMod);
  assert.equal(analysis.fileLogic(pyMod.id).functions[0]?.name, "verify");
  assert.equal(analysis.fileLogic(tsMod.id).functions[0]?.name, "Home");
  const titles = analysis.featureCatalog().features.map((f) => f.title);
  assert.ok(titles.includes("Auth API"));
  assert.ok(titles.includes("Home View"));
});

test("PolyglotProject unifies TypeScript, Python, Go, and Rust services in one monorepo", () => {
  const poly = new PolyglotProject("polyshop");
  const files = new Map([
    [
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { jsx: "preserve" }, include: ["web/**/*"] }),
    ],
    ["package.json", JSON.stringify({ name: "polyshop", dependencies: { react: "^19.0.0" } })],
    ["web/pages/Dashboard.tsx", "export function Dashboard() { return 1; }"],
    ["requirements.txt", "fastapi==0.115.0\n"],
    ["ml/routers/recommend.py", "def get_recs():\n    return []\n"],
    ["go-api/go.mod", "module github.com/acme/goapi\nrequire github.com/gin-gonic/gin v1.10.0\n"],
    [
      "go-api/handlers/orders_handler.go",
      'package handlers\nimport "github.com/gin-gonic/gin"\nfunc ListOrders() { return }\n',
    ],
    ["rust-engine/Cargo.toml", '[package]\nname = "engine"\n[dependencies]\naxum = "0.7"\n'],
    [
      "rust-engine/src/handlers/search_handler.rs",
      "use axum::Router;\npub fn run_search() -> i32 { return 1; }\n",
    ],
  ]);

  const analysis = poly.analyze(files);
  assert.equal(analysis.index.scope, "polyglot-project");
  assert.equal(analysis.index.modules.length, 4);
  const fwIds = analysis.frameworks.map((f) => f.id);
  for (const expected of ["react", "python", "fastapi", "go", "gin", "rust", "axum"] as const) {
    assert.ok(fwIds.includes(expected), `Expected framework ${expected}`);
  }
  const goMod = analysis.index.modules.find((m) => m.path.endsWith(".go"));
  const rsMod = analysis.index.modules.find((m) => m.path.endsWith(".rs"));
  assert.ok(goMod && rsMod);
  assert.equal(analysis.fileLogic(goMod.id).functions[0]?.name, "ListOrders");
  assert.equal(analysis.fileLogic(rsMod.id).functions[0]?.name, "run_search");
});
