import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  analyzeArchitectureIntent,
  buildFeatureMap,
  buildLogicDiagram,
  createSnapshot,
  type DependencyDeclaration,
  type ProjectIndex,
  type Step,
} from "@codemap/air";

const context = { repository: "test", revision: "fixture-1", analyzer: "fixture" };
const selfImport: DependencyDeclaration = {
  kind: "import",
  typeOnly: false,
  specifier: "./a.js",
  range: { start: 0, end: 16 },
  resolution: { status: "resolved", target: "a.ts" },
};

test("a resolved relationship requires a target module in the same snapshot", () => {
  const module = { path: "b.ts", length: 20, declarations: [selfImport] };
  assert.throws(() => createSnapshot(context, [module]), /target/);
});

test("module and declaration identities must be unique within the revision", () => {
  const module = { path: "a.ts", length: 20, declarations: [selfImport] };
  assert.throws(() => createSnapshot(context, [module, module]), /Duplicate module/);
  assert.throws(
    () => createSnapshot(context, [{ ...module, declarations: [selfImport, selfImport] }]),
    /Duplicate relationship/,
  );
});

test("evidence cannot point beyond a source or use an empty or fractional range", () => {
  for (const [start, end] of [
    [-1, 1],
    [0, 21],
    [1, 1],
    [1.5, 10],
  ] as const) {
    const declaration = { ...selfImport, range: { start, end } };
    assert.throws(
      () => createSnapshot(context, [{ path: "a.ts", length: 20, declarations: [declaration] }]),
      /range/,
    );
  }
});

test("buildLogicDiagram builds a clean control-flow graph with branches, calls, loops and exits", () => {
  const symbol = "module:test/flow.ts#run";
  const steps: Step[] = [
    {
      id: "e",
      kind: "entry",
      symbol,
      range: { start: 0, end: 3 },
      label: "run",
      guards: [],
      inputs: [],
    },
    {
      id: "p",
      kind: "parameter",
      symbol,
      range: { start: 4, end: 13 },
      label: "items: any",
      guards: [],
      inputs: [],
    },
    {
      id: "d1",
      kind: "decision",
      predicate: "truthy",
      symbol,
      range: { start: 20, end: 33 },
      label: "!items.length",
      guards: [],
      inputs: ["p"],
    },
    {
      id: "t1",
      kind: "throw",
      symbol,
      range: { start: 35, end: 52 },
      label: "throw new Error()",
      guards: [{ decision: "d1", branch: "true" }],
      inputs: [],
    },
    {
      id: "loop",
      kind: "decision",
      symbol,
      range: { start: 60, end: 65 },
      label: "items",
      guards: [{ decision: "d1", branch: "false" }],
      inputs: ["p"],
    },
    {
      id: "c1",
      kind: "call",
      target: "module:test/work.ts#work",
      symbol,
      range: { start: 75, end: 85 },
      label: "work(item)",
      guards: [
        { decision: "d1", branch: "false" },
        { decision: "loop", branch: "iteration" },
      ],
      inputs: [],
    },
    {
      id: "b1",
      kind: "bind",
      symbol,
      range: { start: 70, end: 85 },
      label: "res = work(item)",
      guards: [
        { decision: "d1", branch: "false" },
        { decision: "loop", branch: "iteration" },
      ],
      inputs: ["c1"],
    },
    {
      id: "r1",
      kind: "return",
      symbol,
      range: { start: 90, end: 102 },
      label: "return true;",
      guards: [{ decision: "d1", branch: "false" }],
      inputs: [],
    },
  ];
  const diagram = buildLogicDiagram(steps, "run");
  assert.deepEqual(diagram.params, ["items: any"]);
  // Bind enclosing call is merged into one call node instead of duplicating.
  assert.deepEqual(
    diagram.nodes.map((n) => [n.kind, n.label]),
    [
      ["start", "run"],
      ["decision", "!items.length"],
      ["throw", "throw new Error()"],
      ["decision", "items"],
      ["call", "res = work(item)"],
      ["return", "return true;"],
    ],
  );
  assert.ok(diagram.edges.some((e) => e.kind === "branch" && e.label === "Yes"));
  assert.ok(diagram.edges.some((e) => e.kind === "branch" && e.label === "No"));
  assert.ok(diagram.edges.some((e) => e.kind === "branch" && e.label === "Each"));
  assert.ok(diagram.edges.some((e) => e.kind === "loop" && e.label === "Repeat"));
  assert.ok(diagram.edges.some((e) => e.kind === "branch" && e.label === "Done"));
});

test("analyzeArchitectureIntent identifies main export, core hub, entry points and builds feature maps", () => {
  const index: ProjectIndex = {
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    repository: "demo",
    revision: "sha256:abc",
    analyzer: "test",
    config: "tsconfig.json",
    modules: [
      {
        id: "module:demo/core/util.ts",
        path: "core/util.ts",
        config: "core/tsconfig.json",
        length: 50,
        symbols: [{ id: "module:demo/core/util.ts#fmt", name: "fmt", declarations: [] }],
        exports: [{ name: "fmt", target: "module:demo/core/util.ts#fmt" }],
        dependencies: [],
        references: [],
      },
      {
        id: "module:demo/core/index.ts",
        path: "core/index.ts",
        config: "core/tsconfig.json",
        length: 50,
        symbols: [],
        exports: [{ name: "fmt", target: "module:demo/core/util.ts#fmt" }],
        dependencies: [
          {
            id: "d1",
            kind: "re-export",
            typeOnly: false,
            specifier: "./util.js",
            range: { start: 0, end: 20 },
            target: "module:demo/core/util.ts",
            bindings: [],
          },
        ],
        references: [],
      },
      {
        id: "module:demo/apps/web/index.ts",
        path: "apps/web/index.ts",
        config: "apps/web/tsconfig.json",
        length: 50,
        symbols: [{ id: "module:demo/apps/web/index.ts#start", name: "start", declarations: [] }],
        exports: [{ name: "start", target: "module:demo/apps/web/index.ts#start" }],
        dependencies: [
          {
            id: "d2",
            kind: "import",
            typeOnly: false,
            specifier: "../../core/index.js",
            range: { start: 0, end: 20 },
            target: "module:demo/core/index.ts",
            bindings: [],
          },
        ],
        references: [],
      },
    ],
  };
  const intent = analyzeArchitectureIntent(index);
  assert.equal(intent.modules["module:demo/core/index.ts"]?.role, "main-export");
  assert.equal(intent.modules["module:demo/apps/web/index.ts"]?.role, "entry-point");
  assert.equal(intent.groups["core"]?.kind, "foundation");
  assert.equal(intent.groups["core"]?.mainModulePath, "core/index.ts");
  assert.match(intent.groups["core"]?.summary ?? "", /feeds web/i);

  const fmap = buildFeatureMap(
    index,
    {
      repository: "demo",
      revision: "sha256:abc",
      analyzer: "test",
      schemaVersion: 1,
      evidence: "static",
      entry: "module:demo/apps/web/index.ts#start",
      direction: "forward",
      truncated: false,
      slice: null,
      steps: [
        {
          id: "s1",
          kind: "entry",
          symbol: "module:demo/apps/web/index.ts#start",
          range: { start: 0, end: 5 },
          label: "start",
          guards: [],
          inputs: [],
        },
        {
          id: "s2",
          kind: "call",
          target: "module:demo/core/util.ts#fmt",
          symbol: "module:demo/apps/web/index.ts#start",
          range: { start: 6, end: 12 },
          label: "fmt()",
          guards: [],
          inputs: [],
        },
        {
          id: "s3",
          kind: "entry",
          symbol: "module:demo/core/util.ts#fmt",
          range: { start: 0, end: 3 },
          label: "fmt",
          guards: [],
          inputs: [],
        },
      ],
    },
    intent,
    "Startup",
  );
  assert.equal(fmap.title, "Startup");
  assert.equal(fmap.stages.length, 2);
  assert.equal(fmap.edges[0]?.crossGroup, true);
  assert.match(fmap.stages[0]?.narrative ?? "", /Starts at start\(\)/);
});
