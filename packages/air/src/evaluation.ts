import type { AnalysisContext, ProjectIndex, SourceRange } from "./project.js";
import type { FunctionTrace, Step } from "./trace.js";

export interface EvaluationCase {
  readonly range: SourceRange;
  readonly line: number;
  readonly hits: readonly number[];
  readonly assertions: readonly number[];
}

export interface Evaluation extends AnalysisContext {
  readonly schemaVersion: 1;
  readonly scope: "functionality-evaluation";
  readonly status: "passed";
  readonly entry: string;
  readonly config: string;
  readonly suite: string;
  readonly node: string;
  readonly recordedAt: string;
  readonly baseline: string;
  readonly instrumented: string;
  readonly targets: readonly string[];
  readonly cases: readonly EvaluationCase[];
}

export const evaluationCaseLimit = 64;

function outcomes(step: Step) {
  switch (step.kind) {
    case "decision":
      if (step.predicate === "truthy") return ["true", "false"];
      if (step.predicate === "nullish") return ["nullish", "present"];
      return [];
    case "entry":
      return ["entered"];
    case "call":
      return ["call returned"];
    case "throw":
      return ["throw reached"];
    case "return":
      return ["return reached"];
    case "write":
      return ["write completed"];
    default:
      return [];
  }
}

export function evaluationPlan(trace: FunctionTrace) {
  if (trace.direction !== "forward" || trace.slice !== null)
    throw new Error("Coverage requires a full forward query.");
  const targets: { id: string; step: Step; outcome: string }[] = [];
  const unknown: Step[] = [];
  for (const step of trace.steps) {
    const labels = outcomes(step);
    for (const outcome of labels) targets.push({ id: `${step.id}/${outcome}`, step, outcome });
    if (
      step.kind === "unresolved" ||
      step.kind === "boundary" ||
      (step.kind === "decision" && !labels.length)
    )
      unknown.push(step);
  }
  if (targets[0]?.step.kind !== "entry" || targets[0].step.symbol !== trace.entry)
    throw new Error("Missing functionality entry.");
  return { targets, unknown, truncated: trace.truncated };
}

export function evaluationPrompt(step: Step, outcome?: string) {
  switch (step.kind) {
    case "decision":
      return outcome
        ? `Exercise the ${outcome} path and assert its result and side effects.`
        : "Exercise the exceptional, default or iteration path and check the exit condition.";
    case "entry":
      return "Invoke this implementation through its public entry and assert its contract.";
    case "call":
      return "Check the collaborator’s inputs and result, including denial or failure.";
    case "throw":
      return "Trigger this failure, assert the error and check that protected state is unchanged.";
    case "write":
      return "Assert the state before and after this change and check a retry.";
    case "return":
      return "Reach this exit and check the returned value against the contract.";
    case "boundary":
      return "Invoke the nested implementation explicitly and verify its effects.";
    default:
      return "Record the actual dispatch target and verify the expected and fallback behaviors.";
  }
}

type Plan = ReturnType<typeof evaluationPlan>;

export function coverageFor(plan: Plan, cases: readonly EvaluationCase[], selected?: number) {
  const byTarget = plan.targets.map((): number[] => []);
  const entryCases: number[] = [];
  for (const [index, item] of cases.entries()) {
    // The first operation of every forward query is its entry.
    if (!item.hits.includes(0) || (selected !== undefined && selected !== index)) continue;
    entryCases.push(index);
    for (const hit of item.hits) byTarget[hit]?.push(index);
  }
  const observed = byTarget.filter((hits) => hits.length > 0).length;
  const gaps = plan.targets.flatMap(({ step, id, outcome }, i) =>
    byTarget[i]?.length ? [] : [{ id, check: evaluationPrompt(step, outcome) }],
  );
  for (const step of plan.unknown) gaps.push({ id: step.id, check: evaluationPrompt(step) });
  const unchecked = entryCases.filter((i) => !cases[i]?.assertions.length);
  for (const i of unchecked)
    gaps.push({
      id: `case:${i}`,
      check:
        "No supported assertion completed in this case. Verify the expected behavior or review custom checks.",
    });
  return {
    byTarget,
    entryCases,
    unchecked,
    observed,
    missing: plan.targets.length - observed,
    gaps,
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Imported observations have no authority over the index. Reconstruct the denominator locally.
export function readEvaluation(
  input: unknown,
  index: ProjectIndex,
  trace: FunctionTrace,
): Evaluation {
  if (!record(input)) throw new Error("Expected an evaluation report.");
  const {
    schemaVersion,
    scope,
    repository,
    revision,
    analyzer,
    config,
    entry,
    suite,
    node,
    recordedAt,
    baseline,
    instrumented,
    targets,
    cases,
  } = input;
  if (
    schemaVersion !== 1 ||
    scope !== "functionality-evaluation" ||
    repository !== index.repository ||
    revision !== index.revision ||
    analyzer !== index.analyzer ||
    config !== index.config ||
    entry !== trace.entry ||
    trace.revision !== revision ||
    trace.repository !== repository ||
    trace.analyzer !== analyzer
  )
    throw new Error("Report does not match this functionality and indexed revision.");
  const file = index.modules.find((module) => module.path === suite);
  const plan = evaluationPlan(trace);
  if (
    input["status"] !== "passed" ||
    !file ||
    typeof suite !== "string" ||
    !/\.(test|spec)\.ts$/.test(suite) ||
    typeof node !== "string" ||
    !/^v24\.\d+\.\d+$/.test(node) ||
    typeof recordedAt !== "string" ||
    !Number.isFinite(Date.parse(recordedAt)) ||
    new Date(recordedAt).toISOString() !== recordedAt ||
    typeof baseline !== "string" ||
    !/^[a-f0-9]{64}$/.test(baseline) ||
    baseline !== instrumented ||
    !Array.isArray(targets) ||
    targets.length !== plan.targets.length ||
    !plan.targets.every((target, i) => target.id === targets[i]) ||
    !Array.isArray(cases) ||
    cases.length < 1 ||
    cases.length > evaluationCaseLimit
  )
    throw new Error("Invalid evaluation metadata or test evidence.");
  let previous = 0;
  const checked = cases.map((item: unknown) => {
    if (!record(item) || !record(item["range"])) throw new Error("Invalid test declaration.");
    const {
      range: { start, end },
      line,
      hits,
      assertions,
    } = item;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < previous ||
      end <= start ||
      end > file.length ||
      typeof line !== "number" ||
      !Number.isInteger(line) ||
      line < 1 ||
      line > start + 1 ||
      !Array.isArray(assertions) ||
      new Set(assertions).size !== assertions.length ||
      !assertions.every(
        (site: unknown) =>
          typeof site === "number" && Number.isInteger(site) && site >= start && site < end,
      ) ||
      !Array.isArray(hits) ||
      hits.length > targets.length ||
      new Set(hits).size !== hits.length ||
      !hits.every(
        (slot: unknown) =>
          typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot < targets.length,
      )
    )
      throw new Error("Invalid test range or observation.");
    previous = end;
    return { range: { start, end }, line, hits, assertions };
  });
  return {
    schemaVersion,
    scope,
    status: "passed",
    repository,
    revision,
    analyzer,
    config,
    entry,
    suite,
    node,
    recordedAt,
    baseline,
    instrumented,
    targets,
    cases: checked,
  };
}
