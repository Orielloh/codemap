import { type DiagnosticPolicy, within } from "./diagnostics.js";
import { directoryOf, type FolderAnalysis } from "./folders.js";
import type { ArchitectureIntent } from "./intent.js";
import type { IndexedModule, ProjectIndex } from "./project.js";

export interface BoundaryRule {
  readonly from: string;
  readonly to: string;
  readonly level: "required" | "advisory";
  readonly reason: string;
}

export interface BoundaryViolation {
  readonly ruleIndex: number;
  readonly rule: BoundaryRule;
  readonly linkId: string;
  readonly fromId: string;
  readonly fromPath: string;
  readonly toId: string;
  readonly toPath: string;
  readonly specifier: string;
}

export interface EvaluatedGuardrail {
  readonly ruleIndex: number;
  readonly rule: BoundaryRule;
  readonly matchCount: number;
  readonly status: "clean" | "violated";
  readonly violations: readonly BoundaryViolation[];
}

export interface GuardrailReport {
  readonly repository: string;
  readonly revision: string;
  readonly provenance: "deterministic";
  readonly rules: readonly EvaluatedGuardrail[];
  readonly violations: readonly BoundaryViolation[];
  readonly requiredViolations: number;
  readonly advisoryViolations: number;
}

export interface SuggestedGuardrail extends BoundaryRule {
  readonly template: string;
  readonly currentViolations: number;
}

function normalizeScope(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+|\/+$/g, "");
  return cleaned || ".";
}

function matchesScope(filePath: string, scope: string): boolean {
  const norm = normalizeScope(scope);
  if (norm === ".") return true;
  return within(filePath, norm);
}

/**
 * Deterministically evaluates architectural boundary rules against a ProjectIndex
 * using the exact same `within` semantics as `diagnose()`.
 */
export function evaluateGuardrails(
  index: ProjectIndex,
  rules: readonly BoundaryRule[],
): GuardrailReport {
  const byId = new Map<string, IndexedModule>(index.modules.map((m) => [m.id, m]));
  const allViolations: BoundaryViolation[] = [];
  const evaluated: EvaluatedGuardrail[] = [];

  rules.forEach((rawRule, ruleIndex) => {
    const rule: BoundaryRule = {
      from: normalizeScope(rawRule.from),
      to: normalizeScope(rawRule.to),
      level: rawRule.level,
      reason: rawRule.reason.trim() || `${rawRule.from} must not import ${rawRule.to}.`,
    };
    const ruleViolations: BoundaryViolation[] = [];

    for (const mod of index.modules) {
      if (!matchesScope(mod.path, rule.from)) continue;
      for (const dep of mod.dependencies) {
        if (!dep.target || dep.target === mod.id) continue;
        const target = byId.get(dep.target);
        if (!target) continue;
        if (!matchesScope(target.path, rule.to)) continue;
        const violation: BoundaryViolation = {
          ruleIndex,
          rule,
          linkId: dep.id,
          fromId: mod.id,
          fromPath: mod.path,
          toId: target.id,
          toPath: target.path,
          specifier: dep.specifier,
        };
        ruleViolations.push(violation);
        allViolations.push(violation);
      }
    }

    evaluated.push({
      ruleIndex,
      rule,
      matchCount: ruleViolations.length,
      status: ruleViolations.length === 0 ? "clean" : "violated",
      violations: ruleViolations,
    });
  });

  const requiredViolations = allViolations.filter((v) => v.rule.level === "required").length;
  const advisoryViolations = allViolations.filter((v) => v.rule.level === "advisory").length;

  return {
    repository: index.repository,
    revision: index.revision,
    provenance: "deterministic",
    rules: evaluated,
    violations: allViolations,
    requiredViolations,
    advisoryViolations,
  };
}

/**
 * Automatically proposes clean, repo-tailored starter architectural guardrails
 * based on detected layers (foundations, engines, apps), UI/DB folders, and test isolation.
 */
export function suggestStarterGuardrails(
  index: ProjectIndex,
  intent: ArchitectureIntent,
  folders: FolderAnalysis,
  existingRules: readonly BoundaryRule[] = [],
  limit = 6,
): readonly SuggestedGuardrail[] {
  const existingKeys = new Set(
    existingRules.map((r) => `${normalizeScope(r.from)}\0${normalizeScope(r.to)}`),
  );
  const candidates: (BoundaryRule & { template: string; priority: number })[] = [];
  const seen = new Set<string>();

  const propose = (
    from: string,
    to: string,
    level: "required" | "advisory",
    reason: string,
    template: string,
    priority: number,
  ) => {
    const f = normalizeScope(from);
    const t = normalizeScope(to);
    if (!f || !t || f === t || f === "." || t === ".") return;
    const key = `${f}\0${t}`;
    if (existingKeys.has(key) || seen.has(key)) return;
    seen.add(key);
    candidates.push({ from: f, to: t, level, reason, template, priority });
  };

  const groups = Object.values(intent.groups);
  const foundations = groups.filter((g) => g.kind === "foundation");
  const engines = groups.filter((g) => g.kind === "engine");
  const apps = groups.filter((g) => g.kind === "app");
  const tests = groups.filter((g) => g.kind === "tests");

  // 1. Core foundations must never depend on apps
  for (const f of foundations) {
    for (const a of apps) {
      propose(
        f.key,
        a.key,
        "required",
        `Core foundation ${f.name} must remain independent of application ${a.name}.`,
        "Foundation isolation",
        100,
      );
    }
  }

  // 2. Domain/analysis engines must not depend on apps
  for (const e of engines) {
    for (const a of apps) {
      propose(
        e.key,
        a.key,
        "required",
        `Core engine ${e.name} must not import application layer ${a.name}.`,
        "Layer direction",
        90,
      );
    }
  }

  // 3. Sibling apps stay decoupled
  for (let i = 0; i < apps.length; i++) {
    for (let j = i + 1; j < apps.length; j++) {
      const a = apps[i];
      const b = apps[j];
      if (!a || !b) continue;
      propose(
        a.key,
        b.key,
        "required",
        `Keep applications ${a.name} and ${b.name} decoupled; share via packages instead.`,
        "App isolation",
        85,
      );
    }
  }

  // 4. UI folders must not import database/model/persistence folders directly
  const uiFolders = folders.folderOrder.filter((f) =>
    /(^|\/)(ui|components?|pages?|views?|screens?|frontend|client)(\/|$)/i.test(f),
  );
  const dbFolders = folders.folderOrder.filter((f) =>
    /(^|\/)(db|database|prisma|drizzle|models?|repositories?|persistence|sql)(\/|$)/i.test(f),
  );
  for (const ui of uiFolders.slice(0, 2)) {
    for (const db of dbFolders.slice(0, 2)) {
      if (within(ui, db) || within(db, ui)) continue;
      propose(
        ui,
        db,
        "required",
        `UI folder ${ui}/ should talk through services or API routes rather than importing ${db}/ directly.`,
        "UI → Data isolation",
        95,
      );
    }
  }

  // 5. Production groups must never import tests
  for (const t of tests.slice(0, 1)) {
    for (const prod of [...foundations, ...engines, ...apps].slice(0, 2)) {
      propose(
        prod.key,
        t.key,
        "required",
        `Production code in ${prod.name} must not import test modules from ${t.name}.`,
        "Test isolation",
        80,
      );
    }
  }

  // Evaluate all candidates in one deterministic pass
  const evaluated = evaluateGuardrails(index, candidates);
  return candidates
    .map((c, idx) => ({
      from: c.from,
      to: c.to,
      level: c.level,
      reason: c.reason,
      template: c.template,
      currentViolations: evaluated.rules[idx]?.matchCount ?? 0,
      priority: c.priority,
    }))
    .sort((a, b) => a.currentViolations - b.currentViolations || b.priority - a.priority)
    .slice(0, limit)
    .map(({ priority: _, ...rest }) => rest);
}

/**
 * Formats boundary guardrails into a valid `codemap.json` policy file compatible with
 * `codemap --diagnostics` and CI enforcement.
 */
export function formatCodemapPolicyJson(
  rules: readonly BoundaryRule[],
  existing?: Partial<DiagnosticPolicy>,
): string {
  const payload = {
    version: 1,
    boundaries: rules.map((r) => ({
      from: normalizeScope(r.from),
      to: normalizeScope(r.to),
      level: r.level,
      reason: r.reason.trim() || `${r.from} must not import ${r.to}.`,
    })),
    ...(existing?.workflows?.length ? { workflows: existing.workflows } : {}),
    ...(existing?.roles?.length ? { roles: existing.roles } : {}),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/**
 * Helper to derive a clean folder/package scope from a module path when creating a rule
 * from a clicked arrow on the map.
 */
export function defaultScopeForPath(path: string): string {
  const parts = path.split("/");
  if (parts.length >= 2 && (parts[0] === "packages" || parts[0] === "apps")) {
    return `${parts[0]}/${parts[1]}`;
  }
  const dir = directoryOf(path);
  return dir === "." ? path : dir;
}
