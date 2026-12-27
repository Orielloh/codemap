import { type Guard, type Operation, type Step, traceLimit } from "@codemap/air";
import ts from "typescript";

export type Body =
  ts.FunctionDeclaration | ts.MethodDeclaration | ts.ArrowFunction | ts.FunctionExpression;

export function implementation(node: ts.Node): Body | undefined {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body) return node;
  if (
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    node.parent.flags & ts.NodeFlags.Const
  ) {
    const value = node.initializer;
    if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) return value;
  }
  if (
    ts.isExportAssignment(node) &&
    (ts.isArrowFunction(node.expression) || ts.isFunctionExpression(node.expression))
  )
    return node.expression;
  return undefined;
}

function exits(node: ts.Statement): boolean {
  if (ts.isBlock(node)) return node.statements.some(exits);
  return (
    ts.isReturnStatement(node) ||
    ts.isThrowStatement(node) ||
    (ts.isIfStatement(node) &&
      !!node.elseStatement &&
      exits(node.thenStatement) &&
      exits(node.elseStatement))
  );
}

type CallTarget = (call: ts.CallExpression) => string | undefined;

// Registering a callback does not invoke its body.
function boundary(node: ts.Node) {
  return ts.isFunctionLike(node) || ts.isClassLike(node);
}

export function operations(
  symbol: string,
  fn: Body,
  checker: ts.TypeChecker,
  target: CallTarget,
  signal?: AbortSignal,
): Step[] {
  const steps: Step[] = [];
  const bindings = new Map<ts.Symbol, string[]>();
  const source = fn.getSourceFile();
  function storage(name: ts.Node) {
    if (!ts.isIdentifier(name)) return {};
    const declaration = checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (
      !declaration ||
      declaration.getSourceFile() !== source ||
      !(ts.isVariableDeclaration(declaration) || ts.isParameter(declaration))
    )
      return {};
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      ts.isVariableStatement(declaration.parent.parent) &&
      ts.isSourceFile(declaration.parent.parent.parent)
    )
      return { storage: { scope: "module" as const, offset: declaration.getStart(source) } };
    if (declaration.pos >= fn.pos && declaration.end <= fn.end)
      return { storage: { scope: "local" as const, offset: declaration.getStart(source) } };
    return {};
  }
  const make = (node: ts.Node, operation: Operation, guards: Guard[], inputs: string[] = []) => {
    const start = node.getStart(source);
    const id = `${symbol}@${start}-${node.end}:${operation.kind}`;
    const label =
      source.text
        .slice(start, Math.min(node.end, start + 92))
        .split(/\r?\n/)[0]
        ?.trim() ?? "";
    steps.push({
      ...operation,
      symbol,
      id,
      range: { start, end: node.end },
      label,
      guards,
      inputs: [...new Set(inputs)],
    });
    return id;
  };
  function bind(name: ts.BindingName, id: string) {
    if (ts.isIdentifier(name)) {
      const variable = checker.getSymbolAtLocation(name);
      if (variable) bindings.set(variable, [id]);
    } else {
      for (const child of name.elements) if (ts.isBindingElement(child)) bind(child.name, id);
    }
  }
  function condition(
    expression: ts.Expression,
    guards: Guard[],
    predicate: "truthy" | "nullish" | null = "truthy",
  ) {
    const id = make(
      expression,
      { kind: "decision", ...(predicate ? { predicate } : {}) },
      guards,
      visit(expression, guards),
    );
    return { id, branch: (branch: string) => [...guards, { decision: id, branch }] };
  }
  function branchPath(statement: ts.IfStatement, guards: Guard[]) {
    const { branch } = condition(statement.expression, guards);
    visit(statement.thenStatement, branch("true"));
    if (statement.elseStatement) visit(statement.elseStatement, branch("false"));
    const yes = exits(statement.thenStatement);
    const no = statement.elseStatement && exits(statement.elseStatement);
    if (yes && no) return;
    return yes || no ? branch(yes ? "false" : "true") : guards;
  }
  function block(node: ts.Block, guards: Guard[]) {
    let path = guards;
    for (const statement of node.statements) {
      if (steps.length > traceLimit) break;
      if (ts.isIfStatement(statement)) {
        const next = branchPath(statement, path);
        if (!next) break;
        path = next;
      } else {
        visit(statement, path);
        if (ts.isThrowStatement(statement) || ts.isReturnStatement(statement)) break;
      }
    }
  }
  function visit(node: ts.Node, guards: Guard[]): string[] {
    if (steps.length > traceLimit || ts.isTypeNode(node)) return [];
    signal?.throwIfAborted();
    if (boundary(node)) return [make(node, { kind: "boundary" }, guards)];
    if (ts.isBlock(node)) {
      block(node, guards);
      return [];
    }
    if (ts.isIdentifier(node)) {
      const ref = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      const input = ref && bindings.get(ref);
      return input ?? [];
    }
    if (ts.isIfStatement(node)) {
      branchPath(node, guards);
      return [];
    }
    if (ts.isParameter(node) && node.initializer) {
      const decision = make(node.name, { kind: "decision" }, guards);
      const inputs = visit(node.initializer, [...guards, { decision, branch: "default" }]);
      const id = make(node, { kind: "parameter" }, guards, [decision, ...inputs]);
      bind(node.name, id);
      return [id];
    }
    if (ts.isConditionalExpression(node)) {
      const { id, branch } = condition(node.condition, guards);
      return [
        id,
        ...visit(node.whenTrue, branch("true")),
        ...visit(node.whenFalse, branch("false")),
      ];
    }
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        const { id, branch } = condition(
          node.left,
          guards,
          op === ts.SyntaxKind.QuestionQuestionToken ? "nullish" : "truthy",
        );
        const path = branch(
          op === ts.SyntaxKind.AmpersandAmpersandToken
            ? "true"
            : op === ts.SyntaxKind.BarBarToken
              ? "false"
              : "nullish",
        );
        return [id, ...visit(node.right, path)];
      }
    }
    if (ts.isSwitchStatement(node)) {
      const { branch } = condition(node.expression, guards, null);
      for (const clause of node.caseBlock.clauses) {
        const label = ts.isCaseClause(clause)
          ? `case ${clause.expression.getText(source).slice(0, 24)}`
          : "default";
        const path = branch(label);
        for (const statement of clause.statements) {
          if (steps.length > traceLimit) break;
          visit(statement, path);
          if (ts.isThrowStatement(statement) || ts.isReturnStatement(statement)) break;
        }
      }
      return [];
    }
    if (ts.isTryStatement(node)) {
      visit(node.tryBlock, guards);
      if (node.catchClause) {
        const decision = make(
          node.catchClause.variableDeclaration ?? node.catchClause,
          { kind: "decision", predicate: "catch" },
          guards,
        );
        visit(node.catchClause.block, [...guards, { decision, branch: "catch" }]);
      }
      if (node.finallyBlock) visit(node.finallyBlock, guards);
      return [];
    }
    if (ts.isForStatement(node)) {
      if (node.initializer) visit(node.initializer, guards);
      const path = node.condition ? condition(node.condition, guards).branch("true") : guards;
      visit(node.statement, path);
      if (node.incrementor) visit(node.incrementor, path);
      return [];
    }
    if (ts.isWhileStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const loop = ts.isWhileStatement(node);
      const path = condition(node.expression, guards, loop ? "truthy" : null).branch(
        loop ? "true" : "iteration",
      );
      if (!loop) visit(node.initializer, path);
      visit(node.statement, path);
      return [];
    }
    const inputs: string[] = [];
    ts.forEachChild(node, (child) => {
      for (const id of visit(child, guards)) inputs.push(id);
    });
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
      const id = make(
        node,
        ts.isParameter(node) ? { kind: "parameter" } : { kind: "bind", ...storage(node.name) },
        guards,
        inputs,
      );
      bind(node.name, id);
      return [id];
    }
    if (ts.isCallExpression(node)) {
      const callee = target(node);
      return [
        make(
          node,
          callee ? { kind: "call", target: callee } : { kind: "unresolved" },
          guards,
          inputs,
        ),
      ];
    }
    if (ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node))
      return [make(node, { kind: "unresolved" }, guards, inputs)];
    if (ts.isReturnStatement(node)) return [make(node, { kind: "return" }, guards, inputs)];
    if (ts.isThrowStatement(node)) return [make(node, { kind: "throw" }, guards, inputs)];
    if (ts.isAwaitExpression(node)) return [make(node, { kind: "await" }, guards, inputs)];
    if (
      (ts.isBinaryExpression(node) &&
        node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      ts.isDeleteExpression(node) ||
      ts.isPostfixUnaryExpression(node) ||
      (ts.isPrefixUnaryExpression(node) &&
        (node.operator === ts.SyntaxKind.PlusPlusToken ||
          node.operator === ts.SyntaxKind.MinusMinusToken))
    ) {
      // Keep preceding possible definitions across branches. Heap aliases require separate evidence.
      const lhs = ts.isBinaryExpression(node)
        ? node.left
        : ts.isDeleteExpression(node)
          ? node.expression
          : node.operand;
      const id = make(node, { kind: "write", ...storage(lhs) }, guards, inputs);
      if (ts.isIdentifier(lhs)) {
        const ref = checker.getSymbolAtLocation(lhs);
        if (ref) bindings.get(ref)?.push(id);
      }
      return [id];
    }
    return inputs;
  }
  make(
    fn.name ?? (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : fn),
    { kind: "entry" },
    [],
  );
  for (const param of fn.parameters) visit(param, []);
  if (fn.body) {
    const inputs = visit(fn.body, []);
    if (!ts.isBlock(fn.body)) make(fn.body, { kind: "return" }, [], inputs);
  }
  return steps;
}
