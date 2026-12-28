# CodeMap — AI Agent Operating Manual (AGENTS.md / CLAUDE.md)

This repository uses **CodeMap** (`codemap-dev`) for deterministic static architecture intelligence, live interactive visual tours, refactoring simulation, boundary guardrails, and greenfield blueprints.

## Mental Model (Read This First)

- **Supply Direction:** CodeMap reads **left to right**: foundations on the left, entry points and user surfaces on the right. Arrows always point **Provider → Consumer**.
- **Unified Monorepo & Polyglot Index:** A single CodeMap MCP server automatically unifies multi-`tsconfig.json` workspaces (pnpm/npm/Turborepo), cross-workspace package imports, and nested Python/Go/Rust services into one graph.
- **Canonical IDs:** Modules use `module:<repo>/<relative/path.ts>`; symbols use `module:<repo>/<relative/path.ts>#symbolName`. Most tools accept either a relative file path or canonical ID.
- **Folder Archetypes:** `codemap_overview` labels folders as `domain`, `shared-library`, `registry`, `generated`, or `tests` (and lists `subclusters` for large flat folders). Focus refactoring attention on `domain` folders and real cycles, not UI primitives, routes, tests, or generated code.

## Playbook 1 — Give the User a Live Guided Codebase Tour

Whenever the user asks _"Give me a tour of this codebase"_, _"Walk me through how feature X works"_, or _"Show me the architecture"_:

1. Call `codemap_overview` to map top-level areas, entrypoints (`mainModule`), folder archetypes, and discovered `platformFeatures`.
2. Call `codemap_seams` to uncover cross-service HTTP/IPC/Worker/DB boundaries (e.g., Frontend → Express → FastAPI) and `codemap_hotspots` to spot high-churn hubs and hidden co-change pairs.
3. Call `codemap_feature_map` on the key user-facing feature(s) to trace exact left-to-right evolution across folders.
4. Call `codemap_inspect_module` on the 2–4 pivotal files (entry point, core hub, key domain service) to confirm real symbols, callers, and dependencies.
5. **Drive the live canvas with `codemap_tour`** (or `codemap_focus` stop-by-stop):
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
- If the user has not opened the visual canvas yet, remind them to run `npx codemap-dev` (their queued `codemap_tour` / `codemap_focus` will launch automatically as soon as the browser opens).
