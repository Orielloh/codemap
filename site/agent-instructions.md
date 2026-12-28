# Using CodeMap in This Repository

This repository uses **CodeMap** for deterministic static architecture intelligence, refactoring simulation, boundary guardrails, and greenfield blueprints.

## Required Agent Habits

- **Orient deterministically first:** Before searching blindly across files, call `codemap_overview` to understand packages, folder cohesion, and platform features. Use `codemap_feature_map` to trace a feature from foundations to user surface.
- **Check blast radius before editing shared code:** Call `codemap_impact` on a module or symbol before changing public signatures or exports.
- **Simulate folder refactors before moving files:** Call `codemap_plan_move` to verify cohesion gains and get exact relative import rewrites before moving files on disk.
- **Co-design new architectures before writing code:** When starting a new subsystem or greenfield project, create or update `codemap.blueprint.json` using `codemap_blueprint_upsert` (defining layers, planned modules, planned functions, supply links, and boundary guardrails) so the user can review the visual map live.
- **Verify after every increment:** Run `codemap_diagnostics` (and `codemap_blueprint_verify` when `codemap.blueprint.json` exists) to confirm zero boundary violations, zero unintended circular dependencies, and zero unplanned drift.
- **Never fabricate architecture claims:** Ground every dependency, caller, or boundary statement in CodeMap's deterministic output or direct source inspection.
