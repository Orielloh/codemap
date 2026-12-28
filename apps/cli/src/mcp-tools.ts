import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AnalysisInputError,
  type ArchitectureBlueprint,
  analyzeRuntimeSeams,
  type BlueprintLink,
  type BlueprintModule,
  type BlueprintRule,
  type BlueprintTemplateId,
  blueprintToBuildSequence,
  buildCapabilityMap,
  buildCustomFeatureStory,
  type CapabilityLayer,
  type CustomFeatureModuleSpec,
  createStarterBlueprint,
  diffArchitectures,
  discoverProductCapabilities,
  explainLogicNode,
  formatBlueprintAgentBrief,
  formatRefactorBrief,
  type MoveProposal,
  type PolyglotProject,
  recommendMoveTargets,
  reconcileBlueprint,
  simulateFolderRefactor,
  TypeScriptProject,
} from "@codemap/typescript-analysis";
import { readWorkspaceBlueprint, writeWorkspaceBlueprint } from "./blueprint-io.js";
import {
  type DirectorStop,
  type DirectorView,
  dispatchCanvasDirective,
} from "./director-bridge.js";
import { listGitDiffRefs, readGitProjectFiles } from "./git-diff.js";
import { analyzeGitOverlays } from "./git-overlays.js";
import { writeWorkspaceBoundaries } from "./policy-io.js";
import type { WorkspaceEntry } from "./workspaces.js";

type Analysis = ReturnType<PolyglotProject["analyze"]>;
type Module = Analysis["index"]["modules"][number];
type Diagnostics = ReturnType<Analysis["diagnostics"]>;

interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: unknown;
}

const protocolVersions = new Set(["2025-03-26", "2024-11-05"]);

const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const blueprintWriteAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const CODEMAP_APP_URI = "ui://codemap/atlas.html";

const sidePaneToolMeta = {
  ui: { resourceUri: CODEMAP_APP_URI },
  "com.google.antigravity/ui": {
    entrypoints: [{ type: "aux_pane", title: "CodeMap", hideFloatingComposer: true }],
  },
} as const;

const atlasEntrypointMeta = {
  ui: { resourceUri: CODEMAP_APP_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "CodeMap Atlas", hideFloatingComposer: true },
      { type: "global", title: "CodeMap Atlas" },
    ],
  },
} as const;

const appOnlyToolMeta = {
  ui: { visibility: ["app"] },
} as const;

function loadAtlasHtml(): string {
  const override = process.env["CODEMAP_APP_HTML"]?.trim();
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    ...(override ? [override] : []),
    join(here, "assets", "mcp-app", "atlas.html"),
    join(here, "..", "dist", "assets", "mcp-app", "atlas.html"),
  ];
  for (const path of candidates) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  throw new AnalysisInputError(
    "Missing CodeMap MCP App bundle (assets/mcp-app/atlas.html). Run `pnpm build` first.",
  );
}

export const mcpTools = [
  {
    name: "codemap_overview",
    description:
      "Return a bounded architectural overview of the indexed TypeScript workspace: revision, counts, directory/package groups, and inter-group dependency counts.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum number of groups to return (default 50).",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_search",
    description:
      "Search indexed modules and symbols by case-insensitive substring. Returns canonical module and symbol IDs for use with other CodeMap tools.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Substring to match against file paths or symbols." },
        kind: {
          type: "string",
          enum: ["all", "module", "symbol"],
          description: "Filter results to modules, symbols, or both (default all).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum number of matches to return (default 30).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_inspect_module",
    description:
      "Inspect one indexed module by relative path or canonical ID: owning tsconfig, symbols, exports, outgoing dependencies (resolved and unresolved), incoming dependents, and diagnostic profile.",
    inputSchema: {
      type: "object",
      properties: {
        module: {
          type: "string",
          description: "Relative file path (e.g. apps/cli/src/index.ts) or canonical module ID.",
        },
      },
      required: ["module"],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_trace",
    description:
      "Run a static functionality trace (forward callees, reverse callers, or both) from a traceable function symbol, with optional backward input slicing.",
    inputSchema: {
      type: "object",
      properties: {
        entry: {
          type: "string",
          description: "Canonical symbol ID (e.g. module:repo/path.ts#fnName).",
        },
        file: {
          type: "string",
          description: "Relative module path (alternative to entry, paired with symbol).",
        },
        symbol: {
          type: "string",
          description: "Symbol name inside file (alternative to entry, paired with file).",
        },
        direction: {
          type: "string",
          enum: ["forward", "reverse", "both"],
          description: "Trace direction (default forward).",
        },
        criterion: {
          type: "string",
          description: "Optional operation ID to compute a backward input slice.",
        },
        maxSteps: {
          type: "integer",
          minimum: 1,
          maximum: 320,
          description: "Maximum trace steps to include in the response (default 120).",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_diagnostics",
    description:
      "Run static architectural diagnostics (boundaries, cycles, cohesion, coupling, structural clones, workflow contributions). Defaults to actionable findings (Required and Review) unless includeInfo is true.",
    inputSchema: {
      type: "object",
      properties: {
        severity: {
          type: "string",
          enum: ["Required", "Review", "Information"],
          description: "Filter findings to one severity level.",
        },
        category: {
          type: "string",
          enum: ["Boundary", "Coupling", "Cohesion", "Redundancy", "Contribution"],
          description: "Filter findings to one category.",
        },
        module: {
          type: "string",
          description: "Filter findings touching a specific module path or canonical ID.",
        },
        includeInfo: {
          type: "boolean",
          description: "Include informational inventory findings (default false).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum findings to return (default 50).",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_impact",
    description:
      "Analyze deterministic reverse impact for a module or symbol: direct importers, transitive reverse dependents, reverse callers (for traceable functions), and affected declared workflows.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Relative module path, canonical module ID, or canonical symbol ID.",
        },
        maxDepth: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "Maximum reverse dependency hops to traverse (default 4).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum dependent modules to return (default 50).",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_feature_map",
    description:
      "Map out an architectural feature by feature name, workflow name, module path, or symbol entry: returns the strict left-to-right cumulative Feature Evolution (foundations -> intermediate modules -> final feature module across folders) plus function call stages when traceable.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Feature or workflow name, file keyword, or function name to map.",
        },
        module: {
          type: "string",
          description:
            "Relative file path or canonical module ID of the culminating feature module.",
        },
        entry: {
          type: "string",
          description: "Exact canonical symbol ID to trace (alternative to module/query).",
        },
        title: {
          type: "string",
          description: "Optional display title for the feature map.",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_diff",
    description:
      "Compare the current workspace architecture against a git base ref (defaults to HEAD when uncommitted edits exist, otherwise HEAD~1): returns added/modified/removed modules, new/removed supply links (highlighting cross-folder boundary crossings), and impacted Platform Features.",
    inputSchema: {
      type: "object",
      properties: {
        base: {
          type: "string",
          description: "Optional git ref (e.g. HEAD, HEAD~1, main, or commit SHA).",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_plan_move",
    description:
      "Read-only folder refactoring simulator: simulate moving one or more files into target folders and return exact before/after folder cohesion deltas, cross-folder edge reduction, exact import rewrites, impacted Platform Features, top auto-ranked destination folder recommendations, and a copy-ready Markdown agent refactoring brief.",
    inputSchema: {
      type: "object",
      properties: {
        module: {
          type: "string",
          description:
            "Single relative file path or canonical module ID to evaluate or move (alternative to moves array).",
        },
        targetFolder: {
          type: "string",
          description:
            "Destination folder path (e.g. packages/air/src or .) when using single module. If omitted, recommends best target folders and simulates the top recommendation.",
        },
        moves: {
          type: "array",
          description:
            "Multi-file move queue: list of { module, targetFolder } moves to simulate together.",
          items: {
            type: "object",
            properties: {
              module: { type: "string" },
              targetFolder: { type: "string" },
            },
            required: ["module", "targetFolder"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_blueprint_read",
    description:
      "Read codemap.blueprint.json from the workspace, compute the ordered build sequence (foundations -> entry points), and reconcile planned modules, supply links, and guardrails against the live indexed codebase.",
    inputSchema: {
      type: "object",
      properties: {
        includeBrief: {
          type: "boolean",
          description: "Include a copy-ready Markdown agent implementation brief (default false).",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_blueprint_upsert",
    description:
      "Collaboratively create or update codemap.blueprint.json for greenfield or brownfield architecture co-design. Accepts either a complete blueprint object OR incremental updates (title, description, template, layers, upsertModules, removeModuleIds, upsertLinks, removeLinks, upsertRules). Validates strictly and writes codemap.blueprint.json so CodeMap's live canvas updates immediately.",
    inputSchema: {
      type: "object",
      properties: {
        blueprint: {
          type: "object",
          description: "Optional complete ArchitectureBlueprint JSON object (schemaVersion: 1).",
        },
        title: { type: "string", description: "Blueprint title." },
        description: { type: "string", description: "High-level architectural intent." },
        template: {
          type: "string",
          enum: ["blank", "fullstack", "cli-engine"],
          description: "Starter template when initializing a brand-new blueprint.",
        },
        layers: {
          type: "array",
          items: { type: "string" },
          description: "Ordered layer names from foundations (left) to entry points (right).",
        },
        upsertModules: {
          type: "array",
          description: "Planned modules to add or update (matched by id).",
          items: { type: "object" },
        },
        removeModuleIds: {
          type: "array",
          items: { type: "string" },
          description: "Module IDs to remove from the blueprint (also prunes incident links).",
        },
        upsertLinks: {
          type: "array",
          description: "Supply links ({ from, to, reason? }) to add or update.",
          items: { type: "object" },
        },
        removeLinks: {
          type: "array",
          description: "Supply links ({ from, to }) to remove.",
          items: { type: "object" },
        },
        upsertRules: {
          type: "array",
          description: "Boundary guardrail rules ({ from, to, reason }) to add or replace.",
          items: { type: "object" },
        },
      },
      additionalProperties: false,
    },
    annotations: blueprintWriteAnnotations,
  },
  {
    name: "codemap_blueprint_verify",
    description:
      "Verify actual workspace code against codemap.blueprint.json: reports completion percentage, planned/partial/implemented modules, missing functions/exports/links, unplanned file drift, boundary guardrail violations, and the exact next recommended module to build.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_focus",
    description:
      "Fly the user's open live CodeMap browser canvas directly to a specific architecture altitude (world, area, folder, module, logic flowchart, feature evolution, git diff, or blueprint) with a live on-canvas narration banner. Use this whenever explaining code or guiding the engineer visually.",
    inputSchema: {
      type: "object",
      properties: {
        view: {
          type: "string",
          enum: ["world", "area", "folder", "module", "logic", "feature", "diff", "blueprint"],
          description: "Target architecture view/altitude on the live canvas.",
        },
        target: {
          type: "string",
          description:
            "File path, canonical module ID, area/package key, folder path, symbol ID, or feature query to spotlight.",
        },
        functionName: {
          type: "string",
          description: "Optional function name inside the target file when view is logic.",
        },
        title: {
          type: "string",
          description: "Short headline shown in the live on-canvas Agent banner.",
        },
        narration: {
          type: "string",
          description: "Concise plain-English explanation shown while spotlighting the target.",
        },
        plainEnglish: {
          type: "boolean",
          description: "Enable Plain-English mode on function logic flowcharts (default true).",
        },
      },
      required: ["view"],
      additionalProperties: false,
    },
    annotations: blueprintWriteAnnotations,
    _meta: sidePaneToolMeta,
  },
  {
    name: "codemap_tour",
    description:
      "Push a complete interactive multi-step guided architectural tour onto the user's live CodeMap canvas. The user gets Prev/Next/Auto-Play controls and the canvas flies smoothly from World Map -> Areas -> Folders -> Files -> Plain-English Function Logic Flowcharts as they step through.",
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Tour title (e.g. 'Billing Checkout Architecture Tour').",
        },
        summary: {
          type: "string",
          description: "Optional 1-line summary of what this tour covers.",
        },
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          description: "Ordered tour stops from big picture down to file internals and logic.",
          items: {
            type: "object",
            properties: {
              view: {
                type: "string",
                enum: [
                  "world",
                  "area",
                  "folder",
                  "module",
                  "logic",
                  "feature",
                  "diff",
                  "blueprint",
                ],
              },
              target: { type: "string" },
              functionName: { type: "string" },
              title: { type: "string" },
              narration: { type: "string" },
              plainEnglish: { type: "boolean" },
            },
            required: ["view", "title", "narration"],
            additionalProperties: false,
          },
        },
      },
      required: ["title", "steps"],
      additionalProperties: false,
    },
    annotations: blueprintWriteAnnotations,
    _meta: sidePaneToolMeta,
  },
  {
    name: "codemap_seams",
    description:
      "Discover non-import runtime architecture seams across the workspace: HTTP/API calls matched to Express/FastAPI/Next.js/Go/Rust route handlers, Electron IPC channels, child-process/Worker spawns, and shared Drizzle/SQLAlchemy database table coupling across services and languages.",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["all", "http", "ipc", "process", "database"],
          description: "Optional seam category filter (default all).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum seams to return (default 80).",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_hotspots",
    description:
      "Analyze local Git commit history to find high-churn architectural hotspots (weighted by change frequency + fan-in blast radius) and hidden co-change coupling (files that repeatedly change together across commits without any direct static import).",
    inputSchema: {
      type: "object",
      properties: {
        commits: {
          type: "integer",
          minimum: 10,
          maximum: 500,
          description: "Number of recent git commits to analyze (default 200).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum hotspots and co-change pairs to return (default 30).",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
  },
  {
    name: "codemap_feature_story",
    description:
      "Isolate a complete cross-service Product Feature (e.g. 'Review Agent' spanning Database Schema -> Core Logic -> AI Agent -> Express API -> React UI) and push it live to the user's open CodeMap canvas with a 'Build from scratch' stepper, dashed HTTP/IPC/DB runtime seams, and click-to-zoom Plain-English logic flowcharts.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Product feature name or domain term to auto-cluster across layers (e.g. 'review', 'billing', 'document').",
        },
        title: {
          type: "string",
          description: "Display title for this Product Feature (e.g. 'Review Agent Architecture').",
        },
        summary: {
          type: "string",
          description: "Concise plain-English explanation of what this feature accomplishes.",
        },
        buildFromScratch: {
          type: "boolean",
          description:
            "Start in step-by-step 'Build from scratch' ground-up mode (Step 1: DB -> Agent -> API -> UI). Default true.",
        },
        modules: {
          type: "array",
          maxItems: 48,
          description:
            "Optional curated list of verified files in this feature with custom plain-English narration per step.",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Relative file path or canonical module ID." },
              layer: {
                type: "string",
                enum: ["database", "core", "agent", "api", "ui"],
                description: "Optional explicit vertical-slice layer override.",
              },
              narration: {
                type: "string",
                description: "Plain-English explanation of this module's role in the feature.",
              },
            },
            required: ["path"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    annotations: blueprintWriteAnnotations,
    _meta: sidePaneToolMeta,
  },
  {
    name: "codemap_open_workspace",
    description:
      "Switch the running CodeMap MCP server to any local repository directory (or monorepo subfolder / GitHub URL) immediately without editing mcp_config.json or restarting MCP. Always call this if codemap_overview reports 0 modules or the wrong repository.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "Absolute or relative local repository folder path (e.g. C:/Users/you/Projects/MyApp) or public GitHub URL.",
        },
        config: {
          type: "string",
          description: "Optional relative tsconfig.json path inside the repository.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: blueprintWriteAnnotations,
  },
  {
    name: "codemap_open_atlas",
    description:
      "Open CodeMap's interactive 4-mode spatial Atlas directly in the Side Pane (or full-page sidebar) showing the System Map, Product Capabilities, Cross-Service Feature Builder, and Plain-English Logic Flowcharts.",
    inputSchema: {
      type: "object",
      properties: {
        feature: {
          type: "string",
          description:
            "Optional Product Feature name to open immediately in Build-From-Scratch mode.",
        },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
    _meta: atlasEntrypointMeta,
  },
  {
    name: "codemap_app_snapshot",
    description:
      "Internal MCP App data loader returning bounded System Map areas, edges, and Product Capabilities.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
    _meta: appOnlyToolMeta,
  },
  {
    name: "codemap_app_capability",
    description:
      "Internal MCP App data loader returning a cross-service ProductCapabilityMap by id or query.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        query: { type: "string" },
      },
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
    _meta: appOnlyToolMeta,
  },
  {
    name: "codemap_app_module_logic",
    description:
      "Internal MCP App data loader returning Level 4 Plain-English function logic flowcharts for one module.",
    inputSchema: {
      type: "object",
      properties: {
        moduleId: { type: "string" },
      },
      required: ["moduleId"],
      additionalProperties: false,
    },
    annotations: readOnlyAnnotations,
    _meta: appOnlyToolMeta,
  },
  {
    name: "codemap_app_rpc",
    description:
      "Internal MCP App RPC bridge powering the unified CodeMap canvas inside the host side pane.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        params: { type: "object", additionalProperties: { type: "string" } },
        method: { type: "string", enum: ["GET", "POST"] },
        body: {},
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: blueprintWriteAnnotations,
    _meta: appOnlyToolMeta,
  },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readInteger(
  args: Record<string, unknown>,
  key: string,
  fallback: number,
  min: number,
  max: number,
) {
  const value = args[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new AnalysisInputError(`Expected ${key} to be an integer between ${min} and ${max}.`);
  }
  return value;
}

function readOptionalString(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new AnalysisInputError(`Expected ${key} to be a string.`);
  return value;
}

function readRequiredString(args: Record<string, unknown>, key: string) {
  const value = readOptionalString(args, key);
  if (value === undefined) throw new AnalysisInputError(`Missing required argument: ${key}.`);
  return value;
}

function groupKey(module: Module) {
  const dir = module.config.slice(0, Math.max(0, module.config.lastIndexOf("/")));
  return dir || (module.path.includes("/") ? (module.path.split("/")[0] ?? ".") : ".");
}

function findModule(modules: readonly Module[], ref: string) {
  return modules.find((m) => m.id === ref || m.path === ref);
}

const directorViews = new Set<DirectorView>([
  "world",
  "area",
  "folder",
  "module",
  "logic",
  "feature",
  "diff",
  "blueprint",
]);

function resolveDirectorStop(analysis: Analysis, args: Record<string, unknown>): DirectorStop {
  const rawView = readRequiredString(args, "view").trim() as DirectorView;
  if (!directorViews.has(rawView)) {
    throw new AnalysisInputError(
      "Expected view to be one of world, area, folder, module, logic, feature, diff, blueprint.",
    );
  }
  const target = readOptionalString(args, "target")?.trim();
  const functionName = readOptionalString(args, "functionName")?.trim();
  const title = readOptionalString(args, "title")?.trim() || `Focus: ${target || rawView}`;
  const narration = readOptionalString(args, "narration")?.trim() || "";
  const plainEnglish = typeof args["plainEnglish"] === "boolean" ? args["plainEnglish"] : true;

  const modules = analysis.index.modules;
  let matchedModule: Module | undefined;
  let groupKeyMatch: string | undefined;
  let symbolIdMatch: string | undefined;

  if (target) {
    if (target.includes("#")) {
      const modId = moduleOfSymbol(target);
      matchedModule = modules.find((m) => m.id === modId);
      if (matchedModule?.symbols.some((s) => s.id === target)) {
        symbolIdMatch = target;
      }
    }
    if (!matchedModule) {
      const lower = target.toLowerCase();
      matchedModule =
        findModule(modules, target) ??
        modules.find((m) => m.path.toLowerCase() === lower) ??
        modules.find((m) => m.path.toLowerCase().endsWith(`/${lower}`)) ??
        modules.find((m) => m.path.toLowerCase().includes(lower));
    }
    if (!matchedModule) {
      const lower = target.toLowerCase();
      const groupKeys = [...new Set(modules.map(groupKey))];
      groupKeyMatch =
        groupKeys.find((g) => g.toLowerCase() === lower) ??
        groupKeys.find((g) => g.toLowerCase().endsWith(`/${lower}`)) ??
        groupKeys.find((g) => g.toLowerCase().includes(lower));
    } else {
      groupKeyMatch = groupKey(matchedModule);
    }
  }

  if (matchedModule && functionName && !symbolIdMatch) {
    const fnLower = functionName.toLowerCase();
    const sym =
      matchedModule.symbols.find((s) => s.name === functionName) ??
      matchedModule.symbols.find((s) => s.name.toLowerCase() === fnLower) ??
      matchedModule.symbols.find((s) => s.name.toLowerCase().includes(fnLower));
    if (sym) symbolIdMatch = sym.id;
  }

  if (rawView === "logic" && matchedModule && !symbolIdMatch) {
    const firstFn = matchedModule.symbols.find((s) =>
      s.declarations.some((d) => d.kind === "function"),
    );
    if (firstFn) symbolIdMatch = firstFn.id;
  }

  return {
    view: rawView,
    title,
    narration,
    ...(target ? { target } : {}),
    ...(groupKeyMatch ? { groupKey: groupKeyMatch } : {}),
    ...(matchedModule ? { moduleId: matchedModule.id } : {}),
    ...(symbolIdMatch ? { symbolId: symbolIdMatch } : {}),
    ...(rawView === "feature" && target ? { featureQuery: target } : {}),
    plainEnglish,
  };
}

function moduleOfSymbol(symbolId: string) {
  const hash = symbolId.indexOf("#");
  return hash >= 0 ? symbolId.slice(0, hash) : undefined;
}

function unresolvedKind(specifier: string): "node-builtin" | "missing-local" | "external-package" {
  if (specifier.startsWith("node:")) return "node-builtin";
  if (specifier.startsWith("./") || specifier.startsWith("../")) return "missing-local";
  return "external-package";
}

function packageRoot(specifier: string) {
  if (specifier.startsWith("node:")) return specifier;
  if (specifier.startsWith("@")) return specifier.split("/").slice(0, 2).join("/");
  return specifier.split("/")[0] ?? specifier;
}

function handleOverview(
  analysis: Analysis,
  args: Record<string, unknown>,
  sources?: ReadonlyMap<string, string>,
  rootDir?: string,
) {
  const limit = readInteger(args, "limit", 50, 1, 200);
  const { index } = analysis;
  const arch = analysis.intent();
  const folderReport = analysis.folders();
  const catalog = analysis.featureCatalog();
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const groups = new Map<
    string,
    { group: string; config: string; modules: number; symbols: number }
  >();
  const edges = new Map<string, { from: string; to: string; declarations: number }>();
  const externalPackages = new Map<string, number>();
  let totalSymbols = 0;
  let totalDependencies = 0;
  let totalUnresolved = 0;
  let missingLocal = 0;

  for (const mod of index.modules) {
    const key = groupKey(mod);
    const entry = groups.get(key) ?? { group: key, config: mod.config, modules: 0, symbols: 0 };
    entry.modules++;
    entry.symbols += mod.symbols.length;
    groups.set(key, entry);
    totalSymbols += mod.symbols.length;
    for (const dep of mod.dependencies) {
      totalDependencies++;
      if (!dep.target) {
        totalUnresolved++;
        const kind = unresolvedKind(dep.specifier);
        if (kind === "missing-local") missingLocal++;
        else {
          const pkg = packageRoot(dep.specifier);
          externalPackages.set(pkg, (externalPackages.get(pkg) ?? 0) + 1);
        }
        continue;
      }
      const target = byId.get(dep.target);
      if (!target) continue;
      const to = groupKey(target);
      if (to === key) continue;
      const pair = `${key}\0${to}`;
      const edge = edges.get(pair) ?? { from: key, to, declarations: 0 };
      edge.declarations++;
      edges.set(pair, edge);
    }
  }

  const allGroups = [...groups.values()].sort((a, b) => a.group.localeCompare(b.group));
  const shownGroups = allGroups.slice(0, limit);
  const visible = new Set(shownGroups.map((g) => g.group));
  const allEdges = [...edges.values()]
    .filter((e) => visible.has(e.from) && visible.has(e.to))
    .sort((a, b) => b.declarations - a.declarations || a.from.localeCompare(b.from));
  const externals = [...externalPackages.entries()]
    .map(([specifier, declarations]) => ({ specifier, declarations }))
    .sort((a, b) => b.declarations - a.declarations || a.specifier.localeCompare(b.specifier));

  return {
    repository: index.repository,
    ...(rootDir ? { rootDir } : {}),
    config: index.config,
    revision: index.revision,
    analyzer: index.analyzer,
    evidence: index.evidence,
    ...(index.modules.length === 0
      ? {
          hint: `0 source modules found in "${rootDir ?? process.cwd()}". Call codemap_open_workspace({ path: "<path-to-repository>" }) to switch CodeMap MCP to your active repository immediately without restarting.`,
        }
      : {}),
    counts: {
      modules: index.modules.length,
      symbols: totalSymbols,
      traceableFunctions: analysis.functions.length,
      dependencies: totalDependencies,
      unresolved: totalUnresolved,
      missingLocal,
      externalPackages: externals.length,
      groups: allGroups.length,
    },
    groups: shownGroups.map((g) => {
      const info = arch.groups[g.group];
      return {
        ...g,
        role: info?.roleLabel ?? "Module",
        mainModule: info?.mainModulePath ?? null,
        summary: info?.summary ?? "",
      };
    }),
    folders: folderReport.folderOrder.slice(0, limit).map((path) => {
      const f = folderReport.folders[path];
      return {
        path,
        parent: f?.parent ?? null,
        archetype: f?.archetype ?? "domain",
        modules: f?.modules.length ?? 0,
        internalLinks: f?.internalLinks ?? 0,
        incomingLinks: f?.incomingLinks ?? 0,
        outgoingLinks: f?.outgoingLinks ?? 0,
        cohesion: f?.cohesion ?? null,
        cohesionGrade: f?.cohesionGrade ?? "isolated",
        clusters: f?.clusters ?? 0,
        misplacedCount: f?.misplaced.length ?? 0,
        ...(f?.subclusters.length
          ? { subclusters: f.subclusters.map((s) => ({ prefix: s.prefix, count: s.count })) }
          : {}),
      };
    }),
    misplacedModules: folderReport.misplaced.slice(0, 30),
    productCapabilities: discoverProductCapabilities(
      index,
      arch,
      sources ? analyzeRuntimeSeams(index, sources) : undefined,
    )
      .slice(0, 20)
      .map((c) => ({
        id: c.id,
        title: c.title,
        layers: c.layers,
        moduleCount: c.moduleCount,
        seamCount: c.seamCount,
        crossLanguage: c.crossLanguage,
        summary: c.summary,
      })),
    platformFeatures: catalog.features.slice(0, limit).map((f) => ({
      title: f.title,
      category: f.category,
      filePath: f.filePath,
      folder: f.folder,
      upstreamCount: f.upstreamCount,
      folderCount: f.folderCount,
      summary: f.summary,
    })),
    interGroupDependencies: allEdges.slice(0, 200),
    externalPackages: externals.slice(0, 50),
    truncated:
      allGroups.length > shownGroups.length || allEdges.length > 200 || externals.length > 50,
  };
}

function handleSearch(analysis: Analysis, args: Record<string, unknown>) {
  const rawQuery = readRequiredString(args, "query").trim();
  const kind = readOptionalString(args, "kind") ?? "all";
  if (kind !== "all" && kind !== "module" && kind !== "symbol") {
    throw new AnalysisInputError("Expected kind to be all, module, or symbol.");
  }
  const limit = readInteger(args, "limit", 30, 1, 100);
  const term = rawQuery.toLowerCase();
  const traceable = new Set(analysis.functions);
  const matches: (
    | { kind: "module"; id: string; path: string; config: string; symbolCount: number }
    | {
        kind: "symbol";
        id: string;
        name: string;
        path: string;
        traceable: boolean;
        declarations: readonly { kind: string; start: number; end: number }[];
      }
  )[] = [];
  let totalMatches = 0;

  for (const mod of analysis.index.modules) {
    if ((kind === "all" || kind === "module") && mod.path.toLowerCase().includes(term)) {
      totalMatches++;
      if (matches.length < limit) {
        matches.push({
          kind: "module",
          id: mod.id,
          path: mod.path,
          config: mod.config,
          symbolCount: mod.symbols.length,
        });
      }
    }
    if (kind === "all" || kind === "symbol") {
      for (const sym of mod.symbols) {
        if (!sym.name.toLowerCase().includes(term)) continue;
        totalMatches++;
        if (matches.length < limit) {
          matches.push({
            kind: "symbol",
            id: sym.id,
            name: sym.name,
            path: mod.path,
            traceable: traceable.has(sym.id),
            declarations: sym.declarations.map((d) => ({
              kind: d.kind,
              start: d.range.start,
              end: d.range.end,
            })),
          });
        }
      }
    }
  }

  return {
    repository: analysis.index.repository,
    revision: analysis.index.revision,
    evidence: analysis.index.evidence,
    query: rawQuery,
    totalMatches,
    truncated: totalMatches > matches.length,
    matches,
  };
}

function handleInspectModule(
  analysis: Analysis,
  diagnostics: () => Diagnostics,
  args: Record<string, unknown>,
) {
  const ref = readRequiredString(args, "module");
  const { index } = analysis;
  const mod = findModule(index.modules, ref);
  if (!mod) throw new AnalysisInputError(`Module not found in index: ${ref}`);
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const traceable = new Set(analysis.functions);

  const incoming: {
    from: string;
    fromId: string;
    kind: string;
    specifier: string;
    typeOnly: boolean;
  }[] = [];
  for (const other of index.modules) {
    for (const dep of other.dependencies) {
      if (dep.target === mod.id) {
        incoming.push({
          from: other.path,
          fromId: other.id,
          kind: dep.kind,
          specifier: dep.specifier,
          typeOnly: dep.typeOnly,
        });
      }
    }
  }

  const profile = diagnostics().profiles.find((p) => p.module === mod.id) ?? null;
  const arch = analysis.intent();
  const folderReport = analysis.folders();
  const intent = arch.modules[mod.id] ?? null;
  const placement = folderReport.misplacedByModule[mod.id] ?? null;
  return {
    repository: index.repository,
    revision: index.revision,
    analyzer: index.analyzer,
    evidence: index.evidence,
    module: { id: mod.id, path: mod.path, config: mod.config, length: mod.length },
    intent,
    placement,
    profile,
    symbols: mod.symbols.map((s) => ({
      id: s.id,
      name: s.name,
      traceable: traceable.has(s.id),
      declarations: s.declarations,
    })),
    exports: mod.exports,
    outgoing: mod.dependencies.map((d) => ({
      id: d.id,
      kind: d.kind,
      typeOnly: d.typeOnly,
      specifier: d.specifier,
      target: d.target ? (byId.get(d.target)?.path ?? d.target) : null,
      targetId: d.target,
      unresolvedKind: d.target ? null : unresolvedKind(d.specifier),
      bindings: d.bindings.map((b) => ({ name: b.name, typeOnly: b.typeOnly, target: b.target })),
      range: d.range,
    })),
    incoming,
  };
}

function handleTrace(analysis: Analysis, args: Record<string, unknown>) {
  let entry = readOptionalString(args, "entry");
  const file = readOptionalString(args, "file");
  const symbolName = readOptionalString(args, "symbol");
  const direction = readOptionalString(args, "direction") ?? "forward";
  const criterion = readOptionalString(args, "criterion");
  const maxSteps = readInteger(args, "maxSteps", 120, 1, 320);

  if (direction !== "forward" && direction !== "reverse" && direction !== "both") {
    throw new AnalysisInputError("Expected direction to be forward, reverse, or both.");
  }
  if (!entry) {
    if (!file || !symbolName) {
      throw new AnalysisInputError(
        "Provide either entry (canonical symbol ID) or both file and symbol.",
      );
    }
    const mod = findModule(analysis.index.modules, file);
    if (!mod) throw new AnalysisInputError(`Module not found in index: ${file}`);
    const match = mod.symbols.find((s) => s.name === symbolName);
    if (!match) throw new AnalysisInputError(`Symbol ${symbolName} not found in ${mod.path}.`);
    entry = match.id;
  }

  const trace = analysis.trace({
    entry,
    direction,
    ...(criterion !== undefined ? { criterion } : {}),
  });
  const included = trace.slice ? new Set(trace.slice) : undefined;
  const activeSteps = included ? trace.steps.filter((s) => included.has(s.id)) : trace.steps;
  const byId = new Map(analysis.index.modules.map((m) => [m.id, m]));
  const modules = new Set<string>();
  const symbols = new Set<string>();
  const callEdgeMap = new Map<string, { from: string; to: string; sites: number }>();
  const gaps: { id: string; symbol: string; kind: "unresolved" | "boundary"; label: string }[] = [];

  for (const step of activeSteps) {
    symbols.add(step.symbol);
    const modId = moduleOfSymbol(step.symbol);
    if (modId) modules.add(byId.get(modId)?.path ?? modId);
    if (step.kind === "call") {
      symbols.add(step.target);
      const targetMod = moduleOfSymbol(step.target);
      if (targetMod) modules.add(byId.get(targetMod)?.path ?? targetMod);
      const pair = `${step.symbol}\0${step.target}`;
      const edge = callEdgeMap.get(pair) ?? { from: step.symbol, to: step.target, sites: 0 };
      edge.sites++;
      callEdgeMap.set(pair, edge);
    }
    if (step.kind === "unresolved" || step.kind === "boundary") {
      gaps.push({ id: step.id, symbol: step.symbol, kind: step.kind, label: step.label });
    }
  }

  return {
    repository: trace.repository,
    revision: trace.revision,
    analyzer: trace.analyzer,
    evidence: trace.evidence,
    entry: trace.entry,
    direction: trace.direction,
    truncated: trace.truncated || activeSteps.length > maxSteps,
    traceTruncated: trace.truncated,
    totalSteps: activeSteps.length,
    sliced: trace.slice !== null,
    participants: { modules: [...modules], symbols: [...symbols] },
    callEdges: [...callEdgeMap.values()],
    gaps: gaps.slice(0, 50),
    steps: activeSteps.slice(0, maxSteps),
  };
}

function handleDiagnostics(
  analysis: Analysis,
  diagnostics: () => Diagnostics,
  args: Record<string, unknown>,
) {
  const report = diagnostics();
  const severity = readOptionalString(args, "severity");
  const category = readOptionalString(args, "category");
  const moduleRef = readOptionalString(args, "module");
  const includeInfo = args["includeInfo"] === true || severity === "Information";
  const limit = readInteger(args, "limit", 50, 1, 200);

  if (severity && !["Required", "Review", "Information"].includes(severity)) {
    throw new AnalysisInputError("Expected severity to be Required, Review, or Information.");
  }
  if (
    category &&
    !["Boundary", "Coupling", "Cohesion", "Redundancy", "Contribution"].includes(category)
  ) {
    throw new AnalysisInputError(
      "Expected category to be Boundary, Coupling, Cohesion, Redundancy, or Contribution.",
    );
  }

  let targetModuleId: string | undefined;
  if (moduleRef) {
    const mod = findModule(analysis.index.modules, moduleRef);
    if (!mod) throw new AnalysisInputError(`Module not found in index: ${moduleRef}`);
    targetModuleId = mod.id;
  }

  const byId = new Map(analysis.index.modules.map((m) => [m.id, m.path]));
  const counts = { Required: 0, Review: 0, Information: 0 };
  for (const finding of report.findings) {
    const rule = report.rules[finding.rule];
    counts[rule.severity]++;
  }

  const filtered = report.findings.filter((finding) => {
    const rule = report.rules[finding.rule];
    if (!includeInfo && rule.severity === "Information") return false;
    if (severity && rule.severity !== severity) return false;
    if (category && rule.category !== category) return false;
    if (targetModuleId && !finding.modules.includes(targetModuleId)) return false;
    return true;
  });

  const order = { Required: 0, Review: 1, Information: 2 };
  filtered.sort(
    (a, b) => order[report.rules[a.rule].severity] - order[report.rules[b.rule].severity],
  );

  return {
    repository: report.repository,
    revision: report.revision,
    analyzer: report.analyzer,
    evidence: "static",
    summary: {
      totalFindings: report.findings.length,
      bySeverity: counts,
      matchedFindings: filtered.length,
      truncated: filtered.length > limit,
    },
    boundaries: report.boundaries,
    workflows: report.workflows.map(({ name, entry, gaps, truncated, symbols }) => ({
      name,
      entry,
      gaps,
      truncated,
      symbolCount: symbols.length,
    })),
    findings: filtered.slice(0, limit).map((finding) => {
      const rule = report.rules[finding.rule];
      return {
        rule: finding.rule,
        category: rule.category,
        severity: rule.severity,
        confidence: rule.confidence,
        evidence: rule.evidence,
        title: finding.title,
        detail: finding.detail,
        modules: finding.modules.map((id) => byId.get(id) ?? id),
        symbols: finding.symbols,
        links: finding.links,
      };
    }),
  };
}

function handleImpact(
  analysis: Analysis,
  diagnostics: () => Diagnostics,
  args: Record<string, unknown>,
) {
  const target = readRequiredString(args, "target");
  const maxDepth = readInteger(args, "maxDepth", 4, 1, 10);
  const limit = readInteger(args, "limit", 50, 1, 200);
  const { index } = analysis;
  const byId = new Map(index.modules.map((m) => [m.id, m]));

  const symbolModId = moduleOfSymbol(target);
  const mod = findModule(index.modules, symbolModId ?? target);
  if (!mod) throw new AnalysisInputError(`Target not found in index: ${target}`);
  const isSymbol = symbolModId !== undefined;
  if (isSymbol && !mod.symbols.some((s) => s.id === target)) {
    throw new AnalysisInputError(`Symbol not found in index: ${target}`);
  }

  const incoming = new Map<string, Set<string>>();
  for (const file of index.modules) {
    for (const dep of file.dependencies) {
      if (!dep.target || dep.target === file.id) continue;
      const callers = incoming.get(dep.target) ?? new Set<string>();
      callers.add(file.id);
      incoming.set(dep.target, callers);
    }
  }

  const visited = new Map<string, number>([[mod.id, 0]]);
  const queue: string[] = [mod.id];
  const dependents: { id: string; path: string; depth: number }[] = [];
  let truncated = false;

  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    if (!current) continue;
    const depth = visited.get(current) ?? 0;
    if (depth >= maxDepth) {
      if ((incoming.get(current)?.size ?? 0) > 0) truncated = true;
      continue;
    }
    for (const parent of incoming.get(current) ?? []) {
      if (visited.has(parent)) continue;
      visited.set(parent, depth + 1);
      if (dependents.length >= limit) {
        truncated = true;
        break;
      }
      dependents.push({ id: parent, path: byId.get(parent)?.path ?? parent, depth: depth + 1 });
      queue.push(parent);
    }
    if (dependents.length >= limit) break;
  }

  let reverseCallers: { symbols: string[]; truncated: boolean } | null = null;
  if (isSymbol && analysis.functions.includes(target)) {
    const trace = analysis.trace({ entry: target, direction: "reverse" });
    const callerSymbols = [...new Set(trace.steps.map((s) => s.symbol))].filter(
      (id) => id !== target,
    );
    reverseCallers = { symbols: callerSymbols, truncated: trace.truncated };
  }

  const report = diagnostics();
  const impactedSet = new Set([mod.id, ...dependents.map((d) => d.id)]);
  const affectedWorkflows = [
    ...new Set(
      report.profiles.filter((p) => impactedSet.has(p.module)).flatMap((p) => p.workflows),
    ),
  ];

  return {
    repository: index.repository,
    revision: index.revision,
    analyzer: index.analyzer,
    evidence: index.evidence,
    target: {
      kind: isSymbol ? "symbol" : "module",
      id: isSymbol ? target : mod.id,
      path: mod.path,
    },
    directImporters: dependents.filter((d) => d.depth === 1).map((d) => d.path),
    transitiveDependents: dependents,
    truncated,
    reverseCallers,
    affectedWorkflows,
  };
}

function buildAppSnapshot(
  analysis: Analysis,
  sources: ReadonlyMap<string, string> | undefined,
  rootDir: string,
) {
  const { index } = analysis;
  const arch = analysis.intent();
  const byId = new Map(index.modules.map((m) => [m.id, m]));
  const grouped = new Map<string, Module[]>();
  const edgeMap = new Map<string, { from: string; to: string; declarations: number }>();

  for (const mod of index.modules) {
    const key = groupKey(mod);
    const list = grouped.get(key) ?? [];
    list.push(mod);
    grouped.set(key, list);
    for (const dep of mod.dependencies) {
      if (!dep.target) continue;
      const target = byId.get(dep.target);
      if (!target) continue;
      const to = groupKey(target);
      if (to === key) continue;
      const pair = `${key}\0${to}`;
      const edge = edgeMap.get(pair) ?? { from: key, to, declarations: 0 };
      edge.declarations++;
      edgeMap.set(pair, edge);
    }
  }

  const areas = [...grouped.entries()]
    .map(([group, mods]) => {
      const info = arch.groups[group];
      const sortedMods = [...mods]
        .sort((a, b) => {
          const impA = arch.modules[a.id]?.importance ?? 0;
          const impB = arch.modules[b.id]?.importance ?? 0;
          return impB - impA || a.path.localeCompare(b.path);
        })
        .slice(0, 12)
        .map((m) => {
          const mi = arch.modules[m.id];
          return {
            id: m.id,
            path: m.path,
            role: mi?.roleLabel ?? "Module",
            intent: mi?.intent ?? "",
          };
        });
      return {
        group,
        name: info?.name ?? group,
        role: info?.roleLabel ?? "Module",
        mainModule: info?.mainModulePath ?? null,
        summary: info?.summary ?? "",
        moduleCount: mods.length,
        modules: sortedMods,
      };
    })
    .sort((a, b) => b.moduleCount - a.moduleCount || a.group.localeCompare(b.group))
    .slice(0, 40);

  const visible = new Set(areas.map((a) => a.group));
  const edges = [...edgeMap.values()]
    .filter((e) => visible.has(e.from) && visible.has(e.to))
    .sort((a, b) => b.declarations - a.declarations || a.from.localeCompare(b.from))
    .slice(0, 120);

  const seams = sources ? analyzeRuntimeSeams(index, sources) : undefined;
  const capabilities = discoverProductCapabilities(index, arch, seams)
    .slice(0, 20)
    .map((c) => ({
      id: c.id,
      title: c.title,
      summary: c.summary,
      layers: c.layers,
      moduleCount: c.moduleCount,
      seamCount: c.seamCount,
    }));

  return {
    repository: index.repository,
    rootDir,
    moduleCount: index.modules.length,
    areas,
    edges,
    capabilities,
  };
}

function rpcResult(id: string | number | null, result: unknown) {
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

function rpcError(id: string | number | null, code: number, message: string) {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

export function createMcpHandler(
  load: () => {
    analysis: Analysis;
    diagnostics: () => Diagnostics;
    sources?: ReadonlyMap<string, string>;
    rootDir?: string;
  },
  options?: {
    readonly rootDir?: string;
    readonly getRootDir?: () => string;
    readonly setWorkspace?: (target: string, config?: string) => WorkspaceEntry;
  },
) {
  const resolveRootDir = () => options?.getRootDir?.() ?? options?.rootDir ?? process.cwd();
  return function handleMessage(raw: string): string | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return rpcError(null, -32700, "Parse error");
    }
    if (!isRecord(parsed) || parsed["jsonrpc"] !== "2.0" || typeof parsed["method"] !== "string") {
      return rpcError(null, -32600, "Invalid Request");
    }
    const request: JsonRpcRequest = {
      jsonrpc: "2.0",
      method: parsed["method"],
      ...("id" in parsed &&
      (typeof parsed["id"] === "string" ||
        typeof parsed["id"] === "number" ||
        parsed["id"] === null)
        ? { id: parsed["id"] }
        : {}),
      ...("params" in parsed ? { params: parsed["params"] } : {}),
    };
    const isNotification = !("id" in parsed);
    const id = request.id ?? null;

    if (
      request.method === "notifications/initialized" ||
      request.method === "notifications/cancelled"
    ) {
      return null;
    }
    if (request.method === "initialize") {
      const requested = isRecord(request.params) ? request.params["protocolVersion"] : undefined;
      const protocolVersion =
        typeof requested === "string" && protocolVersions.has(requested) ? requested : "2025-03-26";
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "codemap", version: "0.1.5" },
      });
    }
    if (request.method === "ping") {
      return isNotification ? null : rpcResult(id, {});
    }
    if (request.method === "resources/list") {
      return rpcResult(id, {
        resources: [
          {
            uri: CODEMAP_APP_URI,
            name: "CodeMap Atlas",
            description:
              "Interactive spatial architecture atlas (System Map, Cross-Service Feature Builder, Plain-English Logic Flowcharts, and Guided Tour) rendered directly inside the host side pane.",
            mimeType: "text/html;profile=mcp-app",
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      });
    }
    if (request.method === "resources/read") {
      if (!isRecord(request.params) || typeof request.params["uri"] !== "string") {
        return rpcError(id, -32602, "Expected resource uri.");
      }
      const uri = request.params["uri"];
      if (uri !== CODEMAP_APP_URI) {
        return rpcError(id, -32602, `Unknown resource: ${uri}`);
      }
      try {
        const html = loadAtlasHtml();
        return rpcResult(id, {
          contents: [
            {
              uri: CODEMAP_APP_URI,
              mimeType: "text/html;profile=mcp-app",
              text: html,
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to load CodeMap MCP App bundle.";
        return rpcError(id, -32603, message);
      }
    }
    if (request.method === "tools/list") {
      return rpcResult(id, { tools: mcpTools });
    }
    if (request.method === "tools/call") {
      if (!isRecord(request.params) || typeof request.params["name"] !== "string") {
        return rpcError(id, -32602, "Expected tool name.");
      }
      const name = request.params["name"];
      const args = request.params["arguments"] ?? {};
      if (!isRecord(args)) {
        return rpcError(id, -32602, "Expected tool arguments to be an object.");
      }
      try {
        if (name === "codemap_open_workspace") {
          const targetPath = readRequiredString(args, "path").trim();
          const cfg = readOptionalString(args, "config")?.trim();
          if (!options?.setWorkspace) {
            throw new AnalysisInputError(
              "Workspace switching is unavailable in this embedded MCP handler.",
            );
          }
          const ws = options.setWorkspace(targetPath, cfg);
          const refreshed = load();
          const canvasSync = dispatchCanvasDirective(ws.rootDir, {
            kind: "workspace",
            ...(ws.config ? { config: ws.config } : {}),
          });
          const seamReport = analyzeRuntimeSeams(
            refreshed.analysis.index,
            refreshed.sources ?? new Map(),
          );
          const caps = discoverProductCapabilities(
            refreshed.analysis.index,
            refreshed.analysis.intent(),
            seamReport,
          );
          const payload = {
            switched: true,
            repository: refreshed.analysis.index.repository,
            rootDir: ws.rootDir,
            config: refreshed.analysis.index.config,
            modules: refreshed.analysis.index.modules.length,
            canvasSynced: canvasSync.delivered,
            canvasUrl: canvasSync.canvasUrl,
            productCapabilities: caps.slice(0, 15).map((c) => ({
              id: c.id,
              title: c.title,
              layers: c.layers,
              moduleCount: c.moduleCount,
              seamCount: c.seamCount,
            })),
          };
          return rpcResult(id, {
            content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
            structuredContent: payload,
          });
        }
        const loaded = load();
        const { analysis, diagnostics, sources } = loaded;
        const rootDir = loaded.rootDir ?? resolveRootDir();
        let data: unknown;
        switch (name) {
          case "codemap_overview":
            data = handleOverview(analysis, args, sources, rootDir);
            break;
          case "codemap_search":
            data = handleSearch(analysis, args);
            break;
          case "codemap_inspect_module":
            data = handleInspectModule(analysis, diagnostics, args);
            break;
          case "codemap_trace":
            data = handleTrace(analysis, args);
            break;
          case "codemap_diagnostics":
            data = handleDiagnostics(analysis, diagnostics, args);
            break;
          case "codemap_impact":
            data = handleImpact(analysis, diagnostics, args);
            break;
          case "codemap_feature_map": {
            const query = readOptionalString(args, "query");
            const moduleRef = readOptionalString(args, "module");
            const entry = readOptionalString(args, "entry");
            const title = readOptionalString(args, "title");
            const resolvedMod = moduleRef
              ? findModule(analysis.index.modules, moduleRef)
              : undefined;
            if (moduleRef && !resolvedMod) {
              throw new AnalysisInputError(`Module not found in index: ${moduleRef}`);
            }
            const evolution = analysis.featureEvolution({
              ...(resolvedMod ? { moduleId: resolvedMod.id } : {}),
              ...(entry !== undefined ? { entry } : {}),
              ...(query !== undefined ? { query } : {}),
              ...(title !== undefined ? { title } : {}),
            });
            let callMap: ReturnType<Analysis["featureMap"]> | undefined;
            try {
              if (entry !== undefined || query !== undefined) {
                callMap = analysis.featureMap({
                  ...(query !== undefined ? { query } : {}),
                  ...(entry !== undefined ? { entry } : {}),
                  ...(title !== undefined ? { title } : {}),
                });
              }
            } catch {
              // Module-level evolution still succeeds even if the root module has no traceable single entry function.
            }
            data = {
              ...(callMap ?? {
                repository: evolution.repository,
                revision: evolution.revision,
                analyzer: evolution.analyzer,
                evidence: evolution.evidence,
                title: evolution.title,
                entry: evolution.rootModuleId,
                truncated: evolution.truncated,
                gaps: 0,
                summary: evolution.summary,
                groups: [...new Set(evolution.modules.map((m) => m.group))],
                stages: [],
                edges: [],
              }),
              evolution,
            };
            break;
          }
          case "codemap_diff": {
            const requested = readOptionalString(args, "base");
            const refs = requested ? undefined : listGitDiffRefs();
            const baseRef = requested ?? refs?.defaultBase;
            if (!baseRef) {
              throw new AnalysisInputError("No git base ref available in this directory.");
            }
            const baseSnapshot = readGitProjectFiles(baseRef);
            const baseProject = new TypeScriptProject(
              analysis.index.repository,
              analysis.index.config,
            );
            const baseIndex = baseProject.index(baseSnapshot.files);
            data = diffArchitectures(
              baseIndex,
              analysis.index,
              baseSnapshot.label,
              refs?.dirty ? "Working tree" : "Current",
            );
            break;
          }
          case "codemap_plan_move": {
            const singleModuleRef = readOptionalString(args, "module");
            const singleTarget = readOptionalString(args, "targetFolder");
            const rawMoves = args["moves"];
            const archIntent = analysis.intent();
            const folderAnalysis = analysis.folders();
            const catalog = analysis.featureCatalog();

            const proposals: MoveProposal[] = [];
            let recommendations: ReturnType<typeof recommendMoveTargets> | undefined;

            if (Array.isArray(rawMoves) && rawMoves.length > 0) {
              for (const entry of rawMoves) {
                if (
                  !isRecord(entry) ||
                  typeof entry["module"] !== "string" ||
                  typeof entry["targetFolder"] !== "string"
                ) {
                  throw new AnalysisInputError(
                    "Each entry in moves must have string module and targetFolder.",
                  );
                }
                const mod = findModule(analysis.index.modules, entry["module"]);
                if (!mod) {
                  throw new AnalysisInputError(`Module not found in index: ${entry["module"]}`);
                }
                proposals.push({ moduleId: mod.id, targetFolder: entry["targetFolder"] });
              }
            } else if (singleModuleRef) {
              const mod = findModule(analysis.index.modules, singleModuleRef);
              if (!mod) {
                throw new AnalysisInputError(`Module not found in index: ${singleModuleRef}`);
              }
              recommendations = recommendMoveTargets(
                analysis.index,
                mod.id,
                archIntent,
                folderAnalysis,
              );
              const chosenTarget = singleTarget ?? recommendations[0]?.targetFolder;
              if (chosenTarget) {
                proposals.push({ moduleId: mod.id, targetFolder: chosenTarget });
              }
            } else {
              throw new AnalysisInputError("Provide either module or a non-empty moves array.");
            }

            const plan = simulateFolderRefactor(
              analysis.index,
              proposals,
              archIntent,
              folderAnalysis,
              catalog.features,
            );
            data = {
              plan,
              brief: formatRefactorBrief(plan),
              ...(recommendations ? { recommendations } : {}),
            };
            break;
          }
          case "codemap_blueprint_read": {
            const loaded = readWorkspaceBlueprint(rootDir);
            const includeBrief = args["includeBrief"] === true;
            if (!loaded.exists || !loaded.blueprint) {
              data = {
                exists: false,
                file: loaded.path,
                blueprint: null,
                reconciliation: null,
                buildOrder: null,
              };
            } else {
              const reconciliation = reconcileBlueprint(loaded.blueprint, analysis.index);
              const buildOrder = blueprintToBuildSequence(loaded.blueprint);
              data = {
                exists: true,
                file: loaded.path,
                stamp: loaded.stamp,
                blueprint: loaded.blueprint,
                reconciliation,
                buildOrder,
                ...(includeBrief
                  ? { brief: formatBlueprintAgentBrief(loaded.blueprint, reconciliation) }
                  : {}),
              };
            }
            break;
          }
          case "codemap_blueprint_upsert": {
            let candidate: unknown;
            if (isRecord(args["blueprint"])) {
              candidate = args["blueprint"];
            } else {
              const existing = readWorkspaceBlueprint(rootDir);
              const tplRaw = readOptionalString(args, "template");
              const tpl: BlueprintTemplateId =
                tplRaw === "fullstack" || tplRaw === "cli-engine" ? tplRaw : "blank";
              const base: ArchitectureBlueprint =
                existing.blueprint ??
                createStarterBlueprint(
                  readOptionalString(args, "title") ?? analysis.index.repository,
                  tpl,
                );

              const nextTitle = readOptionalString(args, "title") ?? base.title;
              const nextDescription = readOptionalString(args, "description") ?? base.description;
              const nextLayers = Array.isArray(args["layers"])
                ? args["layers"].filter(
                    (l): l is string => typeof l === "string" && l.trim().length > 0,
                  )
                : [...base.layers];

              const removeIds = new Set(
                Array.isArray(args["removeModuleIds"])
                  ? args["removeModuleIds"].filter((v): v is string => typeof v === "string")
                  : [],
              );
              const modMap = new Map<string, BlueprintModule>();
              for (const m of base.modules) {
                if (!removeIds.has(m.id)) modMap.set(m.id, m);
              }
              if (Array.isArray(args["upsertModules"])) {
                for (const item of args["upsertModules"]) {
                  if (!isRecord(item) || typeof item["id"] !== "string") {
                    throw new AnalysisInputError(
                      "Each upsertModules entry must be an object with id.",
                    );
                  }
                  const prev = modMap.get(item["id"]);
                  modMap.set(item["id"], {
                    ...(prev ?? {}),
                    ...(item as unknown as BlueprintModule),
                  });
                }
              }

              const linkMap = new Map<string, BlueprintLink>();
              for (const l of base.links) {
                if (!removeIds.has(l.from) && !removeIds.has(l.to)) {
                  linkMap.set(`${l.from}->${l.to}`, l);
                }
              }
              if (Array.isArray(args["removeLinks"])) {
                for (const rl of args["removeLinks"]) {
                  if (
                    isRecord(rl) &&
                    typeof rl["from"] === "string" &&
                    typeof rl["to"] === "string"
                  ) {
                    linkMap.delete(`${rl["from"]}->${rl["to"]}`);
                  }
                }
              }
              if (Array.isArray(args["upsertLinks"])) {
                for (const ul of args["upsertLinks"]) {
                  if (
                    !isRecord(ul) ||
                    typeof ul["from"] !== "string" ||
                    typeof ul["to"] !== "string"
                  ) {
                    throw new AnalysisInputError(
                      "Each upsertLinks entry must have string from and to.",
                    );
                  }
                  const reason = typeof ul["reason"] === "string" ? ul["reason"] : undefined;
                  linkMap.set(`${ul["from"]}->${ul["to"]}`, {
                    from: ul["from"],
                    to: ul["to"],
                    ...(reason ? { reason } : {}),
                  });
                }
              }

              const nextRules: BlueprintRule[] = Array.isArray(args["upsertRules"])
                ? (args["upsertRules"] as unknown as BlueprintRule[])
                : [...base.rules];

              candidate = {
                schemaVersion: 1,
                title: nextTitle,
                description: nextDescription,
                updatedAt: new Date().toISOString(),
                layers: nextLayers,
                modules: [...modMap.values()],
                links: [...linkMap.values()],
                rules: nextRules,
              };
            }
            const written = writeWorkspaceBlueprint(rootDir, candidate);
            const reconciliation = reconcileBlueprint(written.blueprint, analysis.index);
            const buildOrder = blueprintToBuildSequence(written.blueprint);
            data = {
              saved: true,
              file: "codemap.blueprint.json",
              stamp: written.stamp,
              blueprint: written.blueprint,
              reconciliation,
              buildOrder,
            };
            break;
          }
          case "codemap_blueprint_verify": {
            const loaded = readWorkspaceBlueprint(rootDir);
            if (!loaded.exists || !loaded.blueprint) {
              throw new AnalysisInputError(
                "No codemap.blueprint.json found. Create one with codemap_blueprint_upsert first.",
              );
            }
            const reconciliation = reconcileBlueprint(loaded.blueprint, analysis.index);
            const nextStep = reconciliation.nextRecommendedId
              ? (loaded.blueprint.modules.find((m) => m.id === reconciliation.nextRecommendedId) ??
                null)
              : null;
            const passed =
              reconciliation.violations.length === 0 &&
              reconciliation.plannedCount === 0 &&
              reconciliation.partialCount === 0;
            data = {
              passed,
              title: loaded.blueprint.title,
              completionPercent: reconciliation.completionPercent,
              summary: `${reconciliation.implementedCount}/${reconciliation.totalPlanned} implemented, ${reconciliation.partialCount} partial, ${reconciliation.plannedCount} planned, ${reconciliation.unplannedCount} unplanned, ${reconciliation.violations.length} rule violations.`,
              nextRecommendedStep: nextStep,
              reconciliation,
            };
            break;
          }
          case "codemap_focus": {
            const stop = resolveDirectorStop(analysis, args);
            const result = dispatchCanvasDirective(rootDir, { kind: "focus", stop });
            data = {
              delivered: result.delivered,
              canvasUrl: result.canvasUrl,
              stop,
              hint: result.delivered
                ? `Live canvas at ${result.canvasUrl} moved to ${stop.view}.`
                : "No running CodeMap canvas detected yet. Ask the user to run `npx codemap-dev` to open the live visual map; the focus command is queued and will apply when opened.",
            };
            break;
          }
          case "codemap_tour": {
            const title = readRequiredString(args, "title").trim();
            const summary = readOptionalString(args, "summary")?.trim();
            const rawSteps = args["steps"];
            if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.length > 12) {
              throw new AnalysisInputError("Expected steps to be an array of 1 to 12 tour stops.");
            }
            const steps: DirectorStop[] = rawSteps.map((raw, idx) => {
              if (!isRecord(raw)) {
                throw new AnalysisInputError(`Tour step ${idx + 1} must be an object.`);
              }
              return resolveDirectorStop(analysis, raw);
            });
            const result = dispatchCanvasDirective(rootDir, {
              kind: "tour",
              title,
              ...(summary ? { summary } : {}),
              steps,
            });
            data = {
              delivered: result.delivered,
              canvasUrl: result.canvasUrl,
              title,
              stepCount: steps.length,
              steps,
              hint: result.delivered
                ? `Interactive ${steps.length}-step tour pushed live to ${result.canvasUrl}. The user can step through with Next/Prev, Auto-Play, or Arrow keys.`
                : `Interactive ${steps.length}-step tour saved. Ask the user to open CodeMap with \`npx codemap-dev\` and the tour will launch automatically.`,
            };
            break;
          }
          case "codemap_seams": {
            const kindFilter = readOptionalString(args, "kind") ?? "all";
            if (
              kindFilter !== "all" &&
              kindFilter !== "http" &&
              kindFilter !== "ipc" &&
              kindFilter !== "process" &&
              kindFilter !== "database"
            ) {
              throw new AnalysisInputError(
                "Expected kind to be all, http, ipc, process, or database.",
              );
            }
            const limit = readInteger(args, "limit", 80, 1, 200);
            const report = analyzeRuntimeSeams(analysis.index, sources ?? new Map());
            const filtered =
              kindFilter === "all"
                ? report.seams
                : report.seams.filter((s) => s.kind === kindFilter);
            data = {
              repository: report.repository,
              revision: report.revision,
              evidence: report.evidence,
              counts: report.counts,
              seams: filtered.slice(0, limit),
              tables: report.tables.slice(0, 40),
              truncated: filtered.length > limit,
            };
            break;
          }
          case "codemap_hotspots": {
            const commits = readInteger(args, "commits", 200, 10, 500);
            const limit = readInteger(args, "limit", 30, 1, 100);
            const report = analyzeGitOverlays(rootDir, analysis.index, commits);
            data = {
              available: report.available,
              commitsAnalyzed: report.commitsAnalyzed,
              summary: report.summary,
              hotspots: report.hotspots.slice(0, limit),
              hiddenCouplings: report.hiddenCouplings.slice(0, limit),
              coChanges: report.coChanges.slice(0, limit),
            };
            break;
          }
          case "codemap_feature_story": {
            const query = readOptionalString(args, "query")?.trim();
            const title = readOptionalString(args, "title")?.trim();
            const summary = readOptionalString(args, "summary")?.trim();
            const buildFromScratch =
              typeof args["buildFromScratch"] === "boolean" ? args["buildFromScratch"] : true;
            const rawModules = args["modules"];
            const moduleSpecs: CustomFeatureModuleSpec[] = [];
            if (Array.isArray(rawModules)) {
              const validLayers = new Set<CapabilityLayer>([
                "database",
                "core",
                "agent",
                "api",
                "ui",
              ]);
              for (const item of rawModules) {
                if (!isRecord(item) || typeof item["path"] !== "string") {
                  throw new AnalysisInputError("Each modules entry must have a string path.");
                }
                const layerRaw = item["layer"];
                const layer =
                  typeof layerRaw === "string" && validLayers.has(layerRaw as CapabilityLayer)
                    ? (layerRaw as CapabilityLayer)
                    : undefined;
                const narration =
                  typeof item["narration"] === "string" ? item["narration"] : undefined;
                moduleSpecs.push({
                  path: item["path"],
                  ...(layer ? { layer } : {}),
                  ...(narration ? { narration } : {}),
                });
              }
            }
            if (!query && moduleSpecs.length === 0) {
              throw new AnalysisInputError(
                "Provide either a feature query (e.g. 'review') or a curated modules array.",
              );
            }
            const seamReport = analyzeRuntimeSeams(analysis.index, sources ?? new Map());
            const story = buildCustomFeatureStory(analysis.index, analysis.intent(), seamReport, {
              ...(query ? { query } : {}),
              ...(title ? { title } : {}),
              ...(summary ? { summary } : {}),
              buildFromScratch,
              ...(moduleSpecs.length ? { modules: moduleSpecs } : {}),
            });
            if (story.modules.length === 0) {
              throw new AnalysisInputError(
                `No indexed modules matched feature "${query || title || "selection"}".`,
              );
            }
            const delivery = dispatchCanvasDirective(rootDir, {
              kind: "feature-story",
              story,
            });
            data = {
              delivered: delivery.delivered,
              canvasUrl: delivery.canvasUrl,
              story,
              hint: delivery.delivered
                ? `Isolated "${story.title}" (${story.modules.length} modules across ${story.layers.join(" -> ")}) is now live on ${delivery.canvasUrl} with the Build From Scratch stepper.`
                : `Feature story "${story.title}" prepared (${story.modules.length} modules). Ask the user to run \`npx codemap-dev\` and the isolated cross-service Feature Canvas will launch automatically.`,
            };
            break;
          }
          case "codemap_open_atlas": {
            const feature = readOptionalString(args, "feature")?.trim();
            if (feature) {
              const seamReport = analyzeRuntimeSeams(analysis.index, sources ?? new Map());
              const story = buildCustomFeatureStory(analysis.index, analysis.intent(), seamReport, {
                query: feature,
                buildFromScratch: true,
              });
              if (story.modules.length > 0) {
                data = {
                  opened: true,
                  repository: analysis.index.repository,
                  rootDir,
                  story,
                };
                break;
              }
            }
            data = buildAppSnapshot(analysis, sources, rootDir);
            break;
          }
          case "codemap_app_snapshot": {
            data = buildAppSnapshot(analysis, sources, rootDir);
            break;
          }
          case "codemap_app_capability": {
            const capId = readOptionalString(args, "id")?.trim();
            const query = readOptionalString(args, "query")?.trim();
            const seamReport = analyzeRuntimeSeams(analysis.index, sources ?? new Map());
            const arch = analysis.intent();
            if (capId) {
              const caps = discoverProductCapabilities(analysis.index, arch, seamReport);
              const matched = caps.find((c) => c.id === capId);
              if (matched) {
                data = buildCapabilityMap(analysis.index, arch, seamReport, {
                  id: matched.id,
                  title: matched.title,
                  summary: matched.summary,
                  source: "discovered",
                  moduleIds: matched.moduleIds,
                  buildFromScratch: true,
                });
                break;
              }
            }
            const term = query || capId;
            if (!term) {
              throw new AnalysisInputError("Provide a capability id or query.");
            }
            const story = buildCustomFeatureStory(analysis.index, arch, seamReport, {
              query: term,
              buildFromScratch: true,
            });
            if (story.modules.length === 0) {
              throw new AnalysisInputError(`No indexed modules matched capability "${term}".`);
            }
            data = story;
            break;
          }
          case "codemap_app_module_logic": {
            const modRef = readRequiredString(args, "moduleId").trim();
            const mod = findModule(analysis.index.modules, modRef);
            if (!mod) {
              throw new AnalysisInputError(`Module not found in index: ${modRef}`);
            }
            const logic = analysis.fileLogic(mod.id);
            data = {
              moduleId: logic.moduleId,
              path: logic.path,
              rootDir,
              functions: logic.functions.slice(0, 24).map((fn) => ({
                id: fn.id,
                name: fn.name,
                params: fn.params,
                nodes: fn.diagram.nodes.map((n) => ({
                  id: n.id,
                  kind: n.kind,
                  label: n.label,
                  plainText: explainLogicNode(n).headline,
                })),
                edges: fn.diagram.edges.map((e) => ({
                  from: e.from,
                  to: e.to,
                  ...(e.label ? { label: e.label } : {}),
                })),
              })),
            };
            break;
          }
          case "codemap_app_rpc": {
            const rpcPath = readRequiredString(args, "path").replace(/^\/+/, "");
            const rpcMethod = readOptionalString(args, "method") ?? "GET";
            const rawParams = isRecord(args["params"]) ? args["params"] : {};
            const p = (k: string) =>
              typeof rawParams[k] === "string" ? rawParams[k].trim() : undefined;
            const rpcBody = args["body"];

            if (rpcPath === "workspaces/open" && rpcMethod === "POST") {
              const target =
                isRecord(rpcBody) && typeof rpcBody["target"] === "string"
                  ? rpcBody["target"].trim()
                  : "";
              if (!target || !options?.setWorkspace) {
                data = { status: 400, text: "Workspace switching is unavailable." };
                break;
              }
              const nextWs = options.setWorkspace(target);
              const refreshed = load();
              data = {
                status: 200,
                rootDir: nextWs.rootDir,
                body: {
                  active: nextWs,
                  recent: [nextWs],
                  frameworks: refreshed.analysis.frameworks,
                },
              };
              break;
            }
            if (rpcPath === "workspaces") {
              const active = {
                rootDir,
                name: analysis.index.repository,
                source: "local" as const,
                displayTarget: rootDir,
              };
              data = {
                status: 200,
                rootDir,
                body: { active, recent: [active], frameworks: analysis.frameworks },
              };
              break;
            }
            if (rpcPath === "index") {
              const reqRev = p("revision");
              if (reqRev && reqRev === analysis.index.revision && p("force") !== "1") {
                data = { status: 204 };
                break;
              }
              const page = Math.max(0, Number.parseInt(p("page") ?? "0", 10) || 0);
              const pageSize = Math.max(
                50,
                Math.min(1000, Number.parseInt(p("pageSize") ?? "450", 10) || 450),
              );
              const total = analysis.index.modules.length;
              const totalPages = Math.max(1, Math.ceil(total / pageSize));
              const slice = analysis.index.modules.slice(page * pageSize, (page + 1) * pageSize);
              data = {
                status: 200,
                rootDir,
                body: {
                  rootDir,
                  page,
                  totalPages,
                  index: { ...analysis.index, modules: slice },
                },
              };
              break;
            }
            if (rpcPath === "source") {
              const modId = p("id");
              const mod = modId ? findModule(analysis.index.modules, modId) : undefined;
              const text = mod ? sources?.get(mod.path) : undefined;
              if (!mod || text === undefined) {
                data = { status: 404, text: "Source unavailable." };
              } else {
                data = { status: 200, text };
              }
              break;
            }
            if (rpcPath === "functions") {
              data = { status: 200, body: analysis.functions };
              break;
            }
            if (rpcPath === "capabilities") {
              const seams = analyzeRuntimeSeams(analysis.index, sources ?? new Map());
              data = {
                status: 200,
                body: discoverProductCapabilities(analysis.index, analysis.intent(), seams),
              };
              break;
            }
            if (rpcPath === "capability") {
              const capId = p("id");
              const capQuery = p("query");
              const seams = analyzeRuntimeSeams(analysis.index, sources ?? new Map());
              const arch = analysis.intent();
              if (capId) {
                const hit = discoverProductCapabilities(analysis.index, arch, seams).find(
                  (c) => c.id === capId,
                );
                if (hit) {
                  data = {
                    status: 200,
                    body: buildCapabilityMap(analysis.index, arch, seams, {
                      id: hit.id,
                      title: hit.title,
                      summary: hit.summary,
                      source: "discovered",
                      moduleIds: hit.moduleIds,
                      buildFromScratch: true,
                    }),
                  };
                  break;
                }
              }
              const queryStr = capQuery || capId;
              const story = buildCustomFeatureStory(analysis.index, arch, seams, {
                ...(queryStr ? { query: queryStr } : {}),
                buildFromScratch: true,
              });
              data = { status: 200, body: story };
              break;
            }
            if (rpcPath === "features") {
              data = { status: 200, body: analysis.featureCatalog() };
              break;
            }
            if (rpcPath === "feature-evolution") {
              const mod = p("module");
              const entry = p("entry");
              const query = p("query");
              const title = p("title");
              data = {
                status: 200,
                body: analysis.featureEvolution({
                  ...(mod ? { moduleId: mod } : {}),
                  ...(entry ? { entry } : {}),
                  ...(query ? { query } : {}),
                  ...(title ? { title } : {}),
                }),
              };
              break;
            }
            if (rpcPath === "feature-map") {
              const entry = p("entry");
              const query = p("query");
              const title = p("title");
              data = {
                status: 200,
                body: analysis.featureMap({
                  ...(entry ? { entry } : {}),
                  ...(query ? { query } : {}),
                  ...(title ? { title } : {}),
                }),
              };
              break;
            }
            if (rpcPath === "logic") {
              const modId = p("module") ?? p("id");
              if (!modId) {
                data = { status: 400, text: "Missing module id." };
                break;
              }
              data = { status: 200, body: analysis.fileLogic(modId) };
              break;
            }
            if (rpcPath === "diagnostics") {
              data = { status: 200, body: diagnostics() };
              break;
            }
            if (rpcPath === "trace") {
              const entry = p("entry");
              const dir = p("direction");
              const criterion = p("criterion");
              if (!entry) {
                data = { status: 400, text: "Missing trace entry." };
                break;
              }
              const direction: "forward" | "reverse" | "both" =
                dir === "reverse" || dir === "both" ? dir : "forward";
              data = {
                status: 200,
                body: analysis.trace({
                  entry,
                  direction,
                  ...(criterion ? { criterion } : {}),
                }),
              };
              break;
            }
            if (rpcPath === "diff-refs") {
              data = { status: 200, body: listGitDiffRefs(rootDir) };
              break;
            }
            if (rpcPath === "diff") {
              const baseRef = p("base") ?? listGitDiffRefs(rootDir).defaultBase;
              if (!baseRef) {
                data = { status: 400, text: "No git base ref available." };
                break;
              }
              const snap = readGitProjectFiles(baseRef, rootDir);
              const baseProj = new TypeScriptProject(
                analysis.index.repository,
                analysis.index.config,
              );
              data = {
                status: 200,
                body: diffArchitectures(
                  baseProj.index(snap.files),
                  analysis.index,
                  snap.label,
                  "Current",
                ),
              };
              break;
            }
            if (rpcPath === "blueprint") {
              if (rpcMethod === "POST" && isRecord(rpcBody)) {
                const written = writeWorkspaceBlueprint(rootDir, rpcBody["blueprint"]);
                data = {
                  status: 200,
                  body: {
                    exists: true,
                    file: "codemap.blueprint.json",
                    stamp: written.stamp,
                    blueprint: written.blueprint,
                    reconciliation: reconcileBlueprint(written.blueprint, analysis.index),
                  },
                };
              } else {
                const bp = readWorkspaceBlueprint(rootDir);
                data = {
                  status: 200,
                  body: {
                    exists: bp.exists,
                    file: bp.path,
                    stamp: bp.stamp,
                    blueprint: bp.blueprint,
                    reconciliation: bp.blueprint
                      ? reconcileBlueprint(bp.blueprint, analysis.index)
                      : null,
                  },
                };
              }
              break;
            }
            if (rpcPath === "policy" && rpcMethod === "POST" && isRecord(rpcBody)) {
              const written = writeWorkspaceBoundaries(rootDir, rpcBody["boundaries"]);
              data = {
                status: 200,
                body: { saved: true, file: written.file, boundaries: written.boundaries },
              };
              break;
            }
            data = { status: 404, text: `Unknown CodeMap app endpoint: ${rpcPath}` };
            break;
          }
          default:
            return rpcError(id, -32602, `Unknown tool: ${name}`);
        }
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
        });
      } catch (error) {
        const text =
          error instanceof AnalysisInputError
            ? error.message
            : error instanceof Error
              ? error.message
              : "Tool execution failed.";
        return rpcResult(id, { content: [{ type: "text", text }], isError: true });
      }
    }
    return isNotification ? null : rpcError(id, -32601, `Method not found: ${request.method}`);
  };
}
