# CodeMap — AI Agent Operating Manual (AGENTS.md / CLAUDE.md)

This repository uses **CodeMap** (`codemap-dev`) for deterministic static architecture intelligence, live interactive visual tours, refactoring simulation, boundary guardrails, and greenfield blueprints.

## Mental Model (Read This First)

- **Supply Direction:** CodeMap reads **left to right**: foundations on the left, entry points and user surfaces on the right. Arrows always point **Provider → Consumer**.
- **Unified Monorepo & Polyglot Index:** A single CodeMap MCP server automatically unifies multi-`tsconfig.json` workspaces (pnpm/npm/Turborepo), cross-workspace package imports, and nested Python/Go/Rust services into one graph.
- **Canonical IDs:** Modules use `module:<repo>/<relative/path.ts>`; symbols use `module:<repo>/<relative/path.ts>#symbolName`. Most tools accept either a relative file path or canonical ID.
- **Folder Archetypes:** `codemap_overview` labels folders as `domain`, `shared-library`, `registry`, `generated`, or `tests` (and lists `subclusters` for large flat folders). Focus refactoring attention on `domain` folders and real cycles, not UI primitives, routes, tests, or generated code.

## Playbook 1 — Show a Product Feature Built From Scratch (or Tour the Repo)

Whenever the user asks _"Show me how the Review Agent is implemented"_, _"Build this feature from ground up visually"_, or _"Give me a tour of this codebase"_:

0. **Verify active repository first:** Call `codemap_overview`. If `counts.modules === 0` or `rootDir` is not the user's current project directory (common when MCP is registered globally), immediately call **`codemap_open_workspace({ path: "<absolute-path-to-repo>" })`** — no `mcp_config.json` edit or MCP restart needed!
1. Inspect **`productCapabilities`** (e.g. _Review Agent_, _Billing_, _Document Reader_ — automatically grouped across DB, Core, Agent, API, and UI), top-level areas, and folder archetypes from `codemap_overview`.
2. Call `codemap_seams` to uncover cross-service HTTP/IPC/Worker/DB boundaries (React → Express → FastAPI → Drizzle/SQLAlchemy) and `codemap_hotspots` for Git churn & hidden co-change coupling.
3. **For a specific Product Feature** (e.g., _"Show me how the Review Agent works from scratch"_):
   - Call **`codemap_feature_story`** with `{ query: "review", buildFromScratch: true }` — OR pass a curated `modules: [{ path, layer, narration }]` array after verifying files via `codemap_search` / `codemap_inspect_module`.
   - In MCP-App-capable hosts (such as Antigravity), this **automatically opens the interactive CodeMap Atlas right in the Side Pane beside the chat** — no separate browser window required! It also streams live to any open `npx codemap-dev` browser canvas for terminal-only CLIs.
   - It strips away unrelated files, draws solid static imports + dashed HTTP/IPC/DB seams, and launches the interactive **`Build from scratch` Stepper** (`Step 1: Database → Core → Agent Brain → API → UI`) where clicking any node attaches context to the user's next message and `Logic →` opens its Plain-English Function Flowchart.
4. **To open the Atlas directly** (even before running a feature story or tour): call **`codemap_open_atlas`** (with optional `{ feature: "review" }`).
5. **For a full-codebase multi-altitude tour**:
   - Call `codemap_feature_map` on the key user-facing flow and `codemap_inspect_module` on pivotal files.
   - **Drive the live canvas with `codemap_tour`** (or `codemap_focus` stop-by-stop):
     - Start at `view: "world"` (10,000ft system overview).
     - Fly to `view: "area"` or `"folder"` for the main domain package.
     - Open `view: "feature"` for the end-to-end feature evolution.
     - Zoom into `view: "module"` (file internals) and `view: "logic"` (`functionName` + `plainEnglish: true`) for the critical decision function.
     - Write crisp, plain-English `title` and `narration` for every stop so the user can step through interactively with `Next / Prev / Auto-Play`.

## Playbook 2 — Understand & Edit Existing Code Safely

1. **Orient before grepping:** Call `codemap_overview` or `codemap_search` first instead of scanning blindly across files.
2. **Check blast radius before editing shared exports:** Call `codemap_impact` on the target module or symbol to see every direct importer, transitive dependent, and reverse caller.
3. **Trace execution when debugging:** Call `codemap_trace` (`direction: "forward" | "reverse" | "both"`, optional `criterion` for backward input slicing).
4. **Simulate folder refactors before moving files:** Call `codemap_plan_move` to inspect before/after folder cohesion and exact relative import rewrites.
5. **Verify after every change:** Call `codemap_diagnostics` and `codemap_diff` (against `HEAD`) to confirm zero boundary violations and zero new circular dependencies.

## Playbook 3 — Co-Design a New Feature or Greenfield System

1. Call `codemap_blueprint_read` to inspect existing `codemap.blueprint.json` (if any).
2. Call `codemap_blueprint_upsert` to define layers (foundations left → surfaces right), planned modules, planned functions, supply links, and boundary rules.
3. Call `codemap_focus` with `view: "blueprint"` so the user sees the blueprint update live on their canvas.
4. Implement modules in topological build order, calling `codemap_blueprint_verify` after each increment until 100% implemented with zero drift and zero rule violations.

## Strict Integrity Rules

- Never fabricate dependencies, call chains, or architecture claims — ground every statement in CodeMap's deterministic tool output or direct source inspection.
- Visual tools (`codemap_open_atlas`, `codemap_feature_story`, `codemap_tour`, `codemap_focus`) open the **native Side-Pane MCP App (`ui://codemap/atlas.html`)** automatically in MCP App hosts. If the user is in a terminal-only CLI without a side pane, remind them they can also run `npx codemap-dev` in their browser (queued tours and stories launch automatically).
