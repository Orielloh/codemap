import type { Invocation, Step } from "@codemap/air";
import type { Graph, Projection } from "./graph.js";

export interface RuntimeOverlay {
  readonly spans: readonly Invocation[];
  readonly activeFrame: number | null;
  readonly failedSymbols: ReadonlySet<string>;
}

export interface TraceSelection {
  model: Graph;
  steps: readonly Step[];
  active: Step;
  choose: (steps: readonly Step[]) => void;
  runtime?: RuntimeOverlay;
}
export interface CallEdge {
  from: string;
  to: string;
  sites: Step[];
  active: boolean;
  observed?: number;
  failed?: boolean;
}

export function moduleOf(symbol: string) {
  return symbol.slice(0, symbol.indexOf("#"));
}

export function traceMap(view: Projection, selection: TraceSelection) {
  const { model, steps, active, runtime } = selection;
  const detail = !!view.nodes[0]?.file;
  const key = (symbol: string) => {
    const file = moduleOf(symbol);
    return detail ? file : model.owners.get(file)?.key;
  };
  const participants = new Set<string>();
  const failed = new Set<string>();
  const edges = new Map<string, CallEdge>();

  if (runtime?.spans.length) {
    const byFrame = new Map(runtime.spans.map((span) => [span.frame, span]));
    const callSites = new Map<string, Step[]>();
    const entries = new Map<string, Step>();
    for (const step of steps) {
      if (step.kind === "entry") entries.set(step.symbol, step);
      if (step.kind === "call") {
        const pair = JSON.stringify([step.symbol, step.target]);
        const list = callSites.get(pair) ?? [];
        list.push(step);
        callSites.set(pair, list);
      }
    }
    const mark = (set: Set<string>, symbol: string) => {
      const node = key(symbol);
      if (node) set.add(node);
      set.add(moduleOf(symbol));
      set.add(symbol);
    };
    for (const span of runtime.spans) {
      mark(participants, span.symbol);
      if (span.outcome === "failed" || runtime.failedSymbols.has(span.symbol))
        mark(failed, span.symbol);
      if (span.parent === null) continue;
      const caller = byFrame.get(span.parent);
      if (!caller) continue;
      const from = key(caller.symbol);
      const to = key(span.symbol);
      if (!from || !to || from === to) continue;
      const pair = JSON.stringify([from, to]);
      const matched = callSites.get(JSON.stringify([caller.symbol, span.symbol])) ?? [];
      const fallback = entries.get(span.symbol);
      const edge = edges.get(pair) ?? {
        from,
        to,
        sites: [],
        active: false,
        observed: 0,
        failed: false,
      };
      edge.observed = (edge.observed ?? 0) + 1;
      edge.failed = Boolean(edge.failed || span.outcome === "failed");
      edge.active ||=
        runtime.activeFrame === span.frame ||
        (runtime.activeFrame === caller.frame &&
          active.kind === "call" &&
          active.target === span.symbol);
      for (const site of matched.length ? matched : fallback ? [fallback] : [])
        if (!edge.sites.includes(site)) edge.sites.push(site);
      edges.set(pair, edge);
    }
    return { participants, failed, edges: [...edges.values()], current: key(active.symbol) };
  }

  const affected = new Set([active.id]);
  if (active.kind === "decision") {
    for (const step of steps)
      if (step.guards.some((g) => g.decision === active.id)) affected.add(step.id);
  }
  for (const step of steps) {
    const from = key(step.symbol);
    if (!from) continue;
    participants.add(from);
    participants.add(moduleOf(step.symbol));
    participants.add(step.symbol);
    if (step.kind !== "call") continue;
    const to = key(step.target);
    if (!to) continue;
    participants.add(to);
    participants.add(moduleOf(step.target));
    participants.add(step.target);
    if (from === to) continue;
    const pair = JSON.stringify([from, to]);
    const edge = edges.get(pair) ?? { from, to, sites: [], active: false };
    edge.sites.push(step);
    edge.active ||= affected.has(step.id);
    edges.set(pair, edge);
  }
  return { participants, failed, edges: [...edges.values()], current: key(active.symbol) };
}
