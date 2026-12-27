import ts from "typescript";

// Successful return is observable for these synchronous Node assertions. Promise assertions
// require evidence of settlement and are deliberately excluded.
const synchronous = new Set([
  "ok",
  "equal",
  "notEqual",
  "strictEqual",
  "notStrictEqual",
  "deepEqual",
  "notDeepEqual",
  "deepStrictEqual",
  "notDeepStrictEqual",
  "throws",
  "doesNotThrow",
  "match",
  "doesNotMatch",
  "ifError",
]);

export function assertionSites(file: ts.SourceFile, checker: ts.TypeChecker) {
  const imports = new Map<ts.Symbol, string>();
  function add(name: ts.Identifier, method: string) {
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol) imports.set(symbol, method);
  }
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !["node:assert", "node:assert/strict"].includes(statement.moduleSpecifier.text)
    )
      continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) add(clause.name, "default");
    const named = clause.namedBindings;
    if (named && ts.isNamespaceImport(named)) add(named.name, "namespace");
    if (named && ts.isNamedImports(named))
      for (const binding of named.elements)
        if (!binding.isTypeOnly) add(binding.name, (binding.propertyName ?? binding.name).text);
  }
  function matches(callee: ts.Expression) {
    const member = ts.isPropertyAccessExpression(callee) ? callee : undefined;
    const base = member?.expression ?? callee;
    if (!ts.isIdentifier(base)) return false;
    const symbol = checker.getSymbolAtLocation(base);
    const name = symbol && imports.get(symbol);
    if (!name) return false;
    if (name === "strict" || name === "default" || name === "namespace")
      return member ? synchronous.has(member.name.text) : name !== "namespace";
    return !member && synchronous.has(name);
  }
  const offsets = new Set<number>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && !ts.isOptionalChain(node) && matches(node.expression))
      offsets.add(node.getStart(file));
    ts.forEachChild(node, visit);
  }
  if (imports.size) visit(file);
  return offsets;
}
