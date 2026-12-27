import type { Step } from "@codemap/air";
import type { Graph, Projection } from "./graph.js";

export interface TraceSelection {
  model: Graph;
  steps: readonly Step[];
  active: Step;
  choose: (steps: readonly Step[]) => void;
}
export interface CallEdge {
  from: string;
  to: string;
  sites: Step[];
  active: boolean;
}

export function moduleOf(symbol: string) {
  return symbol.slice(0, symbol.indexOf("#"));
}

export function traceMap(view: Projection, selection: TraceSelection) {
  const { model, steps, active } = selection;
  const detail = !!view.nodes[0]?.file;
  const key = (symbol: string) => {
    const file = moduleOf(symbol);
    return detail ? file : model.owners.get(file)?.key;
  };
  const participants = new Set<string>();
  const edges = new Map<string, CallEdge>();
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
  return { participants, edges: [...edges.values()], current: key(active.symbol) };
}
