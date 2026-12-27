import { executionLimit, readExecution, timeline } from "@codemap/air";
import { emitProbedSuite } from "./evaluation.js";
import { emitSuite } from "./implementation.js";
import { AnalysisInputError } from "./input.js";
import type { TypeScriptProject } from "./project.js";

export function prepareExecution(
  analysis: ReturnType<TypeScriptProject["analyze"]>,
  files: ReadonlyMap<string, string>,
  entry: string,
  suite: string,
) {
  const { index } = analysis;
  const trace = analysis.trace({ entry, direction: "forward" });
  const points = trace.steps.flatMap((step, slot) => {
    if (
      step.kind === "boundary" ||
      step.kind === "unresolved" ||
      step.kind === "parameter" ||
      (step.kind === "decision" && !step.predicate)
    )
      return [];
    return [{ step, slot }];
  });
  const { runtime, cases, identity } = emitProbedSuite(analysis, files, suite, points, true);
  const reference = emitSuite(index, files, suite);
  const { repository, revision, analyzer, config } = index;
  const context = {
    schemaVersion: 1,
    scope: "runtime-execution",
    repository,
    revision,
    analyzer,
    config,
    entry,
    suite,
    identity,
    operations: trace.steps.map((step) => step.id),
  };
  const review = { ...context, cases, eventLimit: executionLimit, truncated: trace.truncated };
  function report(node: string, recordedAt: string, outcomes: unknown, records: unknown) {
    if (
      !Array.isArray(outcomes) ||
      !Array.isArray(records) ||
      outcomes.length !== cases.length ||
      records.length !== cases.length
    )
      throw new AnalysisInputError("Missing runtime cases.");
    const executions = cases.map((item, i) => {
      const row: unknown = records[i];
      if (!row || typeof row !== "object")
        throw new AnalysisInputError("Missing runtime observations.");
      return { ...row, ...item, status: outcomes[i] };
    });
    const execution = readExecution(
      { ...context, node, recordedAt, cases: executions },
      index,
      trace,
    );
    return {
      ...execution,
      truncated: trace.truncated,
      summaries: execution.cases.map((item) => timeline(trace, item).summary),
    };
  }
  return { review, runtime, reference, report };
}
