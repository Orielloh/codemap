import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  analyzeArchitectureIntent,
  analyzeFolderBoundaries,
  analyzeGoProject,
  analyzePythonProject,
  analyzeRustProject,
  answerMapQuestion,
  blueprintToBuildSequence,
  buildAreaFileOrder,
  buildFeatureBuildOrder,
  buildFeatureEvolution,
  buildFeatureMap,
  buildFunctionOrder,
  buildGoFileLogic,
  buildLogicDiagram,
  buildPythonFileLogic,
  buildRepoTour,
  buildRustFileLogic,
  buildSystemOrder,
  createSnapshot,
  createStarterBlueprint,
  type DependencyDeclaration,
  detectFrameworks,
  diffArchitectures,
  discoverPlatformFeatures,
  evaluateChallengePick,
  evaluateGuardrails,
  explainLogicNode,
  exportArchitectureMarkdown,
  exportFeatureMarkdown,
  exportLogicMarkdown,
  extractGoManifestDeps,
  extractPythonManifestDeps,
  extractRustManifestDeps,
  formatBlueprintAgentBrief,
  formatCodemapPolicyJson,
  formatRefactorBrief,
  type LogicNode,
  type ProjectIndex,
  parseBlueprint,
  recommendMoveTargets,
  reconcileBlueprint,
  renderArchitectureSvg,
  type Step,
  seedBlueprintFromIndex,
  simulateFolderRefactor,
  suggestStarterGuardrails,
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

test("analyzeFolderBoundaries measures cohesion and flags misplaced modules without flagging tests or barrels", () => {
  const index: ProjectIndex = {
    repository: "shop",
    revision: "rev-folders",
    analyzer: "test",
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    config: "tsconfig.json",
    modules: [
      {
        id: "module:shop/src/utils/invoice-tax.ts",
        path: "src/utils/invoice-tax.ts",
        config: "tsconfig.json",
        length: 60,
        symbols: [
          { id: "module:shop/src/utils/invoice-tax.ts#tax", name: "tax", declarations: [] },
        ],
        exports: [{ name: "tax", target: "module:shop/src/utils/invoice-tax.ts#tax" }],
        references: [],
        dependencies: [],
      },
      {
        id: "module:shop/src/utils/strings.ts",
        path: "src/utils/strings.ts",
        config: "tsconfig.json",
        length: 60,
        symbols: [{ id: "module:shop/src/utils/strings.ts#trim", name: "trim", declarations: [] }],
        exports: [{ name: "trim", target: "module:shop/src/utils/strings.ts#trim" }],
        references: [],
        dependencies: [],
      },
      {
        id: "module:shop/src/billing/charge.ts",
        path: "src/billing/charge.ts",
        config: "tsconfig.json",
        length: 80,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "d1",
            kind: "import",
            typeOnly: false,
            specifier: "../utils/invoice-tax.js",
            target: "module:shop/src/utils/invoice-tax.ts",
            range: { start: 0, end: 20 },
            bindings: [],
          },
          {
            id: "d2",
            kind: "import",
            typeOnly: false,
            specifier: "./receipt.js",
            target: "module:shop/src/billing/receipt.ts",
            range: { start: 21, end: 40 },
            bindings: [],
          },
        ],
      },
      {
        id: "module:shop/src/billing/receipt.ts",
        path: "src/billing/receipt.ts",
        config: "tsconfig.json",
        length: 80,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "d3",
            kind: "import",
            typeOnly: false,
            specifier: "../utils/invoice-tax.js",
            target: "module:shop/src/utils/invoice-tax.ts",
            range: { start: 0, end: 20 },
            bindings: [],
          },
        ],
      },
      {
        id: "module:shop/tests/billing.test.ts",
        path: "tests/billing.test.ts",
        config: "tsconfig.json",
        length: 80,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "d4",
            kind: "import",
            typeOnly: false,
            specifier: "../src/billing/charge.js",
            target: "module:shop/src/billing/charge.ts",
            range: { start: 0, end: 20 },
            bindings: [],
          },
        ],
      },
    ],
  };

  const report = analyzeFolderBoundaries(index);
  assert.ok(report.folders["src/utils"]);
  assert.ok(report.folders["src/billing"]);
  assert.equal(report.folders["src/utils"]?.internalLinks, 0);
  assert.equal(report.folders["src/billing"]?.internalLinks, 1);
  assert.equal(report.misplaced.length, 1);
  const candidate = report.misplaced[0];
  assert.equal(candidate?.path, "src/utils/invoice-tax.ts");
  assert.equal(candidate?.suggestedFolder, "src/billing");
  assert.equal(candidate?.sameFolderConnections, 0);
  assert.equal(candidate?.targetFolderConnections, 2);
  assert.equal(candidate?.direction, "supplies");
  assert.match(candidate?.reason ?? "", /Consider moving to src\/billing/);
  // Tests are never flagged as misplaced.
  assert.equal(report.misplacedByModule["module:shop/tests/billing.test.ts"], undefined);
});

test("discoverPlatformFeatures and buildFeatureEvolution trace cumulative imports left-to-right into the final feature", () => {
  const index: ProjectIndex = {
    repository: "platform",
    revision: "rev-evo",
    analyzer: "test",
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    config: "tsconfig.json",
    modules: [
      {
        id: "module:platform/packages/core/src/types.ts",
        path: "packages/core/src/types.ts",
        config: "packages/core/tsconfig.json",
        length: 50,
        symbols: [
          {
            id: "module:platform/packages/core/src/types.ts#Order",
            name: "Order",
            declarations: [],
          },
        ],
        exports: [{ name: "Order", target: "module:platform/packages/core/src/types.ts#Order" }],
        references: [],
        dependencies: [],
      },
      {
        id: "module:platform/packages/billing/src/pricing.ts",
        path: "packages/billing/src/pricing.ts",
        config: "packages/billing/tsconfig.json",
        length: 70,
        symbols: [
          {
            id: "module:platform/packages/billing/src/pricing.ts#calc",
            name: "calc",
            declarations: [],
          },
        ],
        exports: [{ name: "calc", target: "module:platform/packages/billing/src/pricing.ts#calc" }],
        references: [],
        dependencies: [
          {
            id: "e1",
            kind: "import",
            typeOnly: true,
            specifier: "@platform/core",
            target: "module:platform/packages/core/src/types.ts",
            range: { start: 0, end: 20 },
            bindings: [],
          },
        ],
      },
      {
        id: "module:platform/apps/web/src/checkout-panel.ts",
        path: "apps/web/src/checkout-panel.ts",
        config: "apps/web/tsconfig.json",
        length: 90,
        symbols: [
          {
            id: "module:platform/apps/web/src/checkout-panel.ts#renderCheckout",
            name: "renderCheckout",
            declarations: [],
          },
        ],
        exports: [
          {
            name: "renderCheckout",
            target: "module:platform/apps/web/src/checkout-panel.ts#renderCheckout",
          },
        ],
        references: [],
        dependencies: [
          {
            id: "e2",
            kind: "import",
            typeOnly: false,
            specifier: "@platform/billing",
            target: "module:platform/packages/billing/src/pricing.ts",
            range: { start: 0, end: 20 },
            bindings: [],
          },
          {
            id: "e3",
            kind: "import",
            typeOnly: true,
            specifier: "@platform/core",
            target: "module:platform/packages/core/src/types.ts",
            range: { start: 21, end: 40 },
            bindings: [],
          },
        ],
      },
      {
        id: "module:platform/apps/web/src/index.ts",
        path: "apps/web/src/index.ts",
        config: "apps/web/tsconfig.json",
        length: 60,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "e4",
            kind: "import",
            typeOnly: false,
            specifier: "./checkout-panel.js",
            target: "module:platform/apps/web/src/checkout-panel.ts",
            range: { start: 0, end: 20 },
            bindings: [],
          },
        ],
      },
    ],
  };

  const intent = analyzeArchitectureIntent(index);
  const catalog = discoverPlatformFeatures(index, intent);
  const checkoutFeat = catalog.find((f) => f.filePath === "apps/web/src/checkout-panel.ts");
  assert.ok(checkoutFeat);
  assert.equal(checkoutFeat.title, "Checkout Panel");
  assert.equal(checkoutFeat.category, "surface");
  assert.equal(checkoutFeat.upstreamCount, 2);
  assert.equal(checkoutFeat.folderCount, 3);

  const evo = buildFeatureEvolution(index, checkoutFeat.moduleId, intent, checkoutFeat.title);
  assert.equal(evo.maxLayer, 2);
  assert.equal(evo.modules.length, 3);
  const byPath = new Map(evo.modules.map((m) => [m.path, m]));
  // Strict left-to-right ordering: foundation (0) -> pricing (1) -> final checkout-panel (2).
  assert.equal(byPath.get("packages/core/src/types.ts")?.layer, 0);
  assert.equal(byPath.get("packages/core/src/types.ts")?.stage, "foundation");
  assert.equal(byPath.get("packages/billing/src/pricing.ts")?.layer, 1);
  assert.equal(byPath.get("packages/billing/src/pricing.ts")?.stage, "evolution");
  assert.equal(byPath.get("apps/web/src/checkout-panel.ts")?.layer, 2);
  assert.equal(byPath.get("apps/web/src/checkout-panel.ts")?.stage, "final");
  // Every edge flows provider -> consumer (left to right).
  for (const edge of evo.edges) {
    const fromLayer = evo.modules.find((m) => m.moduleId === edge.from)?.layer ?? -1;
    const toLayer = evo.modules.find((m) => m.moduleId === edge.to)?.layer ?? -1;
    assert.ok(fromLayer < toLayer, "Evolution edges must flow left to right");
  }
});

test("diffArchitectures detects added/modified/removed modules, cross-folder edges, and impacted features", () => {
  const base: ProjectIndex = {
    repository: "app",
    revision: "rev-base",
    analyzer: "test",
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    config: "tsconfig.json",
    modules: [
      {
        id: "module:app/packages/core/src/math.ts",
        path: "packages/core/src/math.ts",
        config: "packages/core/tsconfig.json",
        length: 40,
        symbols: [
          { id: "module:app/packages/core/src/math.ts#add", name: "add", declarations: [] },
        ],
        exports: [{ name: "add", target: "module:app/packages/core/src/math.ts#add" }],
        references: [],
        dependencies: [],
      },
      {
        id: "module:app/packages/core/src/old.ts",
        path: "packages/core/src/old.ts",
        config: "packages/core/tsconfig.json",
        length: 20,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [],
      },
      {
        id: "module:app/apps/web/src/cart.ts",
        path: "apps/web/src/cart.ts",
        config: "apps/web/tsconfig.json",
        length: 60,
        symbols: [{ id: "module:app/apps/web/src/cart.ts#cart", name: "cart", declarations: [] }],
        exports: [{ name: "cart", target: "module:app/apps/web/src/cart.ts#cart" }],
        references: [],
        dependencies: [
          {
            id: "d1",
            kind: "import",
            typeOnly: false,
            specifier: "@app/core",
            target: "module:app/packages/core/src/math.ts",
            range: { start: 0, end: 15 },
            bindings: [],
          },
        ],
      },
    ],
  };

  const [mathMod, , cartMod] = base.modules;
  assert.ok(mathMod && cartMod);
  const current: ProjectIndex = {
    ...base,
    revision: "rev-cur",
    modules: [
      {
        ...mathMod,
        length: 75,
        symbols: [
          ...mathMod.symbols,
          { id: "module:app/packages/core/src/math.ts#tax", name: "tax", declarations: [] },
        ],
        exports: [
          ...mathMod.exports,
          { name: "tax", target: "module:app/packages/core/src/math.ts#tax" },
        ],
      },
      {
        id: "module:app/packages/core/src/discount.ts",
        path: "packages/core/src/discount.ts",
        config: "packages/core/tsconfig.json",
        length: 50,
        symbols: [
          {
            id: "module:app/packages/core/src/discount.ts#coupon",
            name: "coupon",
            declarations: [],
          },
        ],
        exports: [{ name: "coupon", target: "module:app/packages/core/src/discount.ts#coupon" }],
        references: [],
        dependencies: [],
      },
      {
        ...cartMod,
        dependencies: [
          ...cartMod.dependencies,
          {
            id: "d2",
            kind: "import",
            typeOnly: false,
            specifier: "@app/core/discount",
            target: "module:app/packages/core/src/discount.ts",
            range: { start: 16, end: 35 },
            bindings: [],
          },
        ],
      },
    ],
  };

  const diff = diffArchitectures(base, current, "HEAD~1", "Working tree");
  assert.equal(diff.counts.modulesAdded, 1);
  assert.equal(diff.counts.modulesModified, 2);
  assert.equal(diff.counts.modulesRemoved, 1);
  assert.equal(diff.counts.edgesAdded, 1);
  assert.equal(diff.counts.newCrossFolderEdges, 1);
  assert.equal(diff.counts.newCrossGroupEdges, 1);
  assert.equal(
    diff.modules.find((m) => m.status === "added")?.path,
    "packages/core/src/discount.ts",
  );
  assert.equal(diff.modules.find((m) => m.status === "removed")?.path, "packages/core/src/old.ts");
  assert.ok(diff.impactedFeatures.some((f) => f.filePath === "apps/web/src/cart.ts"));
});

test("detectFrameworks classifies Next.js, React, and backend routes into semantic roles and platform features", () => {
  const index: ProjectIndex = {
    repository: "saas",
    revision: "rev-fw",
    analyzer: "test",
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    config: "tsconfig.json",
    modules: [
      {
        id: "module:saas/src/hooks/useCart.ts",
        path: "src/hooks/useCart.ts",
        config: "tsconfig.json",
        length: 60,
        symbols: [
          { id: "module:saas/src/hooks/useCart.ts#useCart", name: "useCart", declarations: [] },
        ],
        exports: [{ name: "useCart", target: "module:saas/src/hooks/useCart.ts#useCart" }],
        references: [],
        dependencies: [],
      },
      {
        id: "module:saas/src/app/billing/page.tsx",
        path: "src/app/billing/page.tsx",
        config: "tsconfig.json",
        length: 90,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "f1",
            kind: "import",
            typeOnly: false,
            specifier: "../../hooks/useCart",
            target: "module:saas/src/hooks/useCart.ts",
            range: { start: 0, end: 25 },
            bindings: [],
          },
        ],
      },
      {
        id: "module:saas/src/app/api/checkout/route.ts",
        path: "src/app/api/checkout/route.ts",
        config: "tsconfig.json",
        length: 90,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [],
      },
      {
        id: "module:saas/src/controllers/auth.controller.ts",
        path: "src/controllers/auth.controller.ts",
        config: "tsconfig.json",
        length: 70,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [],
      },
    ],
  };

  const fw = detectFrameworks(index, ["next", "react", "express"]);
  assert.ok(fw.frameworks.some((f) => f.id === "nextjs"));
  assert.ok(fw.frameworks.some((f) => f.id === "react"));
  assert.ok(fw.frameworks.some((f) => f.id === "express"));

  const intent = analyzeArchitectureIntent(index, undefined, fw);
  assert.equal(intent.modules["module:saas/src/hooks/useCart.ts"]?.roleLabel, "React Hook");
  assert.equal(intent.modules["module:saas/src/app/billing/page.tsx"]?.roleLabel, "Page");
  assert.equal(intent.modules["module:saas/src/app/api/checkout/route.ts"]?.roleLabel, "API Route");
  assert.equal(
    intent.modules["module:saas/src/controllers/auth.controller.ts"]?.roleLabel,
    "Controller",
  );

  const features = discoverPlatformFeatures(index, intent, undefined, fw);
  const titles = features.map((f) => f.title);
  assert.ok(titles.includes("Billing Page"));
  assert.ok(titles.includes("Checkout API"));
  assert.ok(titles.includes("Auth Controller"));
});

test("analyzePythonProject and buildPythonFileLogic resolve Python imports, frameworks, and logic flowcharts", () => {
  const pyFiles = new Map([
    ["requirements.txt", "fastapi==0.115.0\npydantic>=2.0\n# comment line\n"],
    [
      "backend/models/invoice.py",
      '"""\nfrom fake import ignored\n"""\nclass Invoice:\n    pass\n\ndef make_invoice(total):\n    return {"total": total}\n',
    ],
    [
      "backend/services/billing_service.py",
      "from ..models.invoice import make_invoice\n\ndef charge_order(amount):\n    if amount <= 0:\n        raise ValueError('bad')\n    return make_invoice(amount)\n",
    ],
    [
      "backend/routers/billing.py",
      "from fastapi import APIRouter\nfrom backend.services.billing_service import charge_order\n\ndef post_checkout(amount):\n    return charge_order(amount)\n",
    ],
  ]);

  const index = analyzePythonProject("pyshop", pyFiles, "requirements.txt");
  assert.equal(index.scope, "python-project");
  assert.equal(index.modules.length, 3);

  const svc = index.modules.find((m) => m.path === "backend/services/billing_service.py");
  const router = index.modules.find((m) => m.path === "backend/routers/billing.py");
  assert.ok(svc && router);
  // Docstring fake import must be ignored.
  const model = index.modules.find((m) => m.path === "backend/models/invoice.py");
  assert.equal(model?.dependencies.length, 0);
  // Relative & absolute imports resolve cleanly.
  assert.equal(svc.dependencies[0]?.target, model?.id);
  assert.equal(router.dependencies.find((d) => d.target === svc.id)?.target, svc.id);

  // Framework detection + feature surfacing.
  const deps = extractPythonManifestDeps(pyFiles);
  const fw = detectFrameworks(index, deps);
  assert.ok(fw.frameworks.some((f) => f.id === "fastapi"));
  assert.ok(fw.frameworks.some((f) => f.id === "pydantic"));
  const intent = analyzeArchitectureIntent(index, undefined, fw);
  const features = discoverPlatformFeatures(index, intent, undefined, fw);
  assert.ok(features.some((f) => f.title === "Billing API"));

  // Level 4 Computer Logic Flowchart for charge_order().
  const logic = buildPythonFileLogic(
    index,
    svc,
    pyFiles.get("backend/services/billing_service.py") ?? "",
  );
  assert.equal(logic.functions.length, 1);
  const chargeFn = logic.functions[0];
  assert.ok(chargeFn);
  assert.equal(chargeFn.name, "charge_order");
  assert.equal(chargeFn.summary.branches, 1);
  assert.equal(chargeFn.summary.throws, 1);
  assert.equal(chargeFn.summary.returns, 1);
  assert.equal(chargeFn.calls[0]?.name, "make_invoice");
  assert.ok(chargeFn.diagram.nodes.some((n) => n.kind === "decision"));
  assert.ok(chargeFn.diagram.nodes.some((n) => n.kind === "throw"));
  assert.ok(chargeFn.diagram.nodes.some((n) => n.kind === "return"));
});

test("explainLogicNode translates flowchart nodes into deterministic plain English", () => {
  const mk = (kind: LogicNode["kind"], label: string): LogicNode => ({
    id: `n-${kind}`,
    kind,
    label,
    stepId: "s1",
    symbol: "m#fn",
    inputs: [],
    guards: [],
    range: { start: 0, end: 1 },
    lane: 0,
  });

  const start = explainLogicNode(mk("start", "charge_order()"), ["amount", "tax"]);
  assert.equal(start.provenance, "deterministic");
  assert.equal(start.headline, "Start charge_order()");
  assert.match(start.detail, /amount, tax/);

  assert.equal(
    explainLogicNode(mk("decision", "amount <= 0")).headline,
    "Check if amount is zero or negative",
  );
  assert.equal(
    explainLogicNode(mk("decision", "!files.has(id)")).headline,
    "Check if id is not in files",
  );
  assert.equal(
    explainLogicNode(mk("decision", "for (const item of items)")).headline,
    "Repeat for each item in items",
  );
  assert.equal(
    explainLogicNode(mk("decision", "try block")).headline,
    "Attempt this block safely and catch errors",
  );
  assert.equal(
    explainLogicNode(mk("call", "make_invoice()")).headline,
    "Run internal helper make_invoice()",
  );
  assert.equal(
    explainLogicNode(mk("call", "expr = cleanExpr(raw)")).headline,
    "Compute expr using cleanExpr()",
  );
  assert.equal(
    explainLogicNode(mk("return", "return make_invoice(amount)")).headline,
    "Finish and return make_invoice(amount)",
  );
  assert.equal(
    explainLogicNode(mk("throw", "raise ValueError('bad amount')")).headline,
    "Stop with error: 'bad amount'",
  );
  assert.equal(
    explainLogicNode(mk("action", "results.push(entry)")).headline,
    "Add entry to results",
  );
});

test("buildRepoTour and answerMapQuestion deliver grounded onboarding and deterministic Q&A", () => {
  const pyFiles = new Map([
    ["requirements.txt", "fastapi==0.115.0\n"],
    ["backend/models/invoice.py", "def make_invoice(total):\n    return {'total': total}\n"],
    [
      "backend/services/billing_service.py",
      "from ..models.invoice import make_invoice\n\ndef charge_order(amount):\n    return make_invoice(amount)\n",
    ],
    [
      "backend/routers/billing.py",
      "from fastapi import APIRouter\nfrom backend.services.billing_service import charge_order\n\ndef post_checkout(amount):\n    return charge_order(amount)\n",
    ],
  ]);

  const index = analyzePythonProject("pyshop", pyFiles, "requirements.txt");
  const fw = detectFrameworks(index, extractPythonManifestDeps(pyFiles));
  const intent = analyzeArchitectureIntent(index, undefined, fw);
  const folders = analyzeFolderBoundaries(index, intent);
  const features = discoverPlatformFeatures(index, intent, undefined, fw);

  const tour = buildRepoTour(index, intent, folders, features);
  assert.equal(tour.provenance, "deterministic");
  assert.ok(tour.steps.length >= 4);
  assert.equal(tour.steps[0]?.chapter, "Big Picture");
  assert.ok(tour.steps.some((s) => s.chapter === "Features" && s.action?.kind === "feature"));

  const startAns = answerMapQuestion("Where does it start?", index, intent, folders, features);
  assert.equal(startAns.provenance, "deterministic");
  assert.ok(startAns.highlights.length > 0);
  assert.ok(startAns.actions.some((a) => a.kind === "file"));

  const hubAns = answerMapQuestion("Most important files?", index, intent, folders, features);
  assert.ok(hubAns.bullets.length >= 1);

  const folderAns = answerMapQuestion("Any misplaced files?", index, intent, folders, features);
  assert.match(folderAns.title, /Folder boundaries|flagged/);

  const featAns = answerMapQuestion("How does Billing API work?", index, intent, folders, features);
  assert.match(featAns.title, /Billing API/);
  assert.ok(featAns.actions.some((a) => a.kind === "feature"));

  const diffAns = answerMapQuestion("What just changed?", index, intent, folders, features);
  assert.ok(diffAns.actions.some((a) => a.kind === "changes"));

  const unknownAns = answerMapQuestion("quantum flux capacitor", index, intent, folders, features);
  assert.match(unknownAns.title, /No direct match/);
});

test("recommendMoveTargets and simulateFolderRefactor compute cohesion gains, exact import rewrites, and agent brief", () => {
  const index: ProjectIndex = {
    repository: "shop",
    revision: "rev-ref",
    analyzer: "test",
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    config: "tsconfig.json",
    modules: [
      {
        id: "module:shop/src/auth/login.ts",
        path: "src/auth/login.ts",
        config: "tsconfig.json",
        length: 80,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [],
      },
      // Stranded billing helper living in src/auth instead of src/billing!
      {
        id: "module:shop/src/auth/tax.ts",
        path: "src/auth/tax.ts",
        config: "tsconfig.json",
        length: 60,
        symbols: [{ id: "module:shop/src/auth/tax.ts#calcTax", name: "calcTax", declarations: [] }],
        exports: [{ name: "calcTax", target: "module:shop/src/auth/tax.ts#calcTax" }],
        references: [],
        dependencies: [],
      },
      {
        id: "module:shop/src/features/billing/invoice.ts",
        path: "src/features/billing/invoice.ts",
        config: "tsconfig.json",
        length: 90,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "dep-1",
            kind: "import",
            typeOnly: false,
            specifier: "../../auth/tax.js",
            target: "module:shop/src/auth/tax.ts",
            range: { start: 0, end: 32 },
            bindings: [],
          },
        ],
      },
      {
        id: "module:shop/src/features/billing/checkout-view.ts",
        path: "src/features/billing/checkout-view.ts",
        config: "tsconfig.json",
        length: 100,
        symbols: [
          {
            id: "module:shop/src/features/billing/checkout-view.ts#checkoutView",
            name: "checkoutView",
            declarations: [],
          },
        ],
        exports: [
          {
            name: "checkoutView",
            target: "module:shop/src/features/billing/checkout-view.ts#checkoutView",
          },
        ],
        references: [],
        dependencies: [
          {
            id: "dep-2",
            kind: "import",
            typeOnly: false,
            specifier: "../../auth/tax.js",
            target: "module:shop/src/auth/tax.ts",
            range: { start: 0, end: 32 },
            bindings: [],
          },
          {
            id: "dep-3",
            kind: "import",
            typeOnly: false,
            specifier: "./invoice.js",
            target: "module:shop/src/features/billing/invoice.ts",
            range: { start: 33, end: 64 },
            bindings: [],
          },
        ],
      },
    ],
  };

  const intent = analyzeArchitectureIntent(index);
  const folders = analyzeFolderBoundaries(index, intent);
  assert.equal(folders.misplaced.length, 1);
  assert.equal(folders.misplaced[0]?.suggestedFolder, "src/features/billing");

  const recs = recommendMoveTargets(index, "module:shop/src/auth/tax.ts", intent, folders);
  assert.equal(recs[0]?.targetFolder, "src/features/billing");
  assert.equal(recs[0]?.crossFolderDelta, -2);

  const plan = simulateFolderRefactor(
    index,
    [{ moduleId: "module:shop/src/auth/tax.ts", targetFolder: "src/features/billing" }],
    intent,
    folders,
  );
  assert.equal(plan.provenance, "deterministic");
  assert.equal(plan.moves.length, 1);
  assert.equal(plan.moves[0]?.toPath, "src/features/billing/tax.ts");
  assert.equal(plan.metrics.crossFolderEdgesBefore, 2);
  assert.equal(plan.metrics.crossFolderEdgesAfter, 0);
  assert.equal(plan.metrics.crossFolderDelta, -2);
  assert.equal(plan.metrics.misplacedBefore, 1);
  assert.equal(plan.metrics.misplacedAfter, 0);
  assert.equal(plan.rewrites.length, 2);
  assert.ok(
    plan.rewrites.every(
      (r) => r.oldSpecifier === "../../auth/tax.js" && r.newSpecifier === "./tax.js",
    ),
  );
  assert.ok(
    plan.impactedFeatures.some((f) => f.filePath === "src/features/billing/checkout-view.ts"),
  );

  const brief = formatRefactorBrief(plan);
  assert.match(brief, /src\/auth\/tax\.ts.*src\/features\/billing\/tax\.ts/);
  assert.match(brief, /\.\.\/\.\.\/auth\/tax\.js.*→.*`\.\/tax\.js`/);

  // Multi-file queue into a brand-new folder works cleanly.
  const multi = simulateFolderRefactor(
    index,
    [
      { moduleId: "module:shop/src/auth/tax.ts", targetFolder: "src/commerce" },
      { moduleId: "module:shop/src/features/billing/invoice.ts", targetFolder: "src/commerce" },
    ],
    intent,
    folders,
  );
  assert.equal(multi.moves.length, 2);
  assert.ok(multi.folderDeltas.some((d) => d.folder === "src/commerce" && d.isNewFolder));
  const invToTax = multi.rewrites.find(
    (r) =>
      r.fileId === "module:shop/src/features/billing/invoice.ts" &&
      r.targetId === "module:shop/src/auth/tax.ts",
  );
  assert.equal(invToTax?.newSpecifier, "./tax.js");
});

test("exportArchitectureMarkdown, exportFeatureMarkdown, exportLogicMarkdown, and renderArchitectureSvg produce valid shareable outputs", () => {
  const pyFiles = new Map([
    ["requirements.txt", "fastapi==0.115.0\n"],
    ["backend/models/invoice.py", "def make_invoice(total):\n    return {'total': total}\n"],
    [
      "backend/services/billing_service.py",
      "from ..models.invoice import make_invoice\n\ndef charge_order(amount):\n    if amount <= 0:\n        raise ValueError('bad')\n    return make_invoice(amount)\n",
    ],
    [
      "backend/routers/billing.py",
      "from fastapi import APIRouter\nfrom backend.services.billing_service import charge_order\n\ndef post_checkout(amount):\n    return charge_order(amount)\n",
    ],
  ]);

  const index = analyzePythonProject("pyshop", pyFiles, "requirements.txt");
  const fw = detectFrameworks(index, extractPythonManifestDeps(pyFiles));
  const intent = analyzeArchitectureIntent(index, undefined, fw);
  const folders = analyzeFolderBoundaries(index, intent);
  const features = discoverPlatformFeatures(index, intent, undefined, fw);

  const md = exportArchitectureMarkdown(index, intent, folders, features);
  assert.match(md, /# Architecture Overview — pyshop/);
  assert.match(md, /```mermaid\nflowchart LR/);
  assert.match(md, /## Folder Boundaries & Cohesion/);
  assert.match(md, /Billing API/);

  const billingFeat = features.find((f) => f.title === "Billing API");
  assert.ok(billingFeat);
  const evo = buildFeatureEvolution(index, billingFeat.moduleId, intent, billingFeat.title);
  const featMd = exportFeatureMarkdown(evo);
  assert.match(featMd, /# Feature Map — Billing API/);
  assert.match(featMd, /subgraph/);
  assert.match(featMd, /Final Feature/);

  const svc = index.modules.find((m) => m.path === "backend/services/billing_service.py");
  assert.ok(svc);
  const logic = buildPythonFileLogic(
    index,
    svc,
    pyFiles.get("backend/services/billing_service.py") ?? "",
  );
  const chargeFn = logic.functions[0];
  assert.ok(chargeFn);
  const plainLogicMd = exportLogicMarkdown(chargeFn.name, svc.path, chargeFn.diagram, true);
  assert.match(plainLogicMd, /# Logic Flowchart — charge_order\(\)/);
  assert.match(plainLogicMd, /Check if amount is zero or negative/);
  assert.match(plainLogicMd, /If true/);

  const svgText = renderArchitectureSvg(index, intent, folders);
  assert.match(svgText, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svgText, /pyshop — Architecture Map/);
  assert.match(svgText, /<\/svg>$/);
});

test("evaluateGuardrails, suggestStarterGuardrails, formatCodemapPolicyJson, and diff newBoundaryViolations", () => {
  const base: ProjectIndex = {
    repository: "platform",
    revision: "rev-b",
    analyzer: "test",
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    config: "tsconfig.json",
    modules: [
      {
        id: "module:platform/packages/core/src/index.ts",
        path: "packages/core/src/index.ts",
        config: "packages/core/tsconfig.json",
        length: 50,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [],
      },
      {
        id: "module:platform/apps/web/src/db/client.ts",
        path: "apps/web/src/db/client.ts",
        config: "apps/web/tsconfig.json",
        length: 50,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [],
      },
      {
        id: "module:platform/apps/web/src/ui/button.tsx",
        path: "apps/web/src/ui/button.tsx",
        config: "apps/web/tsconfig.json",
        length: 60,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "d-ok",
            kind: "import",
            typeOnly: false,
            specifier: "@platform/core",
            target: "module:platform/packages/core/src/index.ts",
            range: { start: 0, end: 25 },
            bindings: [],
          },
        ],
      },
    ],
  };

  const intent = analyzeArchitectureIntent(base);
  const folders = analyzeFolderBoundaries(base, intent);
  const starters = suggestStarterGuardrails(base, intent, folders);
  assert.ok(starters.some((s) => s.from === "packages/core" && s.to === "apps/web"));
  assert.ok(starters.some((s) => s.from === "apps/web/src/ui" && s.to === "apps/web/src/db"));

  const rules = [
    {
      from: "apps/web/src/ui",
      to: "apps/web/src/db",
      level: "required" as const,
      reason: "UI must not import DB client directly.",
    },
  ];
  const baseEval = evaluateGuardrails(base, rules);
  assert.equal(baseEval.violations.length, 0);

  // Introduce a forbidden UI -> DB import in current revision.
  const current: ProjectIndex = {
    ...base,
    revision: "rev-c",
    modules: base.modules.map((m) =>
      m.path === "apps/web/src/ui/button.tsx"
        ? {
            ...m,
            dependencies: [
              ...m.dependencies,
              {
                id: "d-bad",
                kind: "import",
                typeOnly: false,
                specifier: "../db/client.js",
                target: "module:platform/apps/web/src/db/client.ts",
                range: { start: 26, end: 52 },
                bindings: [],
              },
            ],
          }
        : m,
    ),
  };

  const curEval = evaluateGuardrails(current, rules);
  assert.equal(curEval.violations.length, 1);
  assert.equal(curEval.requiredViolations, 1);

  const diff = diffArchitectures(base, current, "HEAD~1", "Working tree", rules);
  assert.equal(diff.counts.newBoundaryViolations, 1);
  assert.equal(diff.newBoundaryViolations[0]?.fromPath, "apps/web/src/ui/button.tsx");
  assert.equal(diff.newBoundaryViolations[0]?.toPath, "apps/web/src/db/client.ts");

  const prBrief = exportArchitectureMarkdown(current, intent, folders, [], diff);
  assert.match(prBrief, /### New Boundary Violations/);
  assert.match(prBrief, /UI must not import DB client directly/);

  const policyJson = JSON.parse(formatCodemapPolicyJson(rules)) as {
    version: number;
    boundaries: { from: string; to: string; level: string }[];
  };
  assert.equal(policyJson.version, 1);
  assert.equal(policyJson.boundaries[0]?.from, "apps/web/src/ui");
  assert.equal(policyJson.boundaries[0]?.to, "apps/web/src/db");
});

test("analyzeGoProject and buildGoFileLogic resolve Go module imports, frameworks, and logic flowcharts", () => {
  const goFiles = new Map([
    [
      "go.mod",
      "module github.com/acme/orders\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgorm.io/gorm v1.25.0\n)\n",
    ],
    [
      "models/order.go",
      "package models\n\ntype Order struct {\n\tTotal int\n}\n\nfunc NewOrder(total int) Order {\n\treturn Order{Total: total}\n}\n",
    ],
    [
      "services/order_service.go",
      'package services\n\nimport (\n\t"github.com/acme/orders/models"\n)\n\nfunc CreateOrder(amount int) models.Order {\n\tif amount <= 0 {\n\t\tpanic("invalid amount")\n\t}\n\treturn models.NewOrder(amount)\n}\n',
    ],
    [
      "handlers/checkout_handler.go",
      'package handlers\n\nimport (\n\t"github.com/gin-gonic/gin"\n\t"github.com/acme/orders/services"\n)\n\nfunc HandleCheckout(amount int) {\n\tservices.CreateOrder(amount)\n}\n',
    ],
  ]);

  const index = analyzeGoProject("orders", goFiles);
  assert.equal(index.scope, "go-project");
  assert.equal(index.modules.length, 3);

  const model = index.modules.find((m) => m.path === "models/order.go");
  const svc = index.modules.find((m) => m.path === "services/order_service.go");
  const handler = index.modules.find((m) => m.path === "handlers/checkout_handler.go");
  assert.ok(model && svc && handler);
  assert.equal(svc.dependencies[0]?.target, model.id);
  assert.equal(handler.dependencies.find((d) => d.target === svc.id)?.target, svc.id);
  assert.ok(model.exports.some((e) => e.name === "NewOrder"));

  const fw = detectFrameworks(index, extractGoManifestDeps(goFiles));
  assert.ok(fw.frameworks.some((f) => f.id === "go"));
  assert.ok(fw.frameworks.some((f) => f.id === "gin"));
  assert.ok(fw.frameworks.some((f) => f.id === "gorm"));
  const intent = analyzeArchitectureIntent(index, undefined, fw);
  const features = discoverPlatformFeatures(index, intent, undefined, fw);
  assert.ok(features.some((f) => f.title === "Checkout API"));

  const logic = buildGoFileLogic(index, svc, goFiles.get("services/order_service.go") ?? "");
  const fn = logic.functions[0];
  assert.ok(fn);
  assert.equal(fn.name, "CreateOrder");
  assert.equal(fn.summary.branches, 1);
  assert.equal(fn.summary.throws, 1);
  assert.equal(fn.summary.returns, 1);
  assert.equal(fn.calls[0]?.name, "NewOrder");
});

test("analyzeRustProject and buildRustFileLogic resolve Rust mod/use paths, frameworks, and logic flowcharts", () => {
  const rsFiles = new Map([
    [
      "Cargo.toml",
      '[package]\nname = "ledger"\n\n[dependencies]\naxum = "0.7"\ntokio = "1"\nserde = "1"\n',
    ],
    [
      "src/models/entry.rs",
      "pub struct Entry { pub amount: i64 }\n\npub fn build_entry(amount: i64) -> Entry {\n    Entry { amount }\n}\n",
    ],
    [
      "src/services/ledger_service.rs",
      'use crate::models::entry::build_entry;\n\npub fn post_entry(amount: i64) -> Result<(), String> {\n    if amount <= 0 {\n        return Err("bad".into());\n    }\n    let _e = build_entry(amount);\n    Ok(())\n}\n',
    ],
    [
      "src/handlers/ledger_handler.rs",
      "use axum::Router;\nuse crate::services::ledger_service::post_entry;\n\npub fn route_post(amount: i64) {\n    let _ = post_entry(amount);\n}\n",
    ],
    ["src/main.rs", "mod models;\nmod services;\nmod handlers;\n\nfn main() {}\n"],
  ]);

  const index = analyzeRustProject("ledger", rsFiles);
  assert.equal(index.scope, "rust-project");
  assert.equal(index.modules.length, 4);

  const model = index.modules.find((m) => m.path === "src/models/entry.rs");
  const svc = index.modules.find((m) => m.path === "src/services/ledger_service.rs");
  const handler = index.modules.find((m) => m.path === "src/handlers/ledger_handler.rs");
  assert.ok(model && svc && handler);
  assert.equal(svc.dependencies[0]?.target, model.id);
  assert.equal(handler.dependencies.find((d) => d.target === svc.id)?.target, svc.id);
  assert.ok(svc.exports.some((e) => e.name === "post_entry"));

  const fw = detectFrameworks(index, extractRustManifestDeps(rsFiles));
  assert.ok(fw.frameworks.some((f) => f.id === "rust"));
  assert.ok(fw.frameworks.some((f) => f.id === "axum"));
  assert.ok(fw.frameworks.some((f) => f.id === "tokio"));
  assert.ok(fw.frameworks.some((f) => f.id === "serde"));
  const intent = analyzeArchitectureIntent(index, undefined, fw);
  const features = discoverPlatformFeatures(index, intent, undefined, fw);
  assert.ok(features.some((f) => f.title === "Ledger API"));

  const logic = buildRustFileLogic(index, svc, rsFiles.get("src/services/ledger_service.rs") ?? "");
  const fn = logic.functions[0];
  assert.ok(fn);
  assert.equal(fn.name, "post_entry");
  assert.equal(fn.summary.branches, 1);
  assert.equal(fn.summary.throws, 1);
  assert.equal(fn.summary.returns, 1);
  assert.equal(fn.calls[0]?.name, "build_entry");
});

test("3-level build order and evaluateChallengePick sequence areas, files, and functions from ground up", () => {
  const index: ProjectIndex = {
    repository: "shop",
    revision: "rev-bo",
    analyzer: "test",
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    config: "tsconfig.json",
    modules: [
      {
        id: "module:shop/packages/core/src/types.ts",
        path: "packages/core/src/types.ts",
        config: "packages/core/tsconfig.json",
        length: 40,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [],
      },
      {
        id: "module:shop/packages/core/src/index.ts",
        path: "packages/core/src/index.ts",
        config: "packages/core/tsconfig.json",
        length: 50,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "d1",
            kind: "re-export",
            typeOnly: false,
            specifier: "./types.js",
            target: "module:shop/packages/core/src/types.ts",
            range: { start: 0, end: 20 },
            bindings: [],
          },
        ],
      },
      {
        id: "module:shop/apps/web/src/checkout.ts",
        path: "apps/web/src/checkout.ts",
        config: "apps/web/tsconfig.json",
        length: 70,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [
          {
            id: "d2",
            kind: "import",
            typeOnly: false,
            specifier: "@shop/core",
            target: "module:shop/packages/core/src/index.ts",
            range: { start: 0, end: 25 },
            bindings: [],
          },
        ],
      },
    ],
  };

  const intent = analyzeArchitectureIntent(index);

  // Level 1: System build order -> packages/core before apps/web
  const sys = buildSystemOrder(index, intent);
  assert.deepEqual(
    sys.steps.map((s) => s.id),
    ["packages/core", "apps/web"],
  );
  assert.equal(sys.steps[0]?.layer, 0);
  assert.equal(sys.steps[1]?.layer, 1);

  // Challenge evaluation rejects apps/web before packages/core is built, then accepts it after!
  const premature = evaluateChallengePick(sys, new Set(), "apps/web");
  assert.equal(premature.ok, false);
  assert.deepEqual(premature.missingPrerequisites, ["packages/core"]);
  const validFirst = evaluateChallengePick(sys, new Set(), "packages/core");
  assert.equal(validFirst.ok, true);
  const validSecond = evaluateChallengePick(sys, new Set(["packages/core"]), "apps/web");
  assert.equal(validSecond.ok, true);

  // Level 2: Area file order -> types.ts before index.ts
  const area = buildAreaFileOrder(index, intent, "packages/core");
  assert.deepEqual(
    area.steps.map((s) => s.name),
    ["types.ts", "index.ts"],
  );

  // Feature build order -> types.ts -> index.ts -> checkout.ts
  const feat = buildFeatureBuildOrder(
    index,
    intent,
    "module:shop/apps/web/src/checkout.ts",
    "Checkout",
  );
  assert.deepEqual(
    feat.steps.map((s) => s.name),
    ["types.ts", "index.ts", "checkout.ts"],
  );

  // Level 3: Function build order -> leaf helper before caller
  const fnOrder = buildFunctionOrder("calc.ts", "module:shop/calc.ts", {
    repository: "shop",
    revision: "rev-bo",
    functions: [
      {
        id: "module:shop/calc.ts#run",
        name: "run",
        range: { start: 0, end: 20 },
        params: [],
        summary: { steps: 3, branches: 0, calls: 1, externalCalls: 0, returns: 1, throws: 0 },
        calls: [
          {
            target: "module:shop/calc.ts#helper",
            name: "helper",
            moduleId: "module:shop/calc.ts",
            modulePath: "calc.ts",
          },
        ],
        externalCalls: [],
        diagram: {
          symbol: "module:shop/calc.ts#run",
          name: "run",
          params: [],
          nodes: [],
          edges: [],
        },
      },
      {
        id: "module:shop/calc.ts#helper",
        name: "helper",
        range: { start: 21, end: 40 },
        params: [],
        summary: { steps: 2, branches: 0, calls: 0, externalCalls: 0, returns: 1, throws: 0 },
        calls: [],
        externalCalls: [],
        diagram: {
          symbol: "module:shop/calc.ts#helper",
          name: "helper",
          params: [],
          nodes: [],
          edges: [],
        },
      },
    ],
    internalEdges: [
      { from: "module:shop/calc.ts#run", to: "module:shop/calc.ts#helper", count: 1 },
    ],
  });
  assert.deepEqual(
    fnOrder.steps.map((s) => s.name),
    ["helper()", "run()"],
  );
});

test("blueprint schema validation, build ordering, live reconciliation, drift, and agent brief", () => {
  const starter = createStarterBlueprint("Ledger", "cli-engine");
  const parsed = parseBlueprint(starter);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  // Reject unsafe path & dangling link
  assert.equal(
    parseBlueprint({
      ...starter,
      modules: [{ ...starter.modules[0], path: "../escape.ts" }],
    }).ok,
    false,
  );
  assert.equal(
    parseBlueprint({
      ...starter,
      links: [{ from: "core-model", to: "nonexistent" }],
    }).ok,
    false,
  );

  // Build sequence puts foundation first, CLI last
  const seq = blueprintToBuildSequence(parsed.blueprint);
  assert.deepEqual(
    seq.steps.map((s) => s.id),
    ["core-model", "engine-runner", "cli-entry"],
  );

  // Empty greenfield repo -> 0% implemented, core-model recommended next
  const emptyIndex: ProjectIndex = {
    repository: "ledger",
    revision: "rev-0",
    analyzer: "codemap-greenfield",
    schemaVersion: 2,
    scope: "polyglot-project",
    evidence: "static",
    config: "blueprint",
    modules: [],
  };
  const emptyRec = reconcileBlueprint(parsed.blueprint, emptyIndex);
  assert.equal(emptyRec.completionPercent, 0);
  assert.equal(emptyRec.plannedCount, 3);
  assert.equal(emptyRec.nextRecommendedId, "core-model");

  // Partial progress + unplanned drift + boundary violation
  const midIndex: ProjectIndex = {
    ...emptyIndex,
    revision: "rev-1",
    modules: [
      {
        id: "module:ledger/src/core/model.ts",
        path: "src/core/model.ts",
        config: "tsconfig.json",
        length: 90,
        symbols: [
          { id: "module:ledger/src/core/model.ts#Model", name: "Model", declarations: [] },
          {
            id: "module:ledger/src/core/model.ts#parseModel",
            name: "parseModel",
            declarations: [],
          },
        ],
        exports: [
          { name: "Model", target: "module:ledger/src/core/model.ts#Model" },
          { name: "parseModel", target: "module:ledger/src/core/model.ts#parseModel" },
        ],
        references: [],
        dependencies: [
          // Violates guardrail: src/core ↛ src/cli!
          {
            id: "bad-dep",
            kind: "import",
            typeOnly: false,
            specifier: "../cli/main.js",
            target: "module:ledger/src/cli/main.ts",
            range: { start: 0, end: 20 },
            bindings: [],
          },
        ],
      },
      {
        id: "module:ledger/src/cli/main.ts",
        path: "src/cli/main.ts",
        config: "tsconfig.json",
        length: 50,
        symbols: [{ id: "module:ledger/src/cli/main.ts#other", name: "other", declarations: [] }],
        exports: [],
        references: [],
        dependencies: [],
      },
      {
        id: "module:ledger/src/scratch/extra.ts",
        path: "src/scratch/extra.ts",
        config: "tsconfig.json",
        length: 20,
        symbols: [],
        exports: [],
        references: [],
        dependencies: [],
      },
    ],
  };

  const midRec = reconcileBlueprint(parsed.blueprint, midIndex);
  assert.equal(midRec.implementedCount, 1);
  assert.equal(midRec.partialCount, 1);
  assert.equal(midRec.plannedCount, 1);
  assert.equal(midRec.unplannedCount, 1);
  assert.equal(midRec.unplanned[0]?.path, "src/scratch/extra.ts");
  assert.equal(midRec.violations.length, 1);
  assert.equal(midRec.nextRecommendedId, "engine-runner");
  assert.equal(
    midRec.links.find((l) => l.link.from === "core-model" && l.link.to === "cli-entry")?.status,
    "missing",
  );

  // Brief & seed from index
  const brief = formatBlueprintAgentBrief(parsed.blueprint, midRec);
  assert.match(brief, /Architecture Blueprint — Ledger/);
  assert.match(brief, /src\/core\/model\.ts/);
  assert.match(brief, /\*\*Forbid\*\* `src\/core` ↛ `src\/cli`/);

  const intent = analyzeArchitectureIntent(midIndex);
  const seeded = seedBlueprintFromIndex(midIndex, intent);
  assert.equal(seeded.modules.length, 3);
});
