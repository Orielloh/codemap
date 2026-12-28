import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeArchitectureIntent,
  analyzeFolderBoundaries,
  analyzePythonProject,
  discoverPlatformFeatures,
  moduleId,
  type ProjectIndex,
} from "@codemap/air";
import { PolyglotProject } from "@codemap/typescript-analysis";
import { createMcpHandler } from "../apps/cli/dist/mcp-tools.js";

test("nested Python service resolves internal imports relative to its service root and picks main.py as mainModule", () => {
  const pyFiles = new Map<string, string>([
    ["artifacts/agents-service/requirements.txt", "fastapi>=0.110\nlanggraph>=0.1\n"],
    [
      "artifacts/agents-service/a11y_audit.py",
      "def check_contrast(fg, bg):\n    return fg != bg\n",
    ],
    ["artifacts/agents-service/shared/__init__.py", "from .llm import call_llm\n"],
    [
      "artifacts/agents-service/shared/llm.py",
      "def call_llm(prompt):\n    return prompt.strip()\n",
    ],
    ["artifacts/agents-service/graphs/__init__.py", ""],
    [
      "artifacts/agents-service/graphs/review_graph.py",
      "from shared.llm import call_llm\n\ndef run_review(doc):\n    return call_llm(doc)\n",
    ],
    [
      "artifacts/agents-service/main.py",
      "from graphs.review_graph import run_review\nfrom shared import llm\n\ndef handle(req):\n    return run_review(llm.call_llm(req))\n",
    ],
  ]);

  const index = analyzePythonProject("scholarguard", pyFiles, "python");
  const mainMod = index.modules.find((m) => m.path === "artifacts/agents-service/main.py");
  const graphMod = index.modules.find(
    (m) => m.path === "artifacts/agents-service/graphs/review_graph.py",
  );
  assert.ok(mainMod, "main.py must be indexed");
  assert.ok(graphMod, "review_graph.py must be indexed");

  const mainTargets = mainMod.dependencies.map((d) => d.target).filter(Boolean);
  assert.ok(
    mainTargets.includes(
      moduleId("scholarguard", "artifacts/agents-service/graphs/review_graph.py"),
    ),
    "from graphs.review_graph must resolve inside artifacts/agents-service",
  );
  assert.ok(
    mainTargets.includes(moduleId("scholarguard", "artifacts/agents-service/shared/llm.py")),
    "from shared import llm must resolve to shared/llm.py",
  );
  assert.ok(
    graphMod.dependencies.some(
      (d) => d.target === moduleId("scholarguard", "artifacts/agents-service/shared/llm.py"),
    ),
    "nested module must resolve sibling package shared.llm",
  );

  const intent = analyzeArchitectureIntent(index);
  const serviceGroup = intent.groups["artifacts/agents-service"];
  assert.ok(serviceGroup, "Python service must be grouped under artifacts/agents-service");
  assert.equal(serviceGroup.mainModulePath, "artifacts/agents-service/main.py");
});

test("layer-aware folder boundaries avoid false-positive misplaced flags on tests, UI primitives, pages, generated code, and entrypoints", () => {
  const repo = "app";
  const mkMod = (path: string, deps: readonly string[] = []) => ({
    id: moduleId(repo, path),
    path,
    config: "tsconfig.json",
    length: 100,
    symbols: [{ id: `${moduleId(repo, path)}#main`, name: "main", declarations: [] }],
    exports: [{ name: "main", target: `${moduleId(repo, path)}#main` }],
    dependencies: deps.map((targetPath, i) => ({
      id: `${moduleId(repo, path)}#d${i}`,
      kind: "import" as const,
      typeOnly: false,
      specifier: targetPath,
      target: moduleId(repo, targetPath),
      range: { start: 0, end: 10 },
      bindings: [],
    })),
    references: [],
  });

  const modules = [
    // Shared UI primitive library (low internal links, high external fan-in)
    mkMod("src/components/ui/button.tsx"),
    mkMod("src/components/ui/dialog.tsx"),
    mkMod("src/components/ui/input.tsx"),
    // Page registry (parallel routes)
    mkMod("src/pages/home.tsx", ["src/components/ui/button.tsx", "src/lib/billing-api.ts"]),
    mkMod("src/pages/settings.tsx", [
      "src/components/ui/dialog.tsx",
      "src/components/ui/input.tsx",
    ]),
    // Generated API client
    mkMod("src/generated/api.ts", ["src/lib/billing-api.ts"]),
    mkMod("src/generated/types.ts"),
    // Orchestrator entrypoints
    mkMod("src/App.tsx", ["src/pages/home.tsx", "src/pages/settings.tsx"]),
    mkMod("src/agentWorker.ts", ["src/lib/billing-api.ts"]),
    // Domain folder with 16+ files to trigger domain-prefix sub-clustering
    ...Array.from({ length: 6 }, (_, i) => mkMod(`src/lib/billing-${i}.ts`)),
    ...Array.from({ length: 6 }, (_, i) => mkMod(`src/lib/review-${i}.ts`)),
    ...Array.from({ length: 5 }, (_, i) => mkMod(`src/lib/studio-${i}.ts`)),
    mkMod("src/lib/billing-api.ts", ["src/lib/billing-0.ts"]),
    // Test folder
    mkMod("src/lib/__tests__/billing.test.ts", ["src/lib/billing-api.ts"]),
    mkMod("src/lib/__tests__/review.test.ts", ["src/lib/review-0.ts"]),
  ];

  const index: ProjectIndex = {
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    repository: repo,
    config: "tsconfig.json",
    analyzer: "test",
    revision: "rev-1",
    modules,
  };

  const folders = analyzeFolderBoundaries(index);
  assert.equal(folders.folders["src/components/ui"]?.archetype, "shared-library");
  assert.equal(folders.folders["src/components/ui"]?.cohesionGrade, "high");
  assert.equal(folders.folders["src/pages"]?.archetype, "registry");
  assert.equal(folders.folders["src/generated"]?.archetype, "generated");
  assert.equal(folders.folders["src/lib/__tests__"]?.archetype, "tests");
  assert.equal(folders.folders["src/lib/__tests__"]?.cohesionGrade, "isolated");

  const misplacedPaths = new Set(folders.misplaced.map((m) => m.path));
  assert.equal(misplacedPaths.has("src/components/ui/button.tsx"), false);
  assert.equal(misplacedPaths.has("src/pages/home.tsx"), false);
  assert.equal(misplacedPaths.has("src/generated/api.ts"), false);
  assert.equal(misplacedPaths.has("src/App.tsx"), false);
  assert.equal(misplacedPaths.has("src/agentWorker.ts"), false);
  assert.equal(misplacedPaths.has("src/lib/__tests__/billing.test.ts"), false);

  const libSubclusters = folders.folders["src/lib"]?.subclusters ?? [];
  assert.ok(libSubclusters.some((s) => s.prefix === "billing" && s.count >= 6));
  assert.ok(libSubclusters.some((s) => s.prefix === "review" && s.count === 6));
  assert.ok(libSubclusters.some((s) => s.prefix === "studio" && s.count === 5));
});

test("PolyglotProject unifies multi-tsconfig pnpm monorepos and links cross-workspace package imports", () => {
  const files = new Map<string, string>([
    ["pnpm-workspace.yaml", "packages:\n  - lib/*\n  - artifacts/*\n"],
    [
      "tsconfig.json",
      JSON.stringify({
        files: [],
        references: [{ path: "./lib/db" }],
      }),
    ],
    ["lib/db/package.json", JSON.stringify({ name: "@org/db", main: "./src/index.ts" })],
    [
      "lib/db/tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          composite: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
        },
        include: ["src/**/*.ts"],
      }),
    ],
    ["lib/db/src/index.ts", "export function queryUsers() { return ['ada']; }\n"],
    ["artifacts/api-server/package.json", JSON.stringify({ name: "@org/api-server" })],
    [
      "artifacts/api-server/tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "artifacts/api-server/src/app.ts",
      'import { queryUsers } from "@org/db";\nexport function listUsers() { return queryUsers(); }\n',
    ],
    ["artifacts/web/package.json", JSON.stringify({ name: "@org/web" })],
    [
      "artifacts/web/tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
          strict: true,
          noEmit: true,
        },
        include: ["src/**/*.tsx"],
      }),
    ],
    [
      "artifacts/web/src/App.tsx",
      'import { queryUsers } from "@org/db";\nexport function App() { return queryUsers().length; }\n',
    ],
  ]);

  const project = new PolyglotProject("monorepo");
  const analysis = project.analyze(files);
  const paths = analysis.index.modules.map((m) => m.path);

  assert.ok(paths.includes("lib/db/src/index.ts"), "lib/db indexed");
  assert.ok(paths.includes("artifacts/api-server/src/app.ts"), "api-server indexed");
  assert.ok(paths.includes("artifacts/web/src/App.tsx"), "web frontend indexed");

  const apiMod = analysis.index.modules.find((m) => m.path === "artifacts/api-server/src/app.ts");
  const webMod = analysis.index.modules.find((m) => m.path === "artifacts/web/src/App.tsx");
  const dbId = moduleId("monorepo", "lib/db/src/index.ts");
  assert.ok(
    apiMod?.dependencies.some((d) => d.target === dbId),
    "api-server -> @org/db linked",
  );
  assert.ok(
    webMod?.dependencies.some((d) => d.target === dbId),
    "web -> @org/db linked",
  );
});

test("discoverPlatformFeatures computes uncapped upstreamCount beyond 48 modules", () => {
  const repo = "big";
  const modules = [];
  for (let i = 0; i < 65; i++) {
    const path = `src/mod-${i}.ts`;
    const nextPath = i > 0 ? `src/mod-${i - 1}.ts` : null;
    modules.push({
      id: moduleId(repo, path),
      path,
      config: "tsconfig.json",
      length: 50,
      symbols: [{ id: `${moduleId(repo, path)}#fn`, name: "fn", declarations: [] }],
      exports: [{ name: "fn", target: `${moduleId(repo, path)}#fn` }],
      dependencies: nextPath
        ? [
            {
              id: `${moduleId(repo, path)}#d0`,
              kind: "import" as const,
              typeOnly: false,
              specifier: `./mod-${i - 1}`,
              target: moduleId(repo, nextPath),
              range: { start: 0, end: 10 },
              bindings: [],
            },
          ]
        : [],
      references: [],
    });
  }
  modules.push({
    id: moduleId(repo, "apps/web/pages/workspace.tsx"),
    path: "apps/web/pages/workspace.tsx",
    config: "tsconfig.json",
    length: 50,
    symbols: [
      {
        id: `${moduleId(repo, "apps/web/pages/workspace.tsx")}#Workspace`,
        name: "Workspace",
        declarations: [],
      },
    ],
    exports: [
      { name: "Workspace", target: `${moduleId(repo, "apps/web/pages/workspace.tsx")}#Workspace` },
    ],
    dependencies: [
      {
        id: `${moduleId(repo, "apps/web/pages/workspace.tsx")}#d0`,
        kind: "import" as const,
        typeOnly: false,
        specifier: "../../../src/mod-64",
        target: moduleId(repo, "src/mod-64.ts"),
        range: { start: 0, end: 10 },
        bindings: [],
      },
    ],
    references: [],
  });

  const index: ProjectIndex = {
    schemaVersion: 2,
    scope: "typescript-project",
    evidence: "static",
    repository: repo,
    config: "tsconfig.json",
    analyzer: "test",
    revision: "rev-big",
    modules,
  };
  const intent = analyzeArchitectureIntent(index);
  const features = discoverPlatformFeatures(index, intent);
  const ws = features.find((f) => f.filePath === "apps/web/pages/workspace.tsx");
  assert.ok(ws, "workspace page discovered");
  assert.equal(ws.upstreamCount, 65, "upstreamCount must not truncate at 47");
});

test("MCP codemap_focus and codemap_tour resolve canonical targets cleanly", () => {
  const files = new Map<string, string>([
    [
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
        },
        include: ["src/**/*.ts"],
      }),
    ],
    ["src/core.ts", "export function computePrice(n: number) { return n * 2; }\n"],
    [
      "src/app.ts",
      'import { computePrice } from "./core.js";\nexport function run() { return computePrice(5); }\n',
    ],
  ]);
  const analysis = new PolyglotProject("demo").analyze(files);
  const handle = createMcpHandler(() => ({ analysis, diagnostics: () => analysis.diagnostics() }), {
    rootDir: process.cwd(),
  });

  const focusRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "codemap_focus",
        arguments: {
          view: "logic",
          target: "src/core.ts",
          functionName: "computePrice",
          title: "Pricing Formula",
          narration: "Shows the core price multiplier logic.",
        },
      },
    }),
  );
  assert.ok(focusRaw);
  const focusRes = JSON.parse(focusRaw) as {
    result: { structuredContent: { stop: { moduleId: string; symbolId: string } } };
  };
  assert.equal(focusRes.result.structuredContent.stop.moduleId, moduleId("demo", "src/core.ts"));
  assert.equal(
    focusRes.result.structuredContent.stop.symbolId,
    `${moduleId("demo", "src/core.ts")}#computePrice`,
  );

  const tourRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "codemap_tour",
        arguments: {
          title: "Demo Architecture Tour",
          steps: [
            { view: "world", title: "Big Picture", narration: "Whole repo overview." },
            { view: "module", target: "src/app.ts", title: "App Entry", narration: "Calls core." },
          ],
        },
      },
    }),
  );
  assert.ok(tourRaw);
  const tourRes = JSON.parse(tourRaw) as {
    result: { structuredContent: { stepCount: number; steps: { moduleId?: string }[] } };
  };
  assert.equal(tourRes.result.structuredContent.stepCount, 2);
  assert.equal(tourRes.result.structuredContent.steps[1]?.moduleId, moduleId("demo", "src/app.ts"));
});
