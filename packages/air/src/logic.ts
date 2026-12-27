import type { SourceRange } from "./project.js";
import type { Guard, Step } from "./trace.js";

export type LogicNodeKind =
  "start" | "decision" | "call" | "external" | "action" | "callback" | "return" | "throw";

export interface LogicNode {
  readonly id: string;
  readonly stepId: string;
  readonly kind: LogicNodeKind;
  readonly label: string;
  readonly detail?: string;
  readonly symbol: string;
  readonly target?: string;
  readonly range: SourceRange;
  readonly guards: readonly Guard[];
  readonly inputs: readonly string[];
  readonly lane: number;
}

export interface LogicEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly kind: "next" | "branch" | "loop" | "catch" | "merge";
}

export interface LogicDiagram {
  readonly symbol: string;
  readonly name: string;
  readonly params: readonly string[];
  readonly nodes: readonly LogicNode[];
  readonly edges: readonly LogicEdge[];
}

function guardKey(guards: readonly Guard[]) {
  return guards.map((g) => `${g.decision}=${g.branch}`).join("|");
}

function friendlyBranch(branch: string) {
  switch (branch) {
    case "true":
      return "Yes";
    case "false":
      return "No";
    case "nullish":
      return "Empty";
    case "iteration":
      return "Each";
    case "catch":
      return "Catch";
    case "default":
      return "Default";
    default:
      return branch;
  }
}

function compactLabel(text: string, max = 54) {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function contains(outer: SourceRange, inner: SourceRange) {
  return outer.start <= inner.start && outer.end >= inner.end;
}

/**
 * Converts a single function's compiler-extracted steps into a clean, deterministic
 * computer-logic flowchart (start, decisions, calls, actions, loops, catch, returns/throws).
 */
export function buildLogicDiagram(steps: readonly Step[], name: string): LogicDiagram {
  const entry = steps.find((s) => s.kind === "entry") ?? steps[0];
  if (!entry) {
    return { symbol: "", name, params: [], nodes: [], edges: [] };
  }
  const symbol = entry.symbol;
  const local = steps.filter((s) => s.symbol === symbol);
  const params = local.filter((s) => s.kind === "parameter").map((s) => compactLabel(s.label, 36));

  // Suppress sub-steps that are strictly enclosed inside a decision condition, bind, write,
  // return, or throw on the same guard level so one source statement doesn't duplicate into 3 boxes.
  const bodySteps = local.filter((s) => s.kind !== "entry" && s.kind !== "parameter");
  const suppressed = new Set<string>();
  const callAttachment = new Map<string, Step>();

  for (const outer of bodySteps) {
    if (
      outer.kind !== "bind" &&
      outer.kind !== "write" &&
      outer.kind !== "return" &&
      outer.kind !== "throw" &&
      outer.kind !== "decision" &&
      outer.kind !== "await"
    )
      continue;
    const outerKey = guardKey(outer.guards);
    for (const inner of bodySteps) {
      if (inner === outer || suppressed.has(inner.id)) continue;
      if (guardKey(inner.guards) !== outerKey) continue;
      if (!contains(outer.range, inner.range)) continue;
      if (outer.kind === "decision") {
        // Keep resolved subroutine calls visible if they are inside a condition, suppress noise.
        if (inner.kind !== "call") suppressed.add(inner.id);
        continue;
      }
      if (inner.kind === "call" && !callAttachment.has(outer.id)) {
        callAttachment.set(outer.id, inner);
        suppressed.add(inner.id);
      } else if (
        inner.kind === "unresolved" ||
        inner.kind === "await" ||
        inner.kind === "bind" ||
        inner.kind === "write"
      ) {
        suppressed.add(inner.id);
      }
    }
  }

  const kept = bodySteps.filter((s) => !suppressed.has(s.id));

  const nodes: LogicNode[] = [
    {
      id: "n:start",
      stepId: entry.id,
      kind: "start",
      label: name,
      ...(params.length ? { detail: `(${params.join(", ")})` } : {}),
      symbol,
      range: entry.range,
      guards: [],
      inputs: [],
      lane: 0,
    },
  ];

  const stepToNode = new Map<string, string>([[entry.id, "n:start"]]);
  const nodeById = new Map<string, LogicNode>([["n:start", nodes[0] as LogicNode]]);
  let serial = 1;

  for (const step of kept) {
    const attachedCall = callAttachment.get(step.id);
    let kind: LogicNodeKind;
    let label = compactLabel(step.label);
    let detail: string | undefined;
    let target: string | undefined;

    switch (step.kind) {
      case "decision":
        kind = "decision";
        if (step.predicate === "catch") {
          label = compactLabel(`catch (${step.label.replace(/^catch\s*/i, "")})`);
        }
        break;
      case "call":
        kind = "call";
        target = step.target;
        detail = "Subroutine call";
        break;
      case "unresolved":
        kind = "external";
        detail = "External / runtime call";
        break;
      case "boundary":
        kind = "callback";
        detail = "Nested callback";
        break;
      case "return":
        kind = "return";
        if (attachedCall && attachedCall.kind === "call") {
          target = attachedCall.target;
          detail = `Calls ${compactLabel(attachedCall.label, 34)}`;
        }
        break;
      case "throw":
        kind = "throw";
        break;
      case "await":
        kind = attachedCall && attachedCall.kind === "call" ? "call" : "action";
        if (attachedCall && attachedCall.kind === "call") {
          target = attachedCall.target;
          detail = "Awaited call";
        } else {
          detail = "Await async result";
        }
        break;
      case "bind":
      case "write":
        if (attachedCall && attachedCall.kind === "call") {
          kind = "call";
          target = attachedCall.target;
          detail = step.kind === "write" ? "Assign from call" : "Result from call";
        } else {
          kind = "action";
          detail = step.kind === "write" ? "Update state" : "Compute value";
        }
        break;
      default:
        kind = "action";
        break;
    }

    const id = `n:${serial++}`;
    const node: LogicNode = {
      id,
      stepId: step.id,
      kind,
      label,
      ...(detail ? { detail } : {}),
      symbol,
      ...(target ? { target } : {}),
      range: step.range,
      guards: step.guards,
      inputs: step.inputs,
      lane: step.guards.length,
    };
    nodes.push(node);
    stepToNode.set(step.id, id);
    nodeById.set(id, node);
  }

  // Wire deterministic control-flow edges based on guard hierarchy and sequential order.
  const edges: LogicEdge[] = [];
  const edgeKeys = new Set<string>();
  function addEdge(from: string, to: string, kind: LogicEdge["kind"], label?: string) {
    if (from === to) return;
    const key = `${from}->${to}:${kind}:${label ?? ""}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from, to, kind, ...(label ? { label } : {}) });
  }

  // Track the active tail node(s) for each guard context key.
  const tails = new Map<string, string[]>([[guardKey([]), ["n:start"]]]);
  const branchStarted = new Set<string>();
  const loopDecisions = new Set<string>();

  for (const node of nodes.slice(1)) {
    const key = guardKey(node.guards);
    const prevTails = tails.get(key);
    const lastGuard = node.guards.at(-1);

    if (prevTails?.length) {
      for (const tail of prevTails) {
        const tailNode = nodeById.get(tail);
        if (!tailNode || tailNode.kind === "return" || tailNode.kind === "throw") continue;
        if (tailNode.kind === "decision") {
          if (loopDecisions.has(tailNode.stepId)) continue;
          const hadTrue = branchStarted.has(`${tailNode.stepId}=true`);
          const hadFalse = branchStarted.has(`${tailNode.stepId}=false`);
          if (hadTrue && hadFalse) continue;
          if (hadTrue && !hadFalse) {
            addEdge(tail, node.id, "branch", "No");
            continue;
          }
          if (hadFalse && !hadTrue) {
            addEdge(tail, node.id, "branch", "Yes");
            continue;
          }
        }
        addEdge(tail, node.id, prevTails.length > 1 ? "merge" : "next");
      }
    } else if (lastGuard) {
      const decisionNodeId = stepToNode.get(lastGuard.decision);
      const branchId = `${lastGuard.decision}=${lastGuard.branch}`;
      if (decisionNodeId && !branchStarted.has(branchId)) {
        branchStarted.add(branchId);
        if (lastGuard.branch === "iteration") loopDecisions.add(lastGuard.decision);
        const edgeKind: LogicEdge["kind"] = lastGuard.branch === "catch" ? "catch" : "branch";
        addEdge(decisionNodeId, node.id, edgeKind, friendlyBranch(lastGuard.branch));
      } else {
        // Fallback: attach to parent guard's active tail if decision wasn't emitted.
        const parentTails = tails.get(guardKey(node.guards.slice(0, -1))) ?? ["n:start"];
        for (const tail of parentTails) {
          const tailNode = nodeById.get(tail);
          if (tailNode && (tailNode.kind === "return" || tailNode.kind === "throw")) continue;
          addEdge(tail, node.id, "branch", friendlyBranch(lastGuard.branch));
        }
      }
    } else {
      addEdge("n:start", node.id, "next");
    }

    // If we just stepped back out to a shallower guard context, merge any non-terminating
    // child branch tails belonging to decisions at deeper levels into this node.
    for (const [openKey, openTails] of [...tails.entries()]) {
      if (openKey === key || !openKey) continue;
      if (key && !openKey.startsWith(`${key}|`)) continue;
      const openBranchTail = openTails[0] ? nodeById.get(openTails[0]) : undefined;
      if (!openBranchTail || openBranchTail.guards.length <= node.guards.length) continue;
      const guardForLoop = openBranchTail.guards.at(-1);
      if (guardForLoop && loopDecisions.has(guardForLoop.decision)) {
        const decisionNodeId = stepToNode.get(guardForLoop.decision);
        if (decisionNodeId && openBranchTail.kind !== "return" && openBranchTail.kind !== "throw") {
          addEdge(openBranchTail.id, decisionNodeId, "loop", "Repeat");
        }
        // Loop exits to the post-loop node.
        if (decisionNodeId) addEdge(decisionNodeId, node.id, "branch", "Done");
        tails.delete(openKey);
        continue;
      }
      for (const tail of openTails) {
        const tailNode = nodeById.get(tail);
        if (tailNode && tailNode.kind !== "return" && tailNode.kind !== "throw") {
          addEdge(tail, node.id, "merge");
        }
      }
      tails.delete(openKey);
    }

    if (node.kind === "return" || node.kind === "throw") {
      tails.set(key, []);
    } else {
      tails.set(key, [node.id]);
    }
  }

  // Close any trailing loop bodies that reached the end of the function without a following statement.
  for (const [openKey, openTails] of tails) {
    if (!openKey) continue;
    for (const tail of openTails) {
      const tailNode = nodeById.get(tail);
      const guardForLoop = tailNode?.guards.at(-1);
      if (
        tailNode &&
        guardForLoop &&
        loopDecisions.has(guardForLoop.decision) &&
        tailNode.kind !== "return" &&
        tailNode.kind !== "throw"
      ) {
        const decisionNodeId = stepToNode.get(guardForLoop.decision);
        if (decisionNodeId) addEdge(tailNode.id, decisionNodeId, "loop", "Repeat");
      }
    }
  }

  return { symbol, name, params, nodes, edges };
}
