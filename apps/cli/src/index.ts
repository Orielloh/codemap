#!/usr/bin/env node
import {
  AnalysisInputError,
  analyzeTypeScript,
  diffArchitectures,
  exportArchitectureMarkdown,
  PolyglotProject,
  reconcileBlueprint,
  renderArchitectureSvg,
  TypeScriptProject,
} from "@codemap/typescript-analysis";
import { readWorkspaceBlueprint } from "./blueprint-io.js";
import { listGitDiffRefs, readGitProjectFiles } from "./git-diff.js";
import { projectPaths, readProject, readSelection } from "./read-selection.js";

const usage =
  "Usage: codemap <repository-id> <path.ts|path.tsx> [...]\n" +
  "       codemap --project <repository-id> [tsconfig.json]\n" +
  "       codemap --diagnostics <repository-id> [tsconfig.json]\n" +
  "       codemap --report <repository-id> [--diff [base-ref]] [--svg] [tsconfig.json]\n" +
  "       codemap --blueprint [repository-id]";

const mode = process.argv[2];
const isBlueprint = mode === "--blueprint";
const isReport = mode === "--report";
const diagnostics = mode === "--diagnostics";
const project = mode === "--project" || diagnostics;
const [repository, ...paths] = process.argv.slice(project || isReport || isBlueprint ? 3 : 2);

function projectResult(repository: string, config: string | undefined) {
  const analysis = new TypeScriptProject(repository, config).analyze(readProject());
  if (!diagnostics) return analysis.index;
  const report = analysis.diagnostics();
  if (report.findings.some((f) => f.rule === "denied")) process.exitCode = 2;
  return { index: analysis.index, report };
}

function reportResult(repository: string, args: readonly string[]): string {
  let wantsDiff = false;
  let wantsSvg = false;
  let baseRef: string | undefined;
  let config: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--svg") {
      wantsSvg = true;
    } else if (arg === "--diff") {
      wantsDiff = true;
      const next = args[i + 1];
      if (next && !next.startsWith("--") && !next.endsWith(".json")) {
        baseRef = next;
        i++;
      }
    } else if (arg && !arg.startsWith("--") && !config) {
      config = arg;
    } else {
      throw new AnalysisInputError(usage);
    }
  }

  const allPaths = projectPaths(".", !config, !config);
  const files = readProject(allPaths);
  const analysis = config
    ? new TypeScriptProject(repository, config).analyze(files)
    : new PolyglotProject(repository).analyze(files);

  const intent = analysis.intent();
  const folders = analysis.folders();
  const catalog = analysis.featureCatalog();

  if (wantsSvg) {
    return `${renderArchitectureSvg(analysis.index, intent, folders)}\n`;
  }

  let diff: ReturnType<typeof diffArchitectures> | undefined;
  if (wantsDiff) {
    const refs = baseRef ? undefined : listGitDiffRefs();
    const chosenBase = baseRef ?? refs?.defaultBase;
    if (!chosenBase) {
      throw new AnalysisInputError("No git base ref available in this directory.");
    }
    const baseSnapshot = readGitProjectFiles(chosenBase);
    const baseAnalysis = config
      ? new TypeScriptProject(repository, config).analyze(baseSnapshot.files)
      : new PolyglotProject(repository).analyze(baseSnapshot.files);
    const boundaries = analysis.diagnostics().boundaries.map(({ from, to, level, reason }) => ({
      from,
      to,
      level,
      reason,
    }));
    diff = diffArchitectures(
      baseAnalysis.index,
      analysis.index,
      baseSnapshot.label,
      refs?.dirty ? "Working tree" : "Current",
      boundaries,
    );
  }

  return `${exportArchitectureMarkdown(analysis.index, intent, folders, catalog.features, diff)}\n`;
}

try {
  if ((mode === "--help" || repository === "--help") && paths.length === 0) {
    process.stdout.write(
      `${usage}\nPaths are relative to the current directory. Use forward slashes.\n`,
    );
  } else if (isBlueprint) {
    const repoName = repository || "project";
    const loaded = readWorkspaceBlueprint(process.cwd());
    if (!loaded.exists || !loaded.blueprint) {
      throw new AnalysisInputError("No codemap.blueprint.json found in the current directory.");
    }
    const allPaths = projectPaths(".", true, true);
    const files = readProject(allPaths);
    const analysis = new PolyglotProject(repoName, undefined, { allowEmpty: true }).analyze(files);
    const reconciliation = reconcileBlueprint(loaded.blueprint, analysis.index);
    if (reconciliation.violations.length > 0) process.exitCode = 2;
    process.stdout.write(
      `${JSON.stringify({ blueprint: loaded.blueprint, reconciliation }, null, 2)}\n`,
    );
  } else if (isReport) {
    if (!repository) throw new AnalysisInputError(usage);
    process.stdout.write(reportResult(repository, paths));
  } else {
    if (!repository || (project ? paths.length > 1 : paths.length === 0))
      throw new AnalysisInputError(usage);
    const snapshot = project
      ? projectResult(repository, paths[0])
      : analyzeTypeScript(repository, readSelection(repository, paths));
    process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
  }
} catch (error) {
  if (error instanceof AnalysisInputError) {
    process.stderr.write(`codemap: ${error.message}\n`);
  } else if (error instanceof Error && "code" in error && "path" in error) {
    process.stderr.write(`codemap: Cannot read ${error.path} (${error.code}).\n`);
  } else {
    throw error;
  }
  process.exitCode = 1;
}
