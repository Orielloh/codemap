import {
  type IndexedModule,
  type IndexedSymbol,
  type ModuleDependency,
  moduleId,
  symbolId,
} from "@codemap/air";
import ts from "typescript";
import { relativePath } from "./configuration.js";
import type { buildProgram } from "./project-program.js";
import { staticDeclarations } from "./static-declarations.js";

const range = (node: ts.Node) => ({ start: node.getStart(), end: node.end });
type Resolve = (symbol: ts.Symbol | undefined) => string | null;

function declarations(file: ts.SourceFile, id: string, ids: Map<ts.Node, string>) {
  const symbols = new Map<
    string,
    { name: string; id: string; declarations: IndexedSymbol["declarations"][number][] }
  >();
  function record(node: ts.Node, key: string) {
    const canonical = symbolId(id, key);
    const entry = symbols.get(key) ?? { name: key, id: canonical, declarations: [] };
    ids.set(node, canonical);
    entry.declarations.push({ kind: ts.SyntaxKind[node.kind], range: range(node) });
    symbols.set(key, entry);
  }
  function binding(node: ts.VariableDeclaration | ts.BindingElement) {
    if (ts.isIdentifier(node.name)) {
      record(node, node.name.text);
      return;
    }
    for (const child of node.name.elements) {
      if (ts.isBindingElement(child)) binding(child);
    }
  }
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const variable of statement.declarationList.declarations) binding(variable);
    } else if (
      ts.isExportAssignment(statement) &&
      !statement.isExportEquals &&
      !ts.isIdentifier(statement.expression)
    ) {
      record(statement, "default");
    } else if (
      (ts.isClassDeclaration(statement) || ts.isFunctionDeclaration(statement)) &&
      !statement.name
    ) {
      record(statement, "default");
    } else if (
      ts.isDeclarationStatement(statement) &&
      statement.name &&
      ts.isIdentifier(statement.name) &&
      !ts.isImportEqualsDeclaration(statement)
    ) {
      record(statement, statement.name.text);
      if (
        ts.isClassDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isEnumDeclaration(statement)
      ) {
        for (const member of statement.members) {
          if (!member.name || !ts.isIdentifier(member.name)) continue;
          const separator =
            ts.isClassDeclaration(statement) &&
            !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static)
              ? "#"
              : ".";
          record(member, statement.name.text + separator + member.name.text);
        }
      }
    }
  }
  return [...symbols.values()];
}

function dependencies(
  id: string,
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  resolve: Resolve,
  moduleTarget: (literal: ts.StringLiteralLike) => string | null,
) {
  const dependencies: ModuleDependency[] = [];
  for (const { node, literal, typeOnly } of staticDeclarations(file)) {
    const isImport = ts.isImportDeclaration(node);
    const bindings: ModuleDependency["bindings"][number][] = [];
    function add(name: ts.ModuleExportName, explicitType = false) {
      bindings.push({
        name: name.text,
        range: range(name),
        typeOnly: typeOnly || explicitType,
        target: resolve(checker.getSymbolAtLocation(name)),
      });
    }
    if (isImport && node.importClause?.name) add(node.importClause.name);
    const clause = isImport ? node.importClause?.namedBindings : node.exportClause;
    if (clause) {
      if (ts.isNamespaceImport(clause) || ts.isNamespaceExport(clause)) add(clause.name);
      else for (const specifier of clause.elements) add(specifier.name, specifier.isTypeOnly);
    }
    dependencies.push({
      id: `${id}@${node.getStart()}`,
      kind: isImport ? "import" : "re-export",
      specifier: literal.text,
      range: range(node),
      typeOnly,
      target: moduleTarget(literal),
      bindings,
    });
  }
  return dependencies;
}

function references(file: ts.SourceFile, checker: ts.TypeChecker, resolve: Resolve) {
  const results: IndexedModule["references"][number][] = [];
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isIdentifier(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const target = resolve(symbol);
      if (target && !symbol?.declarations?.some((declaration) => declaration === node.parent))
        results.push({ range: range(node), target });
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return results;
}

export function indexModules(
  repository: string,
  { program, owner, resolutions }: ReturnType<typeof buildProgram>,
  signal?: AbortSignal,
) {
  const checker = program.getTypeChecker();
  const ids = new Map<ts.Node, string>();
  const moduleIds = new Map<string, string>();
  const files = [...program.getSourceFiles()].sort((a, b) =>
    a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0,
  );
  // Register definitions before following aliases so cycles and file order do not affect resolution.
  const definitions = files.map((file) => {
    signal?.throwIfAborted();
    const path = relativePath(file.fileName);
    const id = moduleId(repository, path);
    const symbol = checker.getSymbolAtLocation(file);
    ids.set(file, id);
    moduleIds.set(file.fileName, id);
    const symbols = declarations(file, id, ids);
    return { file, path, id, symbol, symbols };
  });
  const resolve: Resolve = (symbol) => {
    if (!symbol) return null;
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    let identity: string | null = null;
    for (const declaration of target.declarations ?? []) {
      const candidate = ids.get(declaration);
      if (!candidate || (identity !== null && identity !== candidate)) return null;
      identity = candidate;
    }
    return identity;
  };
  const moduleTarget = (literal: ts.StringLiteralLike) => {
    const path = resolutions.get(literal)?.resolvedFileName;
    return path ? (moduleIds.get(path) ?? null) : null;
  };
  const modules = definitions.map(({ file, path, id, symbol, symbols }) => {
    signal?.throwIfAborted();
    const exports = symbol
      ? checker.getExportsOfModule(symbol).map((item) => ({
          name: item.name,
          target: resolve(item),
        }))
      : [];
    return {
      path,
      id,
      length: file.text.length,
      config: relativePath(owner(file.fileName).path),
      symbols,
      exports,
      dependencies: dependencies(id, file, checker, resolve, moduleTarget),
      references: references(file, checker, resolve),
    };
  });
  return { modules, ids, resolve, checker };
}
