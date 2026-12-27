#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AnalysisInputError,
  planImplementation,
  TypeScriptProject,
  verifyImplementation,
} from "@codemap/typescript-analysis";
import { behavior, testPolicy } from "./behavior.js";
import { captureCopy, check, digest, isolate, portable, rollback } from "./isolation.js";
import { readProject, readSource } from "./read-selection.js";

const usage = [
  "transaction review <repository> <proposal.json> <suite.test.ts> [tsconfig.json]",
  "transaction apply <repository> <proposal.json> <suite.test.ts> [tsconfig.json] --approve <digest>",
  "transaction rollback <workspace-id> <receipt>",
].join("\n");

function message(error: unknown) {
  if (error instanceof AnalysisInputError) return error.message;
  if (error instanceof Error && error.name === "SyntaxError") return "Invalid transaction JSON.";
  if (error instanceof Error && "code" in error)
    return `Transaction I/O failure (${String(error.code)}).`;
  return error instanceof Error ? error.message : "Unexpected transaction failure.";
}

function prepare(repository: string, file: string, suite: string, config: string) {
  portable(file);
  check(file.endsWith(".json"), "Expected a local proposal JSON file.");
  const readDraft = () => readSource(file, 4 * 1024 * 1024).toString("utf8");
  const document = readDraft();
  const files = readProject();
  for (const path of files.keys()) portable(path);
  const project = new TypeScriptProject(repository, config);
  const analysis = project.analyze(files);
  const plan = planImplementation(analysis, files, JSON.parse(document), suite);
  const review = {
    schemaVersion: 1,
    scope: "local-implementation",
    checkout: process.cwd(),
    proposal: digest(document),
    ...plan.review,
    testPolicy,
  };
  const approval = digest(JSON.stringify(review));
  function fresh() {
    check(
      readDraft() === document && project.index(readProject()).revision === analysis.index.revision,
      "Source or proposal changed. Review a fresh transaction.",
    );
  }
  return { files, analysis, plan, review, approval, fresh };
}

function execute(prepared: ReturnType<typeof prepare>, approval: string) {
  check(approval === prepared.approval, "Approval does not match the current transaction.");
  const { analysis, files, review, plan, fresh } = prepared;
  const { repository, config, revision } = analysis.index;
  const authorization = {
    approval,
    approvedAt: new Date().toISOString(),
    repository,
    config,
    revision,
    analyzer: analysis.index.analyzer,
    proposal: review.proposal,
    version: review.version,
    suite: review.suite,
    testPolicy,
  };
  const baseline = behavior(analysis.index, files, review.suite, plan.sources.keys());
  if (!baseline.passed) return { status: "baseline-failed", authorization, baseline };
  fresh();
  const workspace = isolate(files, plan.sources, repository, config, revision, approval);
  const { id, source, receipt } = workspace;
  const audit = {
    schemaVersion: 1,
    scope: "implementation-result",
    authorization,
    id,
    source,
    receipt,
    baseline,
  };
  let structural: ReturnType<typeof verifyImplementation> | undefined;
  let candidate: ReturnType<typeof behavior> | undefined;
  let candidateRevision: string | undefined;
  try {
    writeFileSync(
      join(workspace.root, "approval.json"),
      JSON.stringify({ authorization, receipt, review }, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    workspace.apply();
    const captured = captureCopy(source);
    const updated = new TypeScriptProject(repository, config).analyze(captured);
    candidateRevision = updated.index.revision;
    check(captured.size === files.size, "Unexpected candidate file count.");
    for (const [path, text] of files)
      check(
        captured.get(path) === (plan.sources.get(path) ?? text),
        "Isolated source diverged from the approved edits.",
      );
    structural = verifyImplementation(analysis, updated, plan);
    check(structural.passed, "Structural verification failed.");
    candidate = behavior(updated.index, captured, review.suite, plan.sources.keys());
    check(candidate.passed, "Candidate behavioral verification failed.");
    check(
      baseline.tests &&
        candidate.tests?.identity === baseline.tests.identity &&
        candidate.tests.passed === baseline.tests.passed,
      "The executed test set changed.",
    );
    fresh();
    check(
      new TypeScriptProject(repository, config).index(captureCopy(source)).revision ===
        candidateRevision,
      "Candidate changed during verification.",
    );
    const result = {
      status: "verified-in-isolation",
      ...audit,
      candidateRevision,
      structural,
      candidate,
    };
    writeFileSync(join(workspace.root, "verification.json"), JSON.stringify(result, null, 2), {
      flag: "wx",
      mode: 0o600,
    });
    return result;
  } catch (error) {
    const failure = { ...audit, candidateRevision, structural, candidate, reason: message(error) };
    try {
      const recovery = rollback(id, receipt);
      return { status: "rolled-back", ...failure, recovery };
    } catch (conflict) {
      return { status: "recovery-required", ...failure, recoveryError: message(conflict) };
    }
  }
}

function main(args: string[]) {
  const [action, repository, file, suite] = args;
  if (action === "rollback" && repository && file && args.length === 3)
    return rollback(repository, file);
  const applying = action === "apply";
  const params = applying ? args.slice(0, -2) : args;
  check(
    (applying || action === "review") &&
      repository &&
      file &&
      suite &&
      (params.length === 4 || params.length === 5),
    usage,
  );
  const approval = args.at(-1);
  if (applying)
    check(
      args.at(-2) === "--approve" && approval && /^[a-f0-9]{64}$/.test(approval),
      "Supply --approve with the exact reviewed digest.",
    );
  const prepared = prepare(repository, file, suite, params[4] ?? "tsconfig.json");
  if (!applying)
    return { status: "awaiting-approval", ...prepared.review, approvalDigest: prepared.approval };
  const result = execute(prepared, approval ?? "");
  if (result.status !== "verified-in-isolation")
    process.exitCode = result.status === "recovery-required" ? 3 : 2;
  return result;
}

try {
  process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${JSON.stringify({ error: message(error) })}\n`);
  process.exitCode = process.argv[2] === "rollback" ? 3 : 1;
}
