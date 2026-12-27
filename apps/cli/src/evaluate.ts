#!/usr/bin/env node
import {
  AnalysisInputError,
  prepareEvaluation,
  prepareExecution,
  TypeScriptProject,
} from "@codemap/typescript-analysis";
import { behavior, runSuite, runtimeOutputBytes, testPolicy } from "./behavior.js";
import { check, digest, portable } from "./isolation.js";
import { readProject } from "./read-selection.js";

function evaluate(args: string[]) {
  const capture = args[0] === "--runtime";
  if (capture) args = args.slice(1);
  const running = args.at(-2) === "--approve";
  const params = running ? args.slice(0, -2) : args;
  const [repository, entry, suite, config] = params;
  check(
    repository && entry && suite && params.length <= 4,
    "evaluate [--runtime] <repository> <entry-id> <suite.test.ts> [tsconfig.json] [--approve <digest>]",
  );
  portable(suite);
  const files = readProject();
  const project = new TypeScriptProject(repository, config);
  const analysis = project.analyze(files);
  function fresh() {
    check(
      project.index(readProject()).revision === analysis.index.revision,
      "Inputs changed during evaluation. Review again.",
    );
  }
  if (capture) {
    const plan = prepareExecution(analysis, files, entry, suite);
    const review = {
      ...plan.review,
      checkout: process.cwd(),
      emission: digest(JSON.stringify([...plan.runtime])),
      testPolicy: { ...testPolicy, maxOutputBytes: runtimeOutputBytes },
      execution:
        "Run trusted tests twice, including reproducible failures. Record operation timing, CPU usage, state sites and opaque error IDs.",
    };
    const approvalDigest = digest(JSON.stringify(review));
    if (!running) return { status: "awaiting-approval", review, approvalDigest };
    check(args.at(-1) === approvalDigest, "Approval does not match this runtime plan.");
    const reference = runSuite(plan.reference, suite, { events: 0 });
    const baseline = reference.tests;
    check(
      baseline &&
        !baseline.skipped &&
        baseline.identity === review.identity &&
        (reference.passed || baseline.failed > 0),
      "Baseline did not complete the reviewed test set.",
    );
    fresh();
    const result = runSuite(plan.runtime, suite, { events: review.eventLimit });
    const measured = result.tests;
    check(
      measured &&
        !measured.skipped &&
        measured.identity === review.identity &&
        (result.passed || measured.failed > 0) &&
        JSON.stringify(baseline.outcomes) === JSON.stringify(measured.outcomes),
      "Instrumentation changed the test outcomes or failed to complete.",
    );
    fresh();
    const output = plan.report(
      process.version,
      new Date().toISOString(),
      measured.outcomes,
      measured.records,
    );
    if (measured.failed) process.exitCode = 2;
    return output;
  }
  const plan = prepareEvaluation(analysis, files, entry, suite);
  const review = {
    ...plan.review,
    checkout: process.cwd(),
    emission: digest(JSON.stringify([...plan.runtime])),
    testPolicy,
    execution: "Two trusted runs in isolated emissions. The second records per-test observations.",
  };
  const approvalDigest = digest(JSON.stringify(review));
  if (!running) return { status: "awaiting-approval", review, approvalDigest };
  check(args.at(-1) === approvalDigest, "Approval does not match this evaluation. Review again.");
  const baseline = behavior(analysis.index, files, suite, []);
  if (!baseline.passed || !baseline.tests || baseline.tests.passed !== review.cases.length) {
    process.exitCode = 2;
    return {
      status: "baseline-rejected",
      reason: baseline.reason ?? "Expected only the reviewed top-level cases.",
      tests: baseline.tests,
    };
  }
  const measured = runSuite(plan.runtime, suite, "coverage");
  if (
    !measured.passed ||
    !measured.tests ||
    measured.tests.identity !== baseline.tests.identity ||
    measured.tests.passed !== baseline.tests.passed
  ) {
    process.exitCode = 2;
    return {
      status: "measurement-rejected",
      reason: measured.reason ?? "Test identities changed.",
    };
  }
  fresh();
  return plan.report(
    process.version,
    new Date().toISOString(),
    baseline.tests.identity,
    measured.tests.identity,
    measured.tests.observations,
  );
}

try {
  process.stdout.write(`${JSON.stringify(evaluate(process.argv.slice(2)), null, 2)}\n`);
} catch (error) {
  const message =
    error instanceof AnalysisInputError
      ? error.message
      : "Evaluation unavailable. Check inputs, file access and test observations.";
  process.stderr.write(`${JSON.stringify({ error: message })}\n`);
  process.exitCode = 1;
}
