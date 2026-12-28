import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  analyzeArchitectureIntent,
  analyzeFolderBoundaries,
  analyzePythonProject,
  analyzeRuntimeSeams,
  discoverPlatformFeatures,
  discoverProductCapabilities,
  moduleId,
  type ProductCapabilityMap,
  type ProjectIndex,
} from "@codemap/air";
import { PolyglotProject } from "@codemap/typescript-analysis";
import { startCanvas } from "../apps/cli/dist/canvas.js";
import {
  dispatchCanvasDirective,
  unregisterCanvasSession,
} from "../apps/cli/dist/director-bridge.js";
import { parseGitChurnAndCoChange } from "../apps/cli/dist/git-overlays.js";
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

test("analyzeRuntimeSeams connects HTTP routes across React -> Express -> FastAPI, Electron IPC, Workers, and shared DB tables", () => {
  const files = new Map<string, string>([
    [
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
          strict: true,
        },
        include: ["apps/**/*.ts", "apps/**/*.tsx", "lib/**/*.ts"],
      }),
    ],
    ["lib/db/schema.ts", 'export const reviews = pgTable("reviews", { id: text("id") });\n'],
    [
      "apps/web/src/ReviewPage.tsx",
      `export async function loadReview(id: string) { return fetch(\`/api/reviews/\${id}\`); }\n`,
    ],
    [
      "apps/api/src/routes.ts",
      'export function register(router: any, db: any) {\n  router.get("/api/reviews/:id", async () => {\n    await db.select().from(reviews);\n    return fetch("http://localhost:8000/agents/review");\n  });\n}\n',
    ],
    [
      "apps/api/src/index.ts",
      'export function boot() { return new Worker("./agentWorker.js"); }\n',
    ],
    ["apps/api/src/agentWorker.ts", "export function work() { return true; }\n"],
    [
      "apps/desktop/main.ts",
      'export function init(ipcMain: any) { ipcMain.handle("vault:export", () => "ok"); }\n',
    ],
    [
      "apps/desktop/preload.ts",
      'export function exportVault(ipcRenderer: any) { return ipcRenderer.invoke("vault:export"); }\n',
    ],
    ["services/agents/requirements.txt", "fastapi\n"],
    [
      "services/agents/review_router.py",
      'router = APIRouter(prefix="/agents")\n@router.post("/review")\ndef run_review():\n    sql = "SELECT * FROM reviews"\n    return sql\n',
    ],
  ]);

  const analysis = new PolyglotProject("full").analyze(files);
  const report = analyzeRuntimeSeams(analysis.index, files);

  assert.ok(
    report.seams.some(
      (s) =>
        s.kind === "http" &&
        s.fromPath === "apps/web/src/ReviewPage.tsx" &&
        s.toPath === "apps/api/src/routes.ts",
    ),
    "React fetch -> Express route seam detected",
  );
  assert.ok(
    report.seams.some(
      (s) =>
        s.kind === "http" &&
        s.crossLanguage &&
        s.fromPath === "apps/api/src/routes.ts" &&
        s.toPath === "services/agents/review_router.py",
    ),
    "Express -> Python FastAPI cross-language HTTP seam detected",
  );
  assert.ok(
    report.seams.some(
      (s) =>
        s.kind === "ipc" &&
        s.key === "vault:export" &&
        s.fromPath === "apps/desktop/preload.ts" &&
        s.toPath === "apps/desktop/main.ts",
    ),
    "Electron IPC seam detected",
  );
  assert.ok(
    report.seams.some(
      (s) =>
        s.kind === "process" &&
        s.fromPath === "apps/api/src/index.ts" &&
        s.toPath === "apps/api/src/agentWorker.ts",
    ),
    "Worker spawn seam detected",
  );
  assert.ok(
    report.seams.some(
      (s) =>
        s.kind === "database" &&
        s.key === "reviews" &&
        s.crossLanguage &&
        s.fromPath === "services/agents/review_router.py" &&
        s.toPath === "lib/db/schema.ts",
    ),
    "Cross-language shared DB table seam detected",
  );

  // Verify MCP codemap_seams returns structured seams cleanly
  const handle = createMcpHandler(
    () => ({ analysis, diagnostics: () => analysis.diagnostics(), sources: files }),
    { rootDir: process.cwd() },
  );
  const seamRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "codemap_seams", arguments: { kind: "http" } },
    }),
  );
  assert.ok(seamRaw);
  const seamRes = JSON.parse(seamRaw) as {
    result: { structuredContent: { counts: { httpSeams: number; crossLanguageSeams: number } } };
  };
  assert.ok(seamRes.result.structuredContent.counts.httpSeams >= 2);
  assert.ok(seamRes.result.structuredContent.counts.crossLanguageSeams >= 2);
});

test("parseGitChurnAndCoChange detects high-churn hotspots and hidden cross-language co-change coupling", () => {
  const repo = "gitdemo";
  const index: ProjectIndex = {
    schemaVersion: 2,
    scope: "polyglot-project",
    evidence: "static",
    repository: repo,
    config: "tsconfig.json",
    analyzer: "test",
    revision: "rev-git",
    modules: [
      {
        id: moduleId(repo, "apps/api/routes.ts"),
        path: "apps/api/routes.ts",
        config: "tsconfig.json",
        length: 100,
        symbols: [],
        exports: [],
        dependencies: [],
        references: [],
      },
      {
        id: moduleId(repo, "services/agents/schema.py"),
        path: "services/agents/schema.py",
        config: "services/agents/requirements.txt",
        length: 100,
        symbols: [],
        exports: [],
        dependencies: [],
        references: [],
      },
      {
        id: moduleId(repo, "lib/stable.ts"),
        path: "lib/stable.ts",
        config: "tsconfig.json",
        length: 100,
        symbols: [],
        exports: [],
        dependencies: [],
        references: [],
      },
    ],
  };

  const fakeLog = [
    "COMMIT:aaa1",
    "12\t4\tapps/api/routes.ts",
    "8\t2\tservices/agents/schema.py",
    "COMMIT:aaa2",
    "20\t5\tapps/api/routes.ts",
    "14\t1\tservices/agents/schema.py",
    "COMMIT:aaa3",
    "5\t1\tapps/api/routes.ts",
    "9\t3\tservices/agents/schema.py",
    "COMMIT:aaa4",
    "10\t2\tapps/api/routes.ts",
    "6\t2\tservices/agents/schema.py",
    "COMMIT:aaa5",
    "3\t0\tlib/stable.ts",
  ].join("\n");

  const report = parseGitChurnAndCoChange(fakeLog, index);
  assert.equal(report.available, true);
  assert.equal(report.commitsAnalyzed, 5);
  assert.equal(report.hotspots[0]?.path, "apps/api/routes.ts");
  assert.equal(report.hotspots[0]?.commits, 4);
  assert.equal(report.hiddenCouplings.length, 1);
  assert.equal(report.hiddenCouplings[0]?.fileA, "apps/api/routes.ts");
  assert.equal(report.hiddenCouplings[0]?.fileB, "services/agents/schema.py");
  assert.equal(report.hiddenCouplings[0]?.sharedCommits, 4);
  assert.equal(report.hiddenCouplings[0]?.hasStaticImport, false);
});

test("discoverProductCapabilities and MCP codemap_feature_story unify React + Express + FastAPI + DB into one ground-up Review Agent feature", () => {
  const files = new Map<string, string>([
    [
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          jsx: "preserve",
          strict: true,
        },
        include: ["apps/**/*.ts", "apps/**/*.tsx", "lib/**/*.ts"],
      }),
    ],
    [
      "lib/db/reviews_schema.ts",
      'export const reviews = pgTable("reviews", { id: text("id") });\n',
    ],
    [
      "apps/web/src/pages/ReviewPage.tsx",
      `export async function loadReview(id: string) { return fetch(\`/api/reviews/\${id}\`); }\n`,
    ],
    [
      "apps/api/src/routes/review.ts",
      'export function register(router: any, db: any) {\n  router.get("/api/reviews/:id", async () => {\n    await db.select().from(reviews);\n    return fetch("http://localhost:8000/agents/review");\n  });\n}\n',
    ],
    ["services/agents/requirements.txt", "fastapi\n"],
    [
      "services/agents/graphs/review_graph.py",
      'router = APIRouter(prefix="/agents")\n@router.post("/review")\ndef run_review():\n    sql = "SELECT * FROM reviews"\n    return sql\n',
    ],
  ]);

  const analysis = new PolyglotProject("sg").analyze(files);
  const seamReport = analyzeRuntimeSeams(analysis.index, files);
  const caps = discoverProductCapabilities(analysis.index, analysis.intent(), seamReport);
  const reviewCap = caps.find((c) => /review/i.test(c.title));
  assert.ok(reviewCap, "Review Agent product capability must be discovered");
  assert.equal(reviewCap.crossLanguage, true);
  assert.ok(reviewCap.layers.includes("database"));
  assert.ok(reviewCap.layers.includes("agent"));
  assert.ok(reviewCap.layers.includes("api"));
  assert.ok(reviewCap.layers.includes("ui"));
  assert.ok(reviewCap.seamCount >= 2);

  const handle = createMcpHandler(
    () => ({ analysis, diagnostics: () => analysis.diagnostics(), sources: files }),
    { rootDir: process.cwd() },
  );
  const raw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: {
        name: "codemap_feature_story",
        arguments: {
          query: "review",
          title: "Review Agent — Built From Scratch",
          buildFromScratch: true,
        },
      },
    }),
  );
  assert.ok(raw);
  const res = JSON.parse(raw) as {
    result: {
      structuredContent: {
        story: {
          title: string;
          buildFromScratch: boolean;
          layers: string[];
          modules: { path: string; layer: string; buildStep: number }[];
          edges: { kind: string }[];
        };
      };
    };
  };
  const story = res.result.structuredContent.story;
  assert.equal(story.title, "Review Agent — Built From Scratch");
  assert.equal(story.buildFromScratch, true);
  assert.deepEqual(story.layers, ["database", "agent", "api", "ui"]);
  // Ground-up build order: database (#1) before agent, before api, before ui (#4)!
  assert.equal(story.modules[0]?.layer, "database");
  assert.equal(story.modules[story.modules.length - 1]?.layer, "ui");
  assert.ok(story.edges.some((e) => e.kind === "http"));
  assert.ok(story.edges.some((e) => e.kind === "database"));
});

test("MCP codemap_open_workspace switches repositories dynamically and empty overview hints it", () => {
  const emptyAnalysis = new PolyglotProject("empty", undefined, { allowEmpty: true }).analyze(
    new Map(),
  );
  const realFiles = new Map<string, string>([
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
    ["src/index.ts", "export const ok = true;\n"],
  ]);
  const realAnalysis = new PolyglotProject("scholarguard").analyze(realFiles);
  let active = emptyAnalysis;
  let activeSources: ReadonlyMap<string, string> = new Map();
  let activeDir = "/home/user";

  const handle = createMcpHandler(
    () => ({
      analysis: active,
      diagnostics: () => active.diagnostics(),
      sources: activeSources,
      rootDir: activeDir,
    }),
    {
      getRootDir: () => activeDir,
      setWorkspace: (target) => {
        activeDir = target;
        active = realAnalysis;
        activeSources = realFiles;
        return {
          rootDir: target,
          name: "scholarguard",
          source: "local",
          displayTarget: target,
        };
      },
    },
  );

  const emptyOverviewRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "codemap_overview", arguments: {} },
    }),
  );
  assert.ok(emptyOverviewRaw);
  const emptyOverview = JSON.parse(emptyOverviewRaw) as {
    result: { structuredContent: { counts: { modules: number }; hint?: string } };
  };
  assert.equal(emptyOverview.result.structuredContent.counts.modules, 0);
  assert.match(emptyOverview.result.structuredContent.hint ?? "", /codemap_open_workspace/);

  const switchRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "codemap_open_workspace", arguments: { path: "/repos/ScholarGuard" } },
    }),
  );
  assert.ok(switchRaw);
  const switched = JSON.parse(switchRaw) as {
    result: { structuredContent: { switched: boolean; repository: string; modules: number } };
  };
  assert.equal(switched.result.structuredContent.switched, true);
  assert.equal(switched.result.structuredContent.repository, "scholarguard");
  assert.equal(switched.result.structuredContent.modules, 1);
});

test("MCP App serves ui://codemap/atlas.html and powers snapshot, capability, and plain-English logic tools", () => {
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
    [
      "src/review-engine.ts",
      "export function scoreReview(len: number) {\n  if (len <= 0) return 0;\n  return len * 10;\n}\n",
    ],
    [
      "src/review-route.ts",
      'import { scoreReview } from "./review-engine.js";\nexport function handleReview(text: string) { return scoreReview(text.length); }\n',
    ],
  ]);
  const analysis = new PolyglotProject("atlas-demo").analyze(files);
  const handle = createMcpHandler(
    () => ({
      analysis,
      diagnostics: () => analysis.diagnostics(),
      sources: files,
      rootDir: "/repos/atlas-demo",
    }),
    { rootDir: "/repos/atlas-demo" },
  );

  const listRaw = handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/list" }));
  assert.ok(listRaw);
  const listRes = JSON.parse(listRaw) as {
    result: { resources: { uri: string; mimeType: string }[] };
  };
  assert.equal(listRes.result.resources[0]?.uri, "ui://codemap/atlas.html");
  assert.equal(listRes.result.resources[0]?.mimeType, "text/html;profile=mcp-app");

  const readRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "resources/read",
      params: { uri: "ui://codemap/atlas.html" },
    }),
  );
  assert.ok(readRaw);
  const readRes = JSON.parse(readRaw) as {
    result: { contents: { uri: string; mimeType: string; text: string }[] };
  };
  const bundle = readRes.result.contents[0];
  assert.equal(bundle?.uri, "ui://codemap/atlas.html");
  assert.equal(bundle?.mimeType, "text/html;profile=mcp-app");
  assert.ok((bundle?.text.length ?? 0) > 5000, "bundled atlas HTML should be non-trivial");
  assert.ok(Buffer.byteLength(bundle?.text ?? "") < 1024 * 1024, "bundle stays under 1 MiB");
  assert.match(bundle?.text ?? "", /<!DOCTYPE html>/i);
  assert.equal(
    (bundle?.text.match(/<\/script>/gi) ?? []).length,
    1,
    "inline bundle must have exactly one </script> closing tag (no $& expansion corruption)",
  );

  const openRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "codemap_open_atlas", arguments: {} },
    }),
  );
  assert.ok(openRaw);
  const openRes = JSON.parse(openRaw) as {
    result: { structuredContent: { repository: string; moduleCount: number; areas: unknown[] } };
  };
  assert.equal(openRes.result.structuredContent.repository, "atlas-demo");
  assert.equal(openRes.result.structuredContent.moduleCount, 2);
  assert.ok(openRes.result.structuredContent.areas.length >= 1);

  const capRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "codemap_app_capability", arguments: { query: "review" } },
    }),
  );
  assert.ok(capRaw);
  const capRes = JSON.parse(capRaw) as {
    result: { structuredContent: { title: string; modules: unknown[] } };
  };
  assert.ok(capRes.result.structuredContent.modules.length >= 1);

  const logicRaw = handle(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "codemap_app_module_logic",
        arguments: { moduleId: "src/review-engine.ts" },
      },
    }),
  );
  assert.ok(logicRaw);
  const logicRes = JSON.parse(logicRaw) as {
    result: {
      structuredContent: {
        path: string;
        functions: { name: string; nodes: { plainText: string }[] }[];
      };
    };
  };
  assert.equal(logicRes.result.structuredContent.path, "src/review-engine.ts");
  assert.equal(logicRes.result.structuredContent.functions[0]?.name, "scoreReview");
  assert.ok((logicRes.result.structuredContent.functions[0]?.nodes.length ?? 0) >= 2);
  assert.ok(logicRes.result.structuredContent.functions[0]?.nodes[0]?.plainText.length);
});

test("dispatchCanvasDirective authenticates with X-CodeMap, switches live Canvas workspace, and streams large feature-story over SSE", async () => {
  const repoA = mkdtempSync(join(tmpdir(), "codemap-sync-a-"));
  const repoB = mkdtempSync(join(tmpdir(), "codemap-sync-b-"));
  const tsconfig = JSON.stringify({
    compilerOptions: { target: "ES2022", module: "ESNext", strict: true },
    include: ["*.ts"],
  });
  writeFileSync(join(repoA, "tsconfig.json"), tsconfig);
  writeFileSync(join(repoA, "a.ts"), "export const a = 1;\n");
  writeFileSync(join(repoB, "tsconfig.json"), tsconfig);
  writeFileSync(join(repoB, "b.ts"), "export const b = 2;\n");

  const server = startCanvas({ args: [repoA], port: 0, autoOpen: false });
  try {
    await new Promise<void>((resolveReady) => {
      if (server.listening) resolveReady();
      else server.once("listening", () => resolveReady());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");

    const received = new Promise<string>((resolveEvent, rejectEvent) => {
      const timer = setTimeout(
        () => rejectEvent(new Error("Timed out waiting for SSE directive")),
        4000,
      );
      const sseReq = httpRequest(
        {
          hostname: "127.0.0.1",
          port: addr.port,
          path: "/agent/events",
          method: "GET",
          headers: { "Sec-Fetch-Site": "same-origin" },
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          let buf = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            buf += chunk;
            const match = /event: directive\ndata: (.+)\n\n/.exec(buf);
            if (match?.[1]) {
              clearTimeout(timer);
              res.destroy();
              resolveEvent(match[1]);
            }
          });
        },
      );
      sseReq.on("error", () => {});
      sseReq.end();
    });

    await new Promise((r) => setTimeout(r, 80));

    // > 64 KiB payload to verify the enlarged /agent/directive limit works for 48-module stories.
    const largeNarration = "Detailed plain-English narration. ".repeat(2400);
    const story: ProductCapabilityMap = {
      repository: "repo-b",
      revision: "rev-b",
      id: "story:review-agent",
      title: "Review Agent Architecture",
      summary: "End-to-end 5-layer feature story.",
      source: "agent-curated",
      layers: ["database", "core", "agent", "api", "ui"],
      modules: [
        {
          moduleId: "module:repo-b/b.ts",
          path: "b.ts",
          folder: ".",
          layer: "core",
          buildStep: 1,
          roleLabel: "Module",
          narration: largeNarration,
          primarySymbols: ["b"],
          importedFrom: [],
          providesTo: [],
        },
      ],
      edges: [],
      buildFromScratch: true,
    };

    const result = dispatchCanvasDirective(repoB, { kind: "feature-story", story });
    assert.equal(result.delivered, true);

    const rawDirective = await received;
    const parsed = JSON.parse(rawDirective) as {
      kind: string;
      rootDir?: string;
      story?: { title: string };
    };
    assert.equal(parsed.kind, "feature-story");
    assert.equal(parsed.story?.title, "Review Agent Architecture");
    assert.ok(parsed.rootDir);

    // Verify Canvas server also switched active workspace to repoB.
    const wsJson = await new Promise<string>((resolveWs, rejectWs) => {
      const wsReq = httpRequest(
        {
          hostname: "127.0.0.1",
          port: addr.port,
          path: "/workspaces",
          method: "GET",
          headers: { "X-CodeMap": "canvas", "Sec-Fetch-Site": "same-origin" },
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            body += chunk;
          });
          res.on("end", () => resolveWs(body));
        },
      );
      wsReq.on("error", rejectWs);
      wsReq.end();
    });
    const wsState = JSON.parse(wsJson) as { active: { rootDir: string } };
    assert.equal(wsState.active.rootDir.toLowerCase(), repoB.toLowerCase());
  } finally {
    unregisterCanvasSession(repoA);
    unregisterCanvasSession(repoB);
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    rmSync(repoA, { recursive: true, force: true });
    rmSync(repoB, { recursive: true, force: true });
  }
});
