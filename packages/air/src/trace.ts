import type { AnalysisContext, SourceRange } from "./project.js";

export type Direction = "forward" | "reverse" | "both";
export interface Guard {
  readonly decision: string;
  readonly branch: string;
}
export type Operation =
  | { readonly kind: "call"; readonly target: string }
  | { readonly kind: "decision"; readonly predicate?: "truthy" | "nullish" | "catch" }
  | {
      readonly kind: "write" | "bind";
      readonly storage?: { readonly scope: "local" | "module"; readonly offset: number };
    }
  | {
      readonly kind:
        | "entry"
        | "parameter"
        | "return"
        | "throw"
        | "await"
        | "unresolved"
        | "boundary";
    };

export type Step = Operation & {
  readonly id: string;
  readonly symbol: string;
  readonly range: SourceRange;
  readonly label: string;
  readonly inputs: readonly string[];
  readonly guards: readonly Guard[];
};

export interface FunctionTrace extends AnalysisContext {
  readonly schemaVersion: 1;
  readonly evidence: "static";
  readonly entry: string;
  readonly direction: Direction;
  readonly steps: readonly Step[];
  readonly truncated: boolean;
  readonly slice: readonly string[] | null;
}

export interface TraceQuery {
  readonly entry: string;
  readonly direction: Direction;
  readonly criterion?: string;
}

export const traceLimit = 320;

export function traceFunctions(
  context: AnalysisContext,
  query: TraceQuery,
  read: (symbol: string) => readonly Step[],
  callers: (symbol: string) => { symbols: Iterable<string>; truncated: boolean },
  signal?: { throwIfAborted(): void },
): FunctionTrace {
  const neighborhood: Step[] = [];
  const visited = new Map<string, readonly Step[]>();
  // Keep the two frontiers independent. Reversing direction halfway includes unrelated siblings.
  const forward = new Set<string>(),
    reverse = new Set<string>();
  const queue: { symbol: string; backwards: boolean }[] = [];
  let truncated = false;
  function enqueue(symbol: string, backwards: boolean) {
    const seen = backwards ? reverse : forward;
    if (seen.has(symbol)) return;
    if (seen.size >= traceLimit) {
      truncated = true;
      return;
    }
    seen.add(symbol);
    queue.push({ symbol, backwards });
  }
  if (query.direction !== "reverse") enqueue(query.entry, false);
  if (query.direction !== "forward") enqueue(query.entry, true);
  for (const { symbol, backwards } of queue) {
    signal?.throwIfAborted();
    let operations = visited.get(symbol);
    if (!operations) {
      if (neighborhood.length >= traceLimit) {
        truncated = true;
        break;
      }
      operations = read(symbol);
      visited.set(symbol, operations);
      const available = traceLimit - neighborhood.length;
      neighborhood.push(...operations.slice(0, available));
      if (available < operations.length) {
        truncated = true;
        break;
      }
    }
    if (backwards) {
      const upstream = callers(symbol);
      truncated ||= upstream.truncated;
      for (const caller of upstream.symbols) enqueue(caller, true);
    } else {
      for (const step of operations) if (step.kind === "call") enqueue(step.target, false);
    }
  }
  const steps = reverse.size
    ? callerContext(neighborhood, forward, reverse, query.entry)
    : neighborhood;
  const slice = query.criterion === undefined ? null : sliceInputs(steps, query.criterion);
  return {
    ...context,
    schemaVersion: 1,
    evidence: "static",
    entry: query.entry,
    direction: query.direction,
    steps,
    truncated,
    slice,
  };
}

// Reverse traversal needs the sites that lead to the entry, not every operation of each caller.
// Filter only after both searches finish so a function reached in both directions retains its body.
function callerContext(steps: Step[], forward: Set<string>, reverse: Set<string>, entry: string) {
  const included = new Set<string>();
  for (const step of steps) {
    if (
      forward.has(step.symbol) ||
      step.kind === "entry" ||
      (step.symbol === entry && step.kind === "parameter") ||
      (step.kind === "call" && reverse.has(step.target))
    )
      included.add(step.id);
  }
  // Inputs and guards are emitted before their consumers.
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    if (!step || !included.has(step.id)) continue;
    for (const id of step.inputs) included.add(id);
    for (const guard of step.guards) included.add(guard.decision);
  }
  return steps.filter((s) => included.has(s.id));
}

// Conservative backward slice within the returned neighborhood.
function sliceInputs(steps: Step[], criterion: string): readonly string[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const root = byId.get(criterion);
  if (!root) throw new UnknownOperationError("Unknown trace operation.");
  const returns = new Map<string, string[]>(),
    sites = new Map<string, Step[]>();
  for (const step of steps) {
    if (step.kind === "return") {
      const exits = returns.get(step.symbol) ?? [];
      exits.push(step.id);
      returns.set(step.symbol, exits);
    }
    if (step.kind === "call") {
      const calls = sites.get(step.target) ?? [];
      calls.push(step);
      sites.set(step.target, calls);
    }
  }
  // A parameter reached by descending into a callee must not pull in sibling invocations.
  const upstream = new Set([root.symbol]);
  for (const symbol of upstream) {
    for (const call of sites.get(symbol) ?? []) upstream.add(call.symbol);
  }
  const pending = new Set([criterion]);
  const expanded = new Set<string>();
  for (const id of pending) {
    const step = byId.get(id);
    if (!step) continue;
    for (const input of step.inputs) pending.add(input);
    for (const guard of step.guards) pending.add(guard.decision);
    if (step.kind === "call" && !expanded.has(step.target)) {
      expanded.add(step.target);
      for (const exit of returns.get(step.target) ?? []) pending.add(exit);
    }
    if (step.kind === "parameter" && upstream.has(step.symbol)) {
      for (const call of sites.get(step.symbol) ?? []) pending.add(call.id);
    }
  }
  return steps.filter((s) => pending.has(s.id)).map((s) => s.id);
}
export class UnknownOperationError extends Error {}
