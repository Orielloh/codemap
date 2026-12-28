# CodeMap

**Google Maps for code.** A local-first, deterministic spatial architecture environment for engineers and AI coding agents.

[![CodeMap — Google Maps for Code](site/assets/codemap-hero.png)](https://codemap.codemap-f74.workers.dev)

**[Try the Live Interactive Demo →](https://codemap.codemap-f74.workers.dev)** _(zero install — explore a polyglot TypeScript/Python/Go/Rust SaaS repo and CodeMap's own 111-file monorepo)_

CodeMap turns any **TypeScript, JavaScript, Python, Go, or Rust** repository into an interactive, multi-level visual map — from a 10,000-foot system overview all the way down to computer logic flowcharts translated into plain English. Zero telemetry, zero cloud uploads, zero AI hallucinations.

---

## Quick Start

Requires **Node.js 20.11+** (works on Node 20 LTS, 22 LTS, and 24 LTS).

```sh
# Map the current directory in your browser
npx codemap-dev

# Map any local folder or public GitHub repository
npx codemap-dev ./path/to/repo
npx codemap-dev https://github.com/owner/repo

# Start a brand-new greenfield architecture from an empty folder
npx codemap-dev --blueprint ./my-new-app
```

CodeMap starts a local loopback server on `http://127.0.0.1:4173/` (automatically picking the next free port if busy) and opens your browser. Your source files never leave your machine.

---

## What You Can Do

### 1. Four-Level Continuous Architecture Zoom

- **Level 1 — System World Map:** High-level packages/areas, intent summaries, and directional supply arrows (`Provides →` from provider to importer).
- **Level 2 — Folder Boundaries & Cohesion:** Physical folder markers, cohesion grades, and misplaced-file detection.
- **Level 3 — File Internals:** Every symbol, export, and internal call relationship inside a file.
- **Level 4 — Computer Logic Flowcharts + Plain English:** True control-flow diagrams (branches, loops, guards, throws, returns, calls) with a **Plain English** toggle for rapid onboarding and review.

### 2. Interactive Modes

- **Guide:** 5-step interactive repository tour + deterministic **Ask the Map** Q&A with live canvas spotlighting.
- **Features:** Auto-discovers platform features (pages, API routes, controllers, CLI entries, hooks, handlers) and renders strict left-to-right **Feature Evolution** chains from foundations to final user surface.
- **Changes:** Visual Git architecture diff (added/modified/removed modules, new cross-folder boundary crossings, impacted features, and new guardrail violations).
- **Refactor Preview:** Simulate moving one or more files across folders with live before/after folder cohesion, exact relative import rewrites, and a copy-ready Markdown agent refactoring brief.
- **Health & Guardrails:** Static diagnostics (cycles, cohesion, coupling, structural clones) plus visual architectural boundary rules (`From ↛ To`) with 1-click starter rules and live crimson violation overlays.
- **Build → Reconstruct (Learn From Scratch):** Step through building any codebase from zero across 3 levels (`System` → `Area files` → `File functions`) in **Watch & Step** or **Challenge me** mode (with partial-order prerequisite checking and engineering rationale cards).
- **Build → Blueprint (Greenfield Studio):** Design a brand-new architecture visually in `codemap.blueprint.json` before writing code, co-design live with AI agents via MCP, and watch modules light up **Planned → Partial → Implemented** (with unplanned drift & guardrail detection) as real code is written.
- **Export & Share:** Native SVG, 2× crisp PNG, and Markdown/Mermaid PR briefs.

---

## Connect AI Coding Agents (MCP Server + Native Side-Pane MCP App)

CodeMap exposes **19 deterministic MCP tools** + a **self-contained SEP-1865 MCP App (`ui://codemap/atlas.html`)** over stdio so Antigravity, Claude Code, Cursor, Codex, and Windsurf can switch repositories dynamically, query verified architecture facts, cross-service runtime seams, Git hotspots, co-design blueprints live, **isolate & build any cross-service Product Feature from scratch**, and **open the interactive CodeMap Atlas right in the Side Pane beside your chat** (with automatic local loopback browser fallback for terminal-only CLIs).

Add to your agent's MCP config:

```json
{
  "mcpServers": {
    "codemap": {
      "command": "npx",
      "args": ["-y", "codemap-dev", "mcp"]
    }
  }
}
```

| Tool                       | Purpose                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| `codemap_overview`         | Bounded workspace overview: module counts, folder cohesion, misplaced files, platform features |
| `codemap_search`           | Search indexed modules and symbols by substring                                                |
| `codemap_inspect_module`   | Symbols, exports, incoming/outgoing links, and diagnostic profile for one file                 |
| `codemap_trace`            | Forward, reverse, or two-way static call trace with backward input slicing                     |
| `codemap_diagnostics`      | Boundary violations, cycles, cohesion, coupling, structural clones                             |
| `codemap_impact`           | Reverse blast-radius analysis (importers, reverse callers, impacted workflows)                 |
| `codemap_feature_map`      | Left-to-right cumulative Feature Evolution across folders                                      |
| `codemap_diff`             | Architectural diff against any git ref (`HEAD`, `HEAD~1`, `main`, SHA)                         |
| `codemap_plan_move`        | Read-only folder refactoring simulator with exact import rewrites & agent brief                |
| `codemap_open_atlas`       | Open the interactive Side-Pane CodeMap Atlas directly beside chat (optional `feature` filter)  |
| `codemap_open_workspace`   | Switch the live MCP server to any local repo path dynamically (zero config/restart needed)     |
| `codemap_feature_story`    | Isolate a cross-service Product Feature (DB → Agent → API → UI) & build it from scratch live   |
| `codemap_focus`            | Fly the user's open browser canvas live to any altitude (world, module, logic, feature)        |
| `codemap_tour`             | Push a multi-step interactive guided tour onto the live canvas with Prev/Next/Auto-Play        |
| `codemap_seams`            | Discover non-import HTTP, Electron IPC, Worker spawn, and shared DB table coupling seams       |
| `codemap_hotspots`         | Analyze local Git churn hotspots and hidden co-change pairs with zero static imports           |
| `codemap_blueprint_read`   | Read `codemap.blueprint.json`, build order, and live reconciliation                            |
| `codemap_blueprint_upsert` | Collaboratively create or update `codemap.blueprint.json` live on the canvas                   |
| `codemap_blueprint_verify` | Verify real code against `codemap.blueprint.json` (progress, drift, violations, next step)     |

---

## CI & CLI Commands

```sh
# Print Markdown/Mermaid PR architecture diff report
npx codemap-dev report --diff HEAD~1

# Export standalone architecture SVG diagram
npx codemap-dev report --svg > architecture.svg

# Enforce boundary guardrails & diagnostics in CI (exits 2 on required violations)
npx codemap-dev check

# Verify implementation against codemap.blueprint.json in CI (exits 2 on rule violations)
npx codemap-dev verify-blueprint

# Enforce guardrails locally on every git push (no CI billing required!)
npx codemap-dev hooks install
```

---

## Polyglot Language Support

| Language                    | Dependency Resolution                                              | Framework & Feature Detection                        | Level 4 Logic Flowcharts               |
| --------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------- | -------------------------------------- |
| **TypeScript / JavaScript** | Full TS compiler + `tsconfig`/`jsconfig` + virtual JS fallback     | Next.js, React, Express, Fastify, NestJS, Vite, etc. | Full AST control-flow + static tracing |
| **Python**                  | Relative & package imports (`requirements.txt` / `pyproject.toml`) | FastAPI, Django, Flask, Pydantic                     | Full Python control-flow               |
| **Go**                      | `go.mod` module paths & package resolution                         | Gin, Echo, Fiber, Chi, `net/http`                    | Full Go control-flow                   |
| **Rust**                    | `Cargo.toml`, `mod`, `use crate::/super::/self::`                  | Axum, Actix-Web, Rocket, Tokio                       | Full Rust control-flow                 |

---

## Developing From Source

Monorepo development uses Node.js 24 and pnpm 10:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check          # Biome lint + format check + strict tsc + 100+ unit/integration/boundary tests
pnpm canvas         # Start local dev server on http://127.0.0.1:4173/
pnpm release:pack   # Build self-contained npm package & .tgz tarball in release/codemap/
pnpm demo:build     # Build zero-install static web demo in demo/ (deployable free to Cloudflare Pages / Netlify / Vercel)
```

See [AGENTS.md](AGENTS.md) for the Engineering Constitution and [docs/](docs/) for detailed architecture contracts and ADRs.

## License

[MIT](LICENSE) — Copyright © 2026 **LightAll Innovations**.

<p align="left">
  <img src="site/assets/lightall-logo.png" alt="LightAll Innovations" width="160" />
</p>
