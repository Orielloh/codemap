#!/usr/bin/env node
import {
  AnalysisInputError,
  analyzeTypeScript,
  TypeScriptProject,
} from "@codemap/typescript-analysis";
import { readProject, readSelection } from "./read-selection.js";

const usage =
  "Usage: codemap <repository-id> <path.ts|path.tsx> [...]\n       codemap --project <repository-id> [tsconfig.json]\n       codemap --diagnostics <repository-id> [tsconfig.json]";
const diagnostics = process.argv[2] === "--diagnostics";
const project = process.argv[2] === "--project" || diagnostics;
const [repository, ...paths] = process.argv.slice(project ? 3 : 2);

function projectResult(repository: string, config: string | undefined) {
  const analysis = new TypeScriptProject(repository, config).analyze(readProject());
  if (!diagnostics) return analysis.index;
  const report = analysis.diagnostics();
  if (report.findings.some((f) => f.rule === "denied")) process.exitCode = 2;
  return { index: analysis.index, report };
}

try {
  if (repository === "--help" && paths.length === 0) {
    process.stdout.write(
      `${usage}\nPaths are relative to the current directory. Use forward slashes.\n`,
    );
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
