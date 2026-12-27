import { components, stronglyConnected } from "./connectivity.js";
import { type DiagnosticRule, diagnosticRules } from "./diagnostic-rules.js";
import type { AnalysisContext, ProjectIndex } from "./project.js";
import type { FunctionTrace } from "./trace.js";

export interface DiagnosticPolicy {
  readonly boundaries: readonly {
    from: string;
    to: string;
    level: "required" | "advisory";
    reason: string;
  }[];
  readonly workflows: readonly { name: string; file: string; symbol: string }[];
  readonly roles: readonly {
    file: string;
    kind: "isolated" | "infrastructure" | "external";
    reason: string;
  }[];
}

export interface Finding {
  readonly rule: keyof typeof diagnosticRules;
  readonly title: string;
  readonly detail: string;
  readonly modules: readonly string[];
  readonly links: readonly string[];
  readonly symbols: readonly string[];
}

export interface Diagnostics extends AnalysisContext {
  readonly schemaVersion: 1;
  readonly scope: "static-diagnostics";
  readonly rules: Readonly<Record<Finding["rule"], DiagnosticRule>>;
  readonly findings: readonly Finding[];
  readonly profiles: readonly {
    module: string;
    fanIn: number;
    fanOut: number;
    crossDirectory: number;
    unresolved: number;
    workflows: string[];
    role: string | null;
  }[];
  readonly regions: readonly { directory: string; components: string[][] }[];
  readonly boundaries: readonly {
    from: string;
    to: string;
    level: "required" | "advisory";
    reason: string;
    matches: number;
    inScope: boolean;
  }[];
  readonly workflows: readonly {
    name: string;
    entry: string | null;
    gaps: number;
    truncated: boolean;
    symbols: string[];
  }[];
}

export interface DiagnosticEvidence {
  readonly policy: DiagnosticPolicy;
  readonly clones: readonly (readonly string[])[];
  readonly wrappers?: readonly { readonly symbol: string; readonly target: string }[];
  readonly forward: (entry: string) => FunctionTrace | undefined;
}

const directory = (path: string) =>
  path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
export const within = (path: string, root: string) => path === root || path.startsWith(root + "/");

type Cancellation = { throwIfAborted(): void };
type Topology = ReturnType<typeof buildTopology>;

function quantity(n: number, singular: string, plural = singular + "s") {
  return `${n} ${n === 1 ? singular : plural}`;
}

function buildTopology(index: ProjectIndex, signal?: Cancellation) {
  const files = new Map(index.modules.map((m) => [m.id, m]));
  const byPath = new Map(index.modules.map((m) => [m.path, m]));
  const owners = new Map<string, string>();
  const folders = new Map<string, string[]>();
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();
  const declarations = new Map<string, string[]>();
  for (const file of files.values()) {
    signal?.throwIfAborted();
    outgoing.set(file.id, new Set());
    incoming.set(file.id, new Set());
    declarations.set(file.id, []);
    for (const symbol of file.symbols) owners.set(symbol.id, file.id);
    const folder = directory(file.path);
    const members = folders.get(folder) ?? [];
    members.push(file.id);
    folders.set(folder, members);
  }
  for (const file of files.values()) {
    for (const link of file.dependencies) {
      if (!link.target || !files.has(link.target) || file.id === link.target) continue;
      outgoing.get(file.id)?.add(link.target);
      incoming.get(link.target)?.add(file.id);
      declarations.get(link.target)?.push(link.id);
    }
  }
  function modulesFor(symbols: readonly string[]) {
    const ids = new Set<string>();
    for (const id of symbols) {
      const file = owners.get(id);
      if (!file) throw new Error("Diagnostic symbol is outside the captured index.");
      ids.add(file);
    }
    return [...ids];
  }
  function internalLinks(modules: string[]) {
    const ids = new Set(modules);
    return modules.flatMap(
      (id) =>
        files
          .get(id)
          ?.dependencies.filter((d) => d.target && ids.has(d.target))
          .map((d) => d.id) ?? [],
    );
  }

  return { files, byPath, outgoing, incoming, declarations, folders, modulesFor, internalLinks };
}

function checkBoundaries(
  { files }: Topology,
  policy: DiagnosticPolicy,
  findings: Finding[],
  signal?: Cancellation,
) {
  return policy.boundaries.map((rule) => {
    signal?.throwIfAborted();
    const links: string[] = [];
    const modules = new Set<string>();
    const endpoints: string[] = [];
    let from = false,
      to = false;
    for (const file of files.values()) {
      const source = within(file.path, rule.from);
      const destination = within(file.path, rule.to);
      if (source || destination) endpoints.push(file.id);
      if (destination) to = true;
      if (!source) continue;
      from = true;
      for (const link of file.dependencies) {
        const target = link.target && files.get(link.target);
        if (!target || !within(target.path, rule.to)) continue;
        links.push(link.id);
        modules.add(file.id);
        modules.add(target.id);
      }
    }
    const inScope = from && to;
    findings.push({
      rule: !inScope
        ? "unchecked"
        : !links.length
          ? "checked"
          : rule.level === "required"
            ? "denied"
            : "advisory",
      title: `${rule.from} → ${rule.to}`,
      detail: `${rule.level} · ${inScope ? quantity(links.length, "match", "matches") : "outside scope"} · ${rule.reason}`,
      modules: links.length ? [...modules] : endpoints,
      links,
      symbols: [],
    });
    return { ...rule, inScope, matches: links.length };
  });
}

function analyzeRegions(graph: Topology, findings: Finding[], signal?: Cancellation) {
  const { outgoing, incoming, internalLinks, files, folders } = graph;
  for (const group of stronglyConnected(outgoing, incoming)) {
    signal?.throwIfAborted();
    const first = group[0];
    if (!first) continue;
    const links = internalLinks(group);
    if (group.length === 1 && !links.length) continue;
    findings.push({
      rule: "cycle",
      title: `Dependency cycle · ${files.get(first)?.path}`,
      detail:
        group.length === 1
          ? `Self-dependency · ${quantity(links.length, "declaration")}`
          : `${group.length} mutually reachable modules with ${links.length} internal declarations.`,
      modules: group,
      links,
      symbols: [],
    });
  }
  const regions = [];
  for (const [folder, members] of folders) {
    const parts = components(members, (id) => [
      ...(outgoing.get(id) ?? []),
      ...(incoming.get(id) ?? []),
    ]);
    regions.push({ directory: folder, components: parts });
    const external = new Set<string>();
    const links: string[] = [];
    for (const id of members) {
      for (const link of files.get(id)?.dependencies ?? []) {
        const target = link.target && files.get(link.target);
        if (!target || directory(target.path) === folder) continue;
        external.add(id);
        external.add(target.id);
        links.push(link.id);
      }
    }
    if (links.length)
      findings.push({
        rule: "crossing",
        title: folder,
        detail: `Outgoing declarations across directory boundaries · ${links.length}`,
        modules: [...external],
        links,
        symbols: [],
      });
    if (members.length > 1)
      findings.push({
        rule: parts.length > 1 ? "disconnected" : "connected",
        title: folder,
        detail: `${members.length} files form ${quantity(parts.length, "connected set")} using imports and re-exports inside this directory, ignoring direction.`,
        modules: members,
        links: internalLinks(members),
        symbols: [],
      });
  }

  return regions;
}

function traceContributions(
  index: ProjectIndex,
  { byPath, modulesFor }: Topology,
  { policy, forward }: DiagnosticEvidence,
  findings: Finding[],
  signal?: Cancellation,
) {
  const contributions = new Map<string, string[]>();
  const workflows = policy.workflows.map(({ name, file, symbol }) => {
    signal?.throwIfAborted();
    const owner = byPath.get(file);
    const entry = owner?.symbols.find((s) => s.name === symbol)?.id;
    const trace = entry ? forward(entry) : undefined;
    if (!trace) {
      findings.push({
        rule: "missingEntry",
        title: name,
        detail: `Cannot trace ${symbol} in ${file}.`,
        modules: owner ? [owner.id] : [],
        links: [],
        symbols: [],
      });
      return { name, entry: null, truncated: false, gaps: 0, symbols: [] };
    }
    if (
      trace.entry !== entry ||
      trace.direction !== "forward" ||
      trace.revision !== index.revision ||
      trace.repository !== index.repository ||
      trace.analyzer !== index.analyzer
    )
      throw new Error("Trace and diagnostic scope disagree.");
    const symbols = [...new Set(trace.steps.map((s) => s.symbol))];
    const modules = modulesFor(symbols);
    const gaps = trace.steps.filter((s) => s.kind === "unresolved" || s.kind === "boundary").length;
    for (const id of modules) {
      const names = contributions.get(id) ?? [];
      names.push(name);
      contributions.set(id, names);
    }
    findings.push({
      rule: "flow",
      title: name,
      detail: `${quantity(symbols.length, "implementation")} in ${quantity(modules.length, "module")} · ${quantity(gaps, "gap")}${trace.truncated ? " · truncated" : ""}`,
      modules,
      links: [],
      symbols,
    });
    return { name, entry: trace.entry, truncated: trace.truncated, gaps, symbols };
  });

  return { workflows, contributions };
}

function profileModules(
  graph: Topology,
  policy: DiagnosticPolicy,
  contributions: ReadonlyMap<string, string[]>,
  findings: Finding[],
  signal?: Cancellation,
) {
  const { files, incoming, outgoing, declarations, byPath } = graph;
  const roles = new Map(policy.roles.map((role) => [role.file, role]));
  const profiles = [];
  for (const file of files.values()) {
    signal?.throwIfAborted();
    const { id, path } = file;
    const role = roles.get(path);
    const workflows = contributions.get(id) ?? [];
    const fanIn = incoming.get(id)?.size ?? 0;
    const peers = outgoing.get(id) ?? new Set<string>();
    const fanOut = peers.size;
    const crossDirectory = [...peers].filter(
      (target) => directory(files.get(target)?.path ?? "") !== directory(path),
    ).length;
    const unresolved = file.dependencies.filter((d) => !d.target).length;
    profiles.push({
      module: id,
      fanIn,
      fanOut,
      crossDirectory,
      unresolved,
      workflows,
      role: role?.kind ?? null,
    });
    findings.push({
      rule: "peers",
      title: path,
      detail: `${quantity(fanIn, "distinct consumer")} · ${quantity(fanOut, "dependency", "dependencies")} · ${crossDirectory} outside the directory · ${quantity(unresolved, "unresolved declaration")}`,
      modules: [id],
      links: [...(declarations.get(id) ?? []), ...file.dependencies.map((d) => d.id)],
      symbols: [],
    });
    if (role)
      findings.push({
        rule: "role",
        title: path,
        detail: `Declared ${role.kind} · ${role.reason}`,
        modules: [id],
        links: [],
        symbols: [],
      });
    else if (!fanIn)
      findings.push({
        rule: "noConsumer",
        title: path,
        detail: "No indexed incoming import or re-export.",
        modules: [id],
        links: [],
        symbols: [],
      });
    else if (!workflows.length && policy.workflows.length)
      findings.push({
        rule: "unmapped",
        title: path,
        detail: "No implementation reached in the selected workflows.",
        modules: [id],
        links: [],
        symbols: [],
      });
  }

  for (const role of roles.values()) {
    if (!byPath.has(role.file))
      findings.push({
        rule: "missingRole",
        title: role.file,
        detail: `Declared ${role.kind} outside this index · ${role.reason}`,
        modules: [],
        links: [],
        symbols: [],
      });
  }
  return profiles;
}

export function diagnose(
  index: ProjectIndex,
  observations: DiagnosticEvidence,
  signal?: Cancellation,
): Diagnostics {
  signal?.throwIfAborted();
  const findings: Finding[] = [];
  const graph = buildTopology(index, signal);
  const { policy, clones, wrappers = [] } = observations;
  const boundaries = checkBoundaries(graph, policy, findings, signal);
  const regions = analyzeRegions(graph, findings, signal);
  for (const symbols of clones) {
    const modules = graph.modulesFor(symbols);
    findings.push({
      rule: "similar",
      title: `${symbols.length} matching function bodies`,
      detail:
        "The syntax matches after formatting, comments and local binding names are normalized. Signatures and callers can differ.",
      modules,
      links: [],
      symbols,
    });
  }
  const symbolNames = new Map<string, string>();
  for (const file of index.modules) {
    for (const sym of file.symbols) symbolNames.set(sym.id, `${sym.name} (${file.path})`);
  }
  for (const { symbol, target } of wrappers) {
    signal?.throwIfAborted();
    const modules = graph.modulesFor([symbol, target]);
    findings.push({
      rule: "wrapper",
      title: symbolNames.get(symbol) ?? symbol,
      detail: `Forwards parameters unchanged to ${symbolNames.get(target) ?? target}.`,
      modules,
      links: [],
      symbols: [symbol, target],
    });
  }

  const { workflows, contributions } = traceContributions(
    index,
    graph,
    observations,
    findings,
    signal,
  );
  const profiles = profileModules(graph, policy, contributions, findings, signal);
  const { repository, revision, analyzer } = index;
  return {
    repository,
    revision,
    analyzer,
    schemaVersion: 1,
    scope: "static-diagnostics",
    rules: diagnosticRules,
    findings,
    profiles,
    regions,
    boundaries,
    workflows,
  };
}
