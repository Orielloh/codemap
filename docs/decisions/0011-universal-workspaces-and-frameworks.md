# ADR 0011: Universal Workspace Sources, Polyglot Analyzers, and Declarative Framework Profiles

## Status

Accepted

## Context

CodeMap's core architectural representation (`@codemap/air`) is already language- and framework-agnostic: module graphs, folder boundaries, architectural intent, cumulative feature evolution, computer logic flowcharts, and architectural diffs operate exclusively on `ProjectIndex` and structured static facts.

However, two early constraints limited CodeMap to single-checkout TypeScript repositories with an explicit `tsconfig.json`:

1. **Workspace coupling**: `apps/cli/src/canvas.ts` assumed `process.cwd()` as the only repository root and required restarting the server to inspect another repository.
2. **Ecosystem assumptions**: TypeScript project loading excluded plain JavaScript (`.js`/`.jsx`) repositories without a `tsconfig.json`, and feature/role inference did not recognize real-world framework conventions (Next.js pages/routes, React views/hooks, Express/Fastify/NestJS controllers, or Python services).

To fulfill CodeMap's long-term goal of mapping _any_ codebase cleanly across languages and frameworks, we need explicit boundaries that stay simple today and scale without architectural rewrites.

## Decision

1. **Workspace Manager & `RepositorySource` boundary (`apps/cli/src/workspaces.ts`)**:
   - Support opening **any local directory** via CLI argument (`codemap /path/to/repo`) or via the live local-only Repo Switcher (`GET /workspaces`, `POST /workspaces/open`).
   - Support **read-only public GitHub URLs** (`https://github.com/<owner>/<repo>`) via shallow clones (`git clone --depth 1 --single-branch -c core.hooksPath=/dev/null`) cached locally under `~/.codemap/repos/`. Reject non-HTTPS schemes, credentials in URLs, shell metacharacters, and git flag injection.
   - Maintain strict isolation per workspace: switching repositories replaces the active root, index, caches, and git-diff context atomically so evidence never mixes across repositories.

2. **Language Analyzer Strategy**:
   - **Slice 1 (TypeScript & JavaScript)**: Extend `@codemap/typescript-analysis` to accept `.js`/`.jsx`/`.mjs`/`.cjs` sources when `allowJs` is active, and synthesize an in-memory virtual `tsconfig.json` inside the workspace loader only when a target JS/TS folder lacks one (preserving strict failure semantics when `TypeScriptProject` is called directly without a config).
   - **Slice 2 (Python & Polyglot merging)**: Build a zero-dependency deterministic static Python analyzer in strict TypeScript emitting the same `ProjectIndex` contract, and merge multi-language analyzers per repository.
   - **Future languages (Go, Rust, Java, etc.)**: Optional WASM/Tree-sitter grammars may be introduced behind the same analyzer boundary in a future ADR only when native deterministic parsers are technically justified.

3. **Declarative Framework Profiles (`packages/air/src/frameworks.ts`)**:
   - Detect frameworks deterministically from `package.json` dependency names and repository file conventions (Next.js, React, Vite, Express, Fastify, Hono, NestJS, Prisma, Drizzle, FastAPI, Django, Flask).
   - Profiles contribute semantic module role labels (`Page`, `API Route`, `Controller`, `React Hook`, `Middleware`, `Service`, `Data Model`) and Feature Surface discovery rules into `ArchitectureIntent` and `discoverPlatformFeatures()` without coupling `@codemap/air` to any framework runtime.

4. **Dense-Repo Visual Scaling**:
   - Keep World view readable on 500–2,000+ file repositories by automatically compacting dense folder/package cards into summary territory blocks while allowing 1-click Feature Evolution isolation and Folder drill-down.

## Consequences

- **Positive**: Engineers can open any local TS/JS/React/Next.js/Node repo or public GitHub repository live in one click, with zero external runtime dependencies and zero weakening of TypeScript strictness or security boundaries.
- **Trade-off**: GitHub URL cloning relies on local `git` being installed and network access; local folders continue to work 100% offline.
- **Reversibility**: Workspace switching and framework profiles are additive layers; core AIR schemas remain backward compatible.
