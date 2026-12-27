import ts from "typescript";
import { AnalysisInputError } from "./input.js";

export function* staticDeclarations(source: ts.SourceFile) {
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    const literal = node.moduleSpecifier;
    if (!literal || !ts.isStringLiteral(literal)) continue;
    const typeOnly = ts.isImportDeclaration(node)
      ? node.importClause?.isTypeOnly === true
      : node.isTypeOnly;
    yield { node, literal, typeOnly };
  }
}

export function checkSyntax(program: ts.Program, displayPath: (path: string) => string) {
  const [error] = program.getSyntacticDiagnostics();
  if (!error) return;
  const { line, character } = error.file.getLineAndCharacterOfPosition(error.start);
  throw new AnalysisInputError(
    `Invalid syntax in ${displayPath(error.file.fileName)}:${line + 1}:${character + 1} (TS${error.code})`,
  );
}
