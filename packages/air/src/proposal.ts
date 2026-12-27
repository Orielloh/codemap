import { type Diagnostics, within } from "./diagnostics.js";
import type { AnalysisContext, ProjectIndex } from "./project.js";
import {
  type Change,
  type Connection,
  fields,
  type Port,
  readChange,
  requireDesign,
  text,
  versionId,
} from "./proposal-change.js";

export { type Change, type Connection, type Port, ProposalError } from "./proposal-change.js";

interface Link {
  readonly from: string;
  readonly to: string;
}
export interface ProposalBase {
  readonly context: AnalysisContext | null;
  readonly paths: ReadonlyMap<string, string>;
  readonly links: ReadonlyMap<string, Link>;
  readonly outgoing: ReadonlyMap<string, readonly string[]>;
  readonly boundaries: Diagnostics["boundaries"];
}

export function proposalBase(index?: ProjectIndex, report?: Diagnostics): ProposalBase {
  requireDesign(
    index
      ? report &&
          report.repository === index.repository &&
          report.revision === index.revision &&
          report.analyzer === index.analyzer
      : !report,
    "The policy and the indexed architecture must belong to the same revision.",
  );
  const paths = new Map<string, string>();
  const links = new Map<string, Link>();
  const outgoing = new Map<string, string[]>();
  for (const file of index?.modules ?? []) {
    paths.set(file.id, file.path);
    const ids: string[] = [];
    for (const dep of file.dependencies) {
      if (!dep.target) continue;
      links.set(dep.id, { from: file.id, to: dep.target });
      ids.push(dep.id);
    }
    outgoing.set(file.id, ids);
  }
  const context = index
    ? { repository: index.repository, revision: index.revision, analyzer: index.analyzer }
    : null;
  return { context, paths, links, outgoing, boundaries: report?.boundaries ?? [] };
}

export interface Design {
  readonly components: ReadonlyMap<string, string>;
  readonly ports: ReadonlyMap<number, Port>;
  readonly connections: ReadonlyMap<string, Connection & Link>;
  readonly removed: ReadonlySet<string>;
}
export interface Version {
  readonly id: number;
  readonly parent: number;
  readonly change: Change;
  readonly warnings: readonly string[];
}

const empty = (): Design => ({
  components: new Map(),
  ports: new Map(),
  connections: new Map(),
  removed: new Set(),
});

function disconnect(state: Design, base: ProposalBase, id: string, from?: string): Design {
  const link = state.connections.get(id) ?? base.links.get(id);
  requireDesign(link && !state.removed.has(id), "Select a live, resolved connection.");
  requireDesign(!from || link.from === from, "A redirect must keep the original source component.");
  if (base.links.has(id)) return { ...state, removed: new Set(state.removed).add(id) };
  const connections = new Map(state.connections);
  connections.delete(id);
  return { ...state, connections };
}

function reaches(state: Design, base: ProposalBase, start: string, end: string) {
  const extra = new Map<string, string[]>();
  for (const { from, to } of state.connections.values()) {
    const targets = extra.get(from) ?? [];
    targets.push(to);
    extra.set(from, targets);
  }
  const visited = new Set([start]);
  for (const id of visited) {
    if (id === end) return true;
    for (const link of base.outgoing.get(id) ?? []) {
      const edge = base.links.get(link);
      if (edge && !state.removed.has(link)) visited.add(edge.to);
    }
    for (const target of extra.get(id) ?? []) visited.add(target);
  }
  return false;
}

function connect(
  state: Design,
  base: ProposalBase,
  id: number,
  change: Connection,
  warnings: string[],
): Design {
  const output = state.ports.get(change.output),
    input = state.ports.get(change.input);
  requireDesign(
    output?.direction === "output" && input?.direction === "input",
    "Connect an output to an input.",
  );
  const from = output.component,
    to = input.component;
  requireDesign(from !== to, "Choose a port on another component.");
  requireDesign(
    output.channel === input.channel,
    `Cannot connect ${output.channel} to ${input.channel}. Introduce a channel adapter.`,
  );
  requireDesign(
    output.contract === input.contract,
    `${output.contract} cannot feed ${input.contract}. Match both name and version or add a transformer.`,
  );
  if (change.replace !== null) {
    const previous = state.connections.get(change.replace);
    requireDesign(
      previous?.input !== change.input || previous.output !== change.output,
      "The proposed connection is unchanged.",
    );
    state = disconnect(state, base, change.replace, from);
  }
  for (const edge of state.connections.values())
    requireDesign(
      edge.input !== change.input,
      "This input already has a producer. Disconnect or redirect it first.",
    );
  const source = state.components.get(from) ?? base.paths.get(from);
  const target = state.components.get(to) ?? base.paths.get(to);
  requireDesign(source && target, "Missing port owner.");
  for (const rule of base.boundaries) {
    if (!within(source, rule.from) || !within(target, rule.to)) continue;
    const reason = `${rule.from} → ${rule.to} · ${rule.reason}`;
    requireDesign(rule.level !== "required", `Prohibited dependency · ${reason}`);
    warnings.push(`Advisory · ${reason}`);
  }
  if (reaches(state, base, to, from))
    warnings.push(
      "Dependency cycle · Check feedback, initialization order and termination before implementation.",
    );
  return {
    ...state,
    connections: new Map(state.connections).set(`connection:${id}`, { ...change, from, to }),
  };
}

function apply(
  state: Design,
  base: ProposalBase,
  id: number,
  change: Change,
  warnings: string[],
): Design {
  switch (change.kind) {
    case "component": {
      const path = change.path.toLowerCase();
      for (const paths of [base.paths, state.components])
        for (const existing of paths.values())
          requireDesign(
            existing.toLowerCase() !== path,
            "That path already exists. Select the existing component.",
          );
      return {
        ...state,
        components: new Map(state.components).set(`component:${id}`, change.path),
      };
    }
    case "port": {
      requireDesign(
        state.components.has(change.component) || base.paths.has(change.component),
        "Unknown component.",
      );
      for (const port of state.ports.values())
        requireDesign(
          port.component !== change.component || port.name !== change.name,
          "Use a unique port name on this component.",
        );
      return { ...state, ports: new Map(state.ports).set(id, change) };
    }
    case "connect":
      return connect(state, base, id, change, warnings);
    case "disconnect":
      return disconnect(state, base, change.link);
  }
}

const limit = 200;
export class Proposal {
  readonly base: ProposalBase;
  readonly objective: string;
  readonly acceptance: string;
  readonly #versions: Version[] = [];
  readonly #states: Design[] = [empty()];
  readonly #redo: number[] = [];
  #head = 0;

  constructor(base: ProposalBase, objective: string, acceptance: string) {
    this.base = base;
    this.objective = text(objective, "objective");
    this.acceptance = text(acceptance, "acceptance check");
  }

  get head() {
    return this.#head;
  }
  get versions(): readonly Version[] {
    return this.#versions;
  }
  get canRedo() {
    return this.#redo.length > 0;
  }
  get design() {
    return this.at(this.#head);
  }
  at(id: number) {
    const state = this.#states[versionId(id)];
    requireDesign(state, "Unknown proposal version.");
    return state;
  }
  select(id: number) {
    this.at(id);
    this.#redo.length = 0;
    this.#head = id;
  }
  undo() {
    const version = this.#versions[this.#head - 1];
    if (!version) return;
    this.#redo.push(this.#head);
    this.#head = version.parent;
  }
  redo() {
    this.#head = this.#redo.pop() ?? this.#head;
  }

  #evaluate(raw: unknown) {
    requireDesign(
      this.#versions.length < limit,
      `Draft limit of ${limit} changes reached. Export this proposal.`,
    );
    const change = Object.freeze(readChange(raw));
    const id = this.#versions.length + 1;
    const warnings: string[] = [];
    const state = apply(this.design, this.base, id, change, warnings);
    const version: Version = { id, parent: this.#head, change, warnings };
    return { state, version };
  }
  preview(change: Change) {
    return this.#evaluate(change).version.warnings;
  }
  record(change: Change) {
    const { state, version } = this.#evaluate(change);
    this.#states.push(state);
    this.#versions.push(version);
    this.select(version.id);
    return version;
  }
  document() {
    return {
      schemaVersion: 1,
      scope: "architectural-proposal",
      base: this.base.context,
      objective: this.objective,
      acceptance: this.acceptance,
      head: this.head,
      versions: this.versions.map(({ id, parent, change }) => ({ id, parent, change })),
    };
  }
  static restore(base: ProposalBase, value: unknown) {
    const {
      schemaVersion,
      scope,
      base: context,
      objective,
      acceptance,
      head,
      versions,
    } = fields(value, [
      "schemaVersion",
      "scope",
      "base",
      "objective",
      "acceptance",
      "head",
      "versions",
    ]);
    requireDesign(
      schemaVersion === 1 &&
        scope === "architectural-proposal" &&
        Array.isArray(versions) &&
        versions.length <= limit,
      "Unsupported proposal document.",
    );
    if (base.context) {
      const { repository, revision, analyzer } = fields(context, [
        "repository",
        "revision",
        "analyzer",
      ]);
      requireDesign(
        repository === base.context.repository &&
          revision === base.context.revision &&
          analyzer === base.context.analyzer,
        "Open this proposal against its original repository and revision.",
      );
    } else requireDesign(context === null, "Choose the indexed base to open this proposal.");
    const proposal = new Proposal(
      base,
      text(objective, "objective"),
      text(acceptance, "acceptance check"),
    );
    for (const item of versions) {
      const { id, parent, change } = fields(item, ["id", "parent", "change"]);
      requireDesign(id === proposal.versions.length + 1, "Invalid version sequence.");
      proposal.select(versionId(parent));
      const parsed = readChange(change);
      requireDesign(
        Object.keys(fields(change)).every((key) => Object.hasOwn(parsed, key)),
        "Unexpected operation field.",
      );
      proposal.record(parsed);
    }
    proposal.select(versionId(head));
    return proposal;
  }
}
