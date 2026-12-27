import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { IndexedModule, ModuleDependency, ProjectIndex, Step } from "@codemap/air";
import {
  buildFeatureEvolution,
  buildLogicDiagram,
  diagnose,
  Proposal,
  proposalBase,
} from "@codemap/air";
import { validTrace } from "../dist/data.js";
import {
  classifySpecifier,
  graphOf,
  layout,
  layoutWithFolders,
  lineNumberAt,
  matches,
  pageSize,
  project,
} from "../dist/graph.js";
import { healthModel, validReport } from "../dist/health-model.js";
import {
  layoutFeatureEvolution,
  layoutLogicDiagram,
  layoutWorldRegions,
} from "../dist/logic-layout.js";
import { describe, visibleComponents, wires } from "../dist/proposal-view.js";
import { routes } from "../dist/routes.js";
import { traceMap } from "../dist/trace-map.js";
import { sourceSegments } from "../dist/trace-source.js";

function dependency(
  id: string,
  target: string | null,
  kind: ModuleDependency["kind"] = "import",
): ModuleDependency {
  return {
    id,
    target,
    specifier: target ?? "external",
    kind,
    typeOnly: false,
    range: { start: 0, end: 10 },
    bindings: [],
  };
}

function file(id: string, dependencies: ModuleDependency[] = []): IndexedModule {
  return {
    id,
    path: id,
    config: "tsconfig.json",
    length: 100,
    dependencies,
    symbols: [],
    exports: [],
    references: [],
  };
}

function index(modules: IndexedModule[]): ProjectIndex {
  return {
    repository: "example",
    revision: "fixture",
    analyzer: "test",
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    config: "tsconfig.json",
    modules,
  };
}

test("bundling preserves parallel evidence, direction and gaps across drill-down", () => {
  const graph = graphOf(
    index([
      file("a/entry.ts", [
        dependency("first", "b/api.ts"),
        dependency("second", "b/api.ts", "re-export"),
        dependency("internal", "a/util.ts"),
        dependency("external", null),
      ]),
      file("a/util.ts"),
      file("b/api.ts", [dependency("reverse", "a/entry.ts")]),
    ]),
  );
  const view = project(graph, undefined, 0);
  assert.deepEqual(
    view.bundles.map((b) => [b.from, b.to, b.links.map((l) => l.declaration.id)]),
    [
      ["a", "b", ["first", "second"]],
      ["b", "a", ["reverse"]],
    ],
  );
  assert.equal(graph.links.length, 5);
  assert.equal(graph.incoming.get("b/api.ts")?.length, 2);
  assert.equal(graph.links.filter((l) => matches(l, "exports"))[0]?.declaration.id, "second");
  const detail = project(graph, graph.groups.get("a"), 0);
  assert.deepEqual(
    detail.bundles.map((b) => b.links[0]?.declaration.id),
    ["internal"],
  );
  const providesView = project(graph, undefined, 0, "provides");
  assert.deepEqual(
    providesView.bundles.map((b) => [b.from, b.to, b.links.map((l) => l.declaration.id)]),
    [
      ["b", "a", ["first", "second"]],
      ["a", "b", ["reverse"]],
    ],
  );
  const providesDetail = project(graph, graph.groups.get("a"), 0, "provides");
  assert.deepEqual(
    providesDetail.bundles.map((b) => [b.from, b.to]),
    [["a/util.ts", "a/entry.ts"]],
  );
  for (const vertical of [false, true]) {
    const boxes = layout(view, vertical);
    const paths = routes(boxes, view.bundles, vertical ? 96 : 232);
    assert.equal(paths.length, 2);
    assert.notEqual(paths[0]?.d, paths[1]?.d);
    for (const path of paths) assert.doesNotMatch(path.d, /NaN|Infinity/);
  }
});

test("page bounds never manufacture an endpoint or drop an off-page declaration from the index", () => {
  const modules = Array.from({ length: pageSize + 1 }, (_, i) =>
    file(`src/${i}.ts`, [dependency(String(i), `src/${pageSize}.ts`)]),
  );
  const graph = graphOf(index(modules));
  const group = graph.groups.get("src");
  const first = project(graph, group, 0);
  assert.equal(layout(first).size, pageSize);
  assert.equal(first.bundles.length, 0);
  assert.equal(project(graph, group, 1).nodes.length, 1);
  assert.equal(graph.links.length, modules.length);
});

test("trace projection uses actual call sites and maps nested evidence to each operation", () => {
  const model = graphOf(
    index([
      file("a/start.ts", [dependency("import", "b/barrel.ts")]),
      file("b/barrel.ts"),
      file("c/end.ts"),
    ]),
  );
  const decision: Step = {
    id: "check",
    symbol: "a/start.ts#submit",
    label: "ok",
    kind: "decision",
    range: { start: 1, end: 3 },
    guards: [],
    inputs: [],
  };
  const call: Step = {
    ...decision,
    id: "send",
    label: "send()",
    kind: "call",
    range: { start: 12, end: 18 },
    guards: [{ decision: "check", branch: "true" }],
    target: "c/end.ts#send",
  };
  const exit: Step = {
    ...decision,
    id: "end",
    kind: "return",
    label: "return send()",
    range: { start: 5, end: 18 },
    inputs: ["send"],
  };
  const steps = [decision, call, exit];
  const view = project(model, undefined, 0);
  const selected = traceMap(view, { model, steps, active: decision, choose: () => assert.fail() });
  assert.deepEqual(selected.edges, [{ from: "a", to: "c", sites: [call], active: true }]);
  assert.equal(selected.participants.has("b"), false);
  assert.deepEqual(
    view.bundles.map((b) => b.to),
    ["b"],
  );
  assert.deepEqual(sourceSegments(steps, 5, 19), [
    { from: 5, to: 12, matches: [exit] },
    { from: 12, to: 18, matches: [call, exit] },
    { from: 18, to: 19, matches: [] },
  ]);
});

test("the browser rejects stale evidence, dangling links and malformed source ranges", () => {
  const entry = "a.ts#start";
  const model = graphOf(
    index([{ ...file("a.ts"), symbols: [{ id: entry, name: "start", declarations: [] }] }]),
  );
  const query = { entry, direction: "forward" } as const;
  const root: Step = {
    kind: "entry",
    symbol: entry,
    id: "root",
    label: "start",
    range: { start: 9, end: 14 },
    guards: [],
    inputs: [],
  };
  const trace = {
    ...query,
    repository: "example",
    analyzer: "test",
    revision: "fixture",
    schemaVersion: 1,
    evidence: "static",
    steps: [root],
    truncated: false,
    slice: null,
  };
  assert.ok(validTrace(trace, model, query));
  assert.ok(!validTrace({ ...trace, revision: "previous" }, model, query));
  for (const invalid of [
    { range: { start: 1, end: 101 } },
    { id: "root" },
    { inputs: ["missing"] },
    { kind: "call", target: "missing" },
    { guards: [{ decision: "root", branch: "true" }] },
  ]) {
    assert.ok(
      !validTrace(
        { ...trace, steps: [root, { ...root, id: "exit", kind: "return", ...invalid }] },
        model,
        query,
      ),
    );
  }
});

test("health binds findings to the captured graph, rejects stale evidence and prioritizes violations", () => {
  const graph = graphOf(
    index([file("a/entry.ts", [dependency("uses", "b/api.ts")]), file("b/api.ts")]),
  );
  const report = diagnose(graph.index, {
    policy: {
      boundaries: [{ from: "a", to: "b", level: "required", reason: "Use a contract." }],
      roles: [],
      workflows: [],
    },
    clones: [],
    forward: () => undefined,
  });
  assert.ok(validReport(report, graph));
  const review = healthModel(graph, report).results[0];
  assert.equal(review?.finding.rule, "denied");
  assert.deepEqual(review?.participants, new Set(["a/entry.ts", "b/api.ts", "a", "b"]));
  assert.deepEqual(review?.links, new Set(["uses"]));
  for (const patch of [
    { revision: "old" },
    { repository: "other" },
    { profiles: [] },
    { rules: {} },
    { findings: [{ ...report.findings[0], links: ["missing"] }] },
    { findings: [{ ...report.findings[0], symbols: ["missing"] }] },
    { findings: [{ ...report.findings[0], rule: "constructor" }] },
  ]) {
    assert.equal(validReport({ ...report, ...patch }, graph), false);
  }
});

test("workflow filters retain module context without attributing unrelated functions to the workflow", () => {
  const symbols = ["submit", "discount", "other"].map((name) => ({
    id: "a.ts#" + name,
    name,
    declarations: [],
  }));
  const graph = graphOf(index([{ ...file("a.ts"), symbols }]));
  const report = diagnose(graph.index, {
    policy: {
      boundaries: [],
      roles: [],
      workflows: [{ name: "Submit", file: "a.ts", symbol: "submit" }],
    },
    clones: [["a.ts#discount", "a.ts#other"]],
    forward: (entry) => ({
      repository: "example",
      analyzer: "test",
      revision: "fixture",
      schemaVersion: 1,
      evidence: "static",
      entry,
      direction: "forward",
      steps: [
        {
          kind: "entry",
          symbol: entry,
          id: "root",
          label: "submit",
          range: { start: 1, end: 6 },
          guards: [],
          inputs: [],
        },
      ],
      truncated: false,
      slice: null,
    }),
  });
  assert.ok(validReport(report, graph));
  const model = healthModel(graph, report);
  assert.deepEqual(model.contributions.get("a.ts#submit"), ["Submit"]);
  assert.deepEqual(model.peers.get("a.ts")?.names, new Set(["Submit"]));
  assert.deepEqual(model.results.find((r) => r.finding.rule === "similar")?.names, new Set());
});

test("the proposed view separates a removed declaration from a surviving parallel import and leaves the base intact", () => {
  const source = index([
    file("start.ts", [dependency("a", "api.ts"), dependency("b", "api.ts")]),
    file("api.ts"),
  ]);
  const report = diagnose(source, {
    policy: { workflows: [], roles: [], boundaries: [] },
    clones: [],
    forward: () => undefined,
  });
  const draft = new Proposal(
    proposalBase(source, report),
    "Retire the first link",
    "Check API consumers.",
  );
  const visible = visibleComponents(draft, ["start.ts", "api.ts"]);
  assert.equal(draft.head, 0);
  const change = draft.record({ kind: "disconnect", link: "a" });
  assert.match(describe(draft, change), /start.ts → api.ts/);
  assert.deepEqual(
    wires(draft, draft.design, visible.ids).map((w) => [w.status, w.ids]),
    [
      ["removed", ["a"]],
      ["indexed", ["b"]],
    ],
  );
  assert.deepEqual(wires(draft, draft.at(0), visible.ids)[0]?.ids, ["a", "b"]);
  assert.deepEqual(wires(draft, draft.design, ["start.ts"]), []);
  draft.undo();
  assert.deepEqual(visibleComponents(draft, []).ids, []);
});

test("the design board can resurface an older component while keeping alternatives isolated", () => {
  const draft = new Proposal(proposalBase(), "Review a large draft", "Compare branches.");
  for (let i = 0; i < 30; i++) draft.record({ kind: "component", path: "component-" + i });
  const view = visibleComponents(draft, ["component:1"]);
  assert.equal(view.total, 30);
  assert.equal(view.ids.length, 24);
  assert.equal(view.ids.at(-1), "component:1");
  draft.select(0);
  draft.record({ kind: "component", path: "replacement" });
  assert.deepEqual(visibleComponents(draft, view.ids).ids, ["component:31"]);
});

test("runtime overlay projects only observed calls, flags failures and mutes unexecuted branches", () => {
  const model = graphOf(index([file("a/entry.ts"), file("b/ran.ts"), file("c/skipped.ts")]));
  const entryStep: Step = {
    id: "entry",
    symbol: "a/entry.ts#run",
    label: "run",
    kind: "entry",
    range: { start: 0, end: 5 },
    guards: [],
    inputs: [],
  };
  const ranCall: Step = {
    ...entryStep,
    id: "call-ran",
    kind: "call",
    label: "ran()",
    target: "b/ran.ts#ran",
  };
  const skippedCall: Step = {
    ...entryStep,
    id: "call-skipped",
    kind: "call",
    label: "skipped()",
    target: "c/skipped.ts#skipped",
  };
  const view = project(model, undefined, 0);
  const overlay = traceMap(view, {
    model,
    steps: [entryStep, ranCall, skippedCall],
    active: ranCall,
    choose: () => assert.fail(),
    runtime: {
      spans: [
        {
          frame: 0,
          parent: null,
          symbol: "a/entry.ts#run",
          startUs: 0,
          endUs: 50,
          outcome: "failed",
        },
        { frame: 1, parent: 0, symbol: "b/ran.ts#ran", startUs: 5, endUs: 20, outcome: "returned" },
        { frame: 2, parent: 0, symbol: "b/ran.ts#ran", startUs: 25, endUs: 45, outcome: "failed" },
      ],
      activeFrame: 2,
      failedSymbols: new Set(["b/ran.ts#ran"]),
    },
  });
  assert.deepEqual(overlay.edges, [
    { from: "a", to: "b", sites: [ranCall], active: true, observed: 2, failed: true },
  ]);
  assert.equal(overlay.participants.has("c"), false);
  assert.equal(overlay.failed.has("b"), true);
  assert.equal(overlay.failed.has("a"), true);
  assert.equal(overlay.failed.has("c"), false);
});

test("code-view classifies specifiers cleanly and computes 1-based line numbers", () => {
  assert.equal(classifySpecifier("node:fs"), "Node built-in");
  assert.equal(classifySpecifier("./missing.js"), "Missing file");
  assert.equal(classifySpecifier("../other.ts"), "Missing file");
  assert.equal(classifySpecifier("typescript"), "External package");
  assert.equal(classifySpecifier("@scope/pkg"), "External package");
  const sample = "line1\nline2\r\nline3";
  assert.equal(lineNumberAt(sample, 0), 1);
  assert.equal(lineNumberAt(sample, 6), 2);
  assert.equal(lineNumberAt(sample, 13), 3);
});

test("logic-layout places flowchart nodes without overlap and lays out all world regions", () => {
  const symbol = "a.ts#check";
  const steps: Step[] = [
    {
      id: "e",
      kind: "entry",
      symbol,
      range: { start: 0, end: 5 },
      label: "check",
      guards: [],
      inputs: [],
    },
    {
      id: "d",
      kind: "decision",
      predicate: "truthy",
      symbol,
      range: { start: 10, end: 14 },
      label: "x > 0",
      guards: [],
      inputs: [],
    },
    {
      id: "r1",
      kind: "return",
      symbol,
      range: { start: 20, end: 28 },
      label: "return 1;",
      guards: [{ decision: "d", branch: "true" }],
      inputs: [],
    },
    {
      id: "r2",
      kind: "return",
      symbol,
      range: { start: 30, end: 38 },
      label: "return 0;",
      guards: [{ decision: "d", branch: "false" }],
      inputs: [],
    },
  ];
  const laid = layoutLogicDiagram(buildLogicDiagram(steps, "check"));
  assert.equal(laid.nodes.length, 4);
  assert.equal(laid.edges.length, 3);
  for (const edge of laid.edges) assert.doesNotMatch(edge.d, /NaN|Infinity/);
  for (let i = 0; i < laid.nodes.length; i++) {
    for (let j = i + 1; j < laid.nodes.length; j++) {
      const a = laid.nodes[i];
      const b = laid.nodes[j];
      assert.ok(a && b);
      const overlaps =
        a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(overlaps, false, `Nodes ${a.node.id} and ${b.node.id} overlap`);
    }
  }
  const graph = graphOf(index([file("a/one.ts"), file("a/two.ts"), file("b/three.ts")]));
  const world = layoutWorldRegions(graph);
  assert.equal(world.regions.length, 2);
  assert.equal(world.fileBoxes.size, 3);
});

test("layoutWithFolders clusters sibling packages and separates subfolders into non-overlapping boundaries", () => {
  const pkgFile = (path: string, config: string, deps: ModuleDependency[] = []): IndexedModule => ({
    ...file(path, deps),
    config,
  });
  const graph = graphOf(
    index([
      pkgFile("packages/core/src/a.ts", "packages/core/tsconfig.json"),
      pkgFile("packages/engine/src/b.ts", "packages/engine/tsconfig.json", [
        dependency("d1", "packages/core/src/a.ts"),
      ]),
      pkgFile("apps/web/src/ui.ts", "apps/web/tsconfig.json", [
        dependency("d2", "packages/engine/src/b.ts"),
      ]),
      pkgFile("apps/web/test/ui.test.ts", "apps/web/tsconfig.json", [
        dependency("d3", "apps/web/src/ui.ts"),
      ]),
      pkgFile("apps/cli/src/main.ts", "apps/cli/tsconfig.json", [
        dependency("d4", "packages/engine/src/b.ts"),
      ]),
    ]),
  );

  // World level: packages/ and apps/ form distinct non-overlapping parent folder boundaries.
  const worldProj = project(graph, undefined, 0, "provides");
  const worldLaid = layoutWithFolders(worldProj, graph, false);
  assert.deepEqual(worldLaid.frames.map((f) => f.path).sort(), ["apps", "packages"]);
  const [f1, f2] = worldLaid.frames;
  assert.ok(f1 && f2);
  const worldOverlaps =
    f1.x < f2.x + f2.width &&
    f1.x + f1.width > f2.x &&
    f1.y < f2.y + f2.height &&
    f1.y + f1.height > f2.y;
  assert.equal(worldOverlaps, false, "Parent folder boundaries must not overlap");

  // Package level inside apps/web: apps/web/src/ (left) flows into apps/web/test/ (right).
  const webGroup = graph.groups.get("apps/web");
  assert.ok(webGroup);
  const pkgProj = project(graph, webGroup, 0, "provides");
  const pkgLaid = layoutWithFolders(pkgProj, graph, false);
  const srcFrame = pkgLaid.frames.find((f) => f.path === "apps/web/src");
  const testFrame = pkgLaid.frames.find((f) => f.path === "apps/web/test");
  assert.ok(srcFrame && testFrame);
  assert.ok(
    srcFrame.x + srcFrame.width < testFrame.x,
    "Provider folder should sit left of consumer folder",
  );

  // All-files world regions separate apps/web/src from apps/web/test and group under parent frames.
  const allWorld = layoutWorldRegions(graph);
  assert.ok(allWorld.regions.some((r) => r.folderPath === "apps/web/src"));
  assert.ok(allWorld.regions.some((r) => r.folderPath === "apps/web/test"));
  assert.deepEqual(allWorld.parentFrames.map((p) => p.path).sort(), ["apps", "packages"]);

  // Feature Evolution swimlane layout places the Final Feature strictly furthest right with zero lane overlap.
  const evo = buildFeatureEvolution(graph.index, "apps/web/src/ui.ts", graph.intent, "Web UI");
  const laid = layoutFeatureEvolution(evo);
  assert.equal(laid.lanes.length, 3);
  const finalCard = laid.byId.get("apps/web/src/ui.ts");
  assert.ok(finalCard);
  for (const card of laid.modules) {
    if (card.mod.moduleId !== finalCard.mod.moduleId) {
      assert.ok(
        card.x + card.w < finalCard.x,
        `${card.mod.path} must sit strictly to the left of the Final Feature`,
      );
    }
  }
  for (let i = 0; i < laid.lanes.length; i++) {
    for (let j = i + 1; j < laid.lanes.length; j++) {
      const a = laid.lanes[i];
      const b = laid.lanes[j];
      assert.ok(a && b);
      assert.ok(a.y + a.h < b.y, "Folder swimlanes must never overlap");
    }
  }
});
