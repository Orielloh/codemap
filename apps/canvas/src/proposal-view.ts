import type { Design, Proposal, Version } from "@codemap/air";
import type { Graph } from "./graph.js";

export type Tool =
  | { kind: "add" | "history" | "implementation" }
  | { kind: "component"; id: string }
  | { kind: "link"; id: string }
  | { kind: "wire"; output: number; input?: number; replace: string | null };

export interface Workspace {
  draft: Proposal;
  graph: Graph | undefined;
  workflows: ReadonlyMap<string, readonly string[]>;
  locked: boolean;
  tool: Tool;
  show: (tool: Tool) => void;
  record: (change: Version["change"]) => void;
  select: (id: number) => void;
  choosePort: (id: number) => void;
}

export function pathOf(draft: Proposal, id: string, state = draft.design) {
  return state.components.get(id) ?? draft.base.paths.get(id) ?? "Unknown component";
}

export function endpoints(
  draft: Proposal,
  id: string,
  state = draft.design,
): Pick<Wire, "from" | "to"> | undefined {
  return state.connections.get(id) ?? draft.base.links.get(id);
}

export function describe(draft: Proposal, version: Version) {
  const { id, change } = version;
  const state = draft.at(id);
  const path = (key: string) => pathOf(draft, key, state);
  switch (change.kind) {
    case "component":
      return `Add ${change.path}`;
    case "port":
      return `${path(change.component)} · ${change.direction} ${change.name} · ${change.channel} ${change.contract}`;
    case "disconnect": {
      const link = endpoints(draft, change.link, draft.at(version.parent));
      return link
        ? `Disconnect ${path(link.from)} → ${path(link.to)} · ${change.link}`
        : change.link;
    }
    case "connect": {
      const name = (portId: number) => {
        const port = state.ports.get(portId);
        return port ? `${path(port.component)} / ${port.name}` : "";
      };
      const before = change.replace && endpoints(draft, change.replace, draft.at(version.parent));
      return `${before ? "Redirect from " + path(before.to) + " · " : "Connect "}${name(change.output)} → ${name(change.input)}`;
    }
  }
}

export function affected(draft: Proposal, version: Version) {
  const { id, change } = version;
  const state = draft.at(id);
  switch (change.kind) {
    case "component":
      return [`component:${id}`];
    case "port":
      return [change.component];
    case "connect":
    case "disconnect": {
      const link =
        change.kind === "connect" ? state.connections.get(`connection:${id}`) : undefined;
      const old = change.kind === "connect" ? change.replace : change.link;
      const previous = old ? endpoints(draft, old, draft.at(version.parent)) : undefined;
      return [
        ...new Set(
          [previous?.from, previous?.to, link?.from, link?.to].filter((key) => key !== undefined),
        ),
      ];
    }
  }
}

export function visibleComponents(draft: Proposal, focus: readonly string[]) {
  const order = new Set<string>();
  const include = (id: string) => {
    order.delete(id);
    order.add(id);
  };
  const lineage: Version[] = [];
  let cursor = draft.head;
  while (cursor) {
    const version = draft.versions[cursor - 1];
    if (!version) break;
    lineage.push(version);
    cursor = version.parent;
  }
  for (const version of lineage.reverse()) for (const id of affected(draft, version)) include(id);
  for (const id of focus)
    if (draft.base.paths.has(id) || draft.design.components.has(id)) include(id);
  return { ids: [...order].slice(-24), total: order.size };
}

export interface Wire {
  from: string;
  to: string;
  status: "indexed" | "removed" | "added";
  ids: string[];
  output?: number;
  input?: number;
}
export function wires(draft: Proposal, state: Design, visible: readonly string[]) {
  const shown = new Set(visible);
  const groups = new Map<string, Wire>();
  for (const from of visible) {
    for (const id of draft.base.outgoing.get(from) ?? []) {
      const to = draft.base.links.get(id)?.to;
      if (!to || !shown.has(to)) continue;
      const status = state.removed.has(id) ? "removed" : "indexed";
      const key = JSON.stringify([from, to, status]);
      const group: Wire = groups.get(key) ?? { from, to, status, ids: [] };
      group.ids.push(id);
      groups.set(key, group);
    }
  }
  const result = [...groups.values()];
  for (const [id, { from, to, output, input }] of state.connections) {
    if (shown.has(from) && shown.has(to))
      result.push({ from, to, status: "added", ids: [id], output, input });
  }
  return result;
}
