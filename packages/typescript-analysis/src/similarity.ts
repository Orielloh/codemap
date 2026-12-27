import { createHash } from "node:crypto";
import ts from "typescript";
import type { Body } from "./operations.js";

// Preserve parse structure as a newline can change the meaning of an identical token sequence.
// Only rename local bindings
// identified by the checker. Shorthand object keys must retain their public spelling.
function fingerprint(fn: Body, checker: ts.TypeChecker) {
  const body = fn.body;
  if (!body) return;
  const local = new Map<ts.Symbol, number>();
  function register(node: ts.ParameterDeclaration | ts.VariableDeclaration) {
    if (!ts.isIdentifier(node.name)) return;
    const symbol = checker.getSymbolAtLocation(node.name);
    if (symbol && !local.has(symbol)) local.set(symbol, local.size);
  }
  for (const parameter of fn.parameters) register(parameter);
  const hash = createHash("sha256");
  const stack: ts.Node[] = [body];
  let tokens = 0;
  while (stack.length) {
    const node = stack.pop();
    if (!node) break;
    if (ts.isVariableDeclaration(node)) register(node);
    if (node.kind > ts.SyntaxKind.LastToken) {
      const children = node.getChildren();
      hash.update(JSON.stringify([node.kind, children.length]));
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        if (child) stack.push(child);
      }
      continue;
    }
    tokens++;
    let slot: number | undefined;
    if (ts.isIdentifier(node) && !ts.isShorthandPropertyAssignment(node.parent)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol) slot = local.get(symbol);
    }
    hash.update(JSON.stringify([node.kind, slot ?? node.getText()]));
  }
  // Avoid reporting empty bodies, simple getters and other very short idioms.
  return tokens >= 12 ? hash.digest("hex") : undefined;
}

export function similarBodies(
  bodies: ReadonlyMap<string, Body>,
  checker: ts.TypeChecker,
  signal?: AbortSignal,
) {
  const groups = new Map<string, string[]>();
  for (const [id, fn] of bodies) {
    signal?.throwIfAborted();
    const key = fingerprint(fn, checker);
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(id);
    groups.set(key, group);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

function forwardedCall(fn: Body): ts.CallExpression | undefined {
  if (fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) || fn.asteriskToken) return;
  if (!fn.body) return;
  let expression: ts.Expression | undefined;
  if (ts.isBlock(fn.body)) {
    if (fn.body.statements.length !== 1) return;
    const statement = fn.body.statements[0];
    if (statement && ts.isReturnStatement(statement)) expression = statement.expression;
  } else {
    expression = fn.body;
  }
  if (!expression) return;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  return ts.isCallExpression(expression) ? expression : undefined;
}

export function passthroughWrappers(
  bodies: ReadonlyMap<string, Body>,
  checker: ts.TypeChecker,
  target: (call: ts.CallExpression) => string | undefined,
  signal?: AbortSignal,
) {
  const results: { symbol: string; target: string }[] = [];
  for (const [id, fn] of bodies) {
    signal?.throwIfAborted();
    const call = forwardedCall(fn);
    if (!call || call.arguments.length !== fn.parameters.length) continue;
    let exactForward = true;
    for (let i = 0; i < fn.parameters.length; i++) {
      const param = fn.parameters[i];
      const arg = call.arguments[i];
      if (
        !param ||
        !arg ||
        param.dotDotDotToken ||
        param.initializer ||
        !ts.isIdentifier(param.name) ||
        !ts.isIdentifier(arg)
      ) {
        exactForward = false;
        break;
      }
      const paramSym = checker.getSymbolAtLocation(param.name);
      const argSym = checker.getSymbolAtLocation(arg);
      if (!paramSym || paramSym !== argSym) {
        exactForward = false;
        break;
      }
    }
    if (!exactForward) continue;
    const callee = target(call);
    if (callee && callee !== id) results.push({ symbol: id, target: callee });
  }
  return results;
}
