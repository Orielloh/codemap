import type { DiagnosticRule, Diagnostics, Finding } from "@codemap/air";
import { collection, record, request, strings } from "./data.js";
import type { Graph } from "./graph.js";

export const labels = {
  denied: "Boundary violation",
  advisory: "Boundary warning",
  checked: "Boundary clean",
  unchecked: "Rule out of scope",
  connected: "Cohesive folder",
  disconnected: "Unrelated file groups",
  peers: "Module connections",
  cycle: "Circular dependency",
  crossing: "Cross-folder imports",
  similar: "Duplicate logic",
  wrapper: "Pass-through wrapper",
  flow: "Workflow path",
  role: "Declared entry/role",
  noConsumer: "No local importers",
  unmapped: "Not in a workflow",
  missingRole: "Missing role file",
  missingEntry: "Missing workflow entry",
} satisfies Record<Finding["rule"], string>;

const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
export const categories: DiagnosticRule["category"][] = [
  "Boundary",
  "Coupling",
  "Cohesion",
  "Redundancy",
  "Contribution",
];
const priorities: DiagnosticRule["severity"][] = ["Required", "Review", "Information"];

function guidance(value: unknown) {
  if (!record(value)) return false;
  const { category, severity, confidence, evidence, caveat, action, verify } = value;
  return (
    categories.some((c) => c === category) &&
    priorities.some((p) => p === severity) &&
    ["Verified", "Candidate", "Declared", "Unknown"].some((c) => c === confidence) &&
    ["Index", "Policy", "Syntax", "Trace"].some((e) => e === evidence) &&
    typeof caveat === "string" &&
    typeof action === "string" &&
    typeof verify === "string"
  );
}

export function validReport(value: unknown, model: Graph): value is Diagnostics {
  if (!record(value)) return false;
  const {
    schemaVersion,
    scope,
    revision,
    analyzer,
    repository,
    rules,
    findings,
    profiles,
    workflows,
    boundaries,
    regions,
  } = value;
  const { index, files, symbols, declarations } = model;
  if (
    schemaVersion !== 1 ||
    scope !== "static-diagnostics" ||
    revision !== index.revision ||
    analyzer !== index.analyzer ||
    repository !== index.repository ||
    !record(rules) ||
    !Object.keys(labels).every((key) => Object.hasOwn(rules, key) && guidance(rules[key]))
  )
    return false;
  const ids = (items: unknown, known: ReadonlyMap<string, unknown>) =>
    strings(items) && items.every((id) => known.has(id));
  const names = new Set<string>();
  const seen = new Set<string>();
  return (
    collection(workflows, ({ name, entry, gaps, truncated, symbols: members }) => {
      if (typeof name !== "string" || names.has(name)) return false;
      names.add(name);
      return (
        (entry === null || (typeof entry === "string" && symbols.has(entry))) &&
        count(gaps) &&
        typeof truncated === "boolean" &&
        ids(members, symbols)
      );
    }) &&
    collection(
      profiles,
      ({ module, fanIn, fanOut, crossDirectory, unresolved, role, workflows: features }) => {
        if (typeof module !== "string" || seen.has(module) || !files.has(module)) return false;
        seen.add(module);
        return (
          [fanIn, fanOut, crossDirectory, unresolved].every(count) &&
          (role === null || typeof role === "string") &&
          strings(features) &&
          features.every((n) => names.has(n))
        );
      },
    ) &&
    seen.size === files.size &&
    collection(
      regions,
      ({ directory, components }) =>
        typeof directory === "string" &&
        Array.isArray(components) &&
        components.every((group) => ids(group, files)),
    ) &&
    collection(
      boundaries,
      ({ from, to, level, reason, matches, inScope }) =>
        (level === "required" || level === "advisory") &&
        [from, to, reason].every((v) => typeof v === "string") &&
        count(matches) &&
        typeof inScope === "boolean",
    ) &&
    collection(
      findings,
      ({ rule, title, detail, modules, links, symbols: members }) =>
        typeof rule === "string" &&
        Object.hasOwn(labels, rule) &&
        typeof title === "string" &&
        typeof detail === "string" &&
        ids(modules, files) &&
        ids(links, declarations) &&
        ids(members, symbols),
    )
  );
}

function scopeReportToModel(raw: unknown, model: Graph): unknown {
  if (!record(raw)) return raw;
  const { files, symbols, declarations } = model;
  const rawWorkflows = Array.isArray(raw["workflows"]) ? raw["workflows"] : null;
  const rawProfiles = Array.isArray(raw["profiles"]) ? raw["profiles"] : null;
  const rawRegions = Array.isArray(raw["regions"]) ? raw["regions"] : null;
  const rawFindings = Array.isArray(raw["findings"]) ? raw["findings"] : null;
  if (!rawWorkflows || !rawProfiles || !rawRegions || !rawFindings) return raw;

  const workflows = rawWorkflows
    .filter((w) => record(w))
    .map((w) => ({
      ...w,
      entry: typeof w["entry"] === "string" && symbols.has(w["entry"]) ? w["entry"] : null,
      symbols: Array.isArray(w["symbols"])
        ? w["symbols"].filter((s) => typeof s === "string" && symbols.has(s))
        : [],
    }));
  const profiles = rawProfiles.filter(
    (p) => record(p) && typeof p["module"] === "string" && files.has(p["module"]),
  );
  const regions = rawRegions
    .filter((r) => record(r))
    .map((r) => ({
      ...r,
      components: Array.isArray(r["components"])
        ? r["components"]
            .map((grp) =>
              Array.isArray(grp) ? grp.filter((id) => typeof id === "string" && files.has(id)) : [],
            )
            .filter((grp) => grp.length > 0)
        : [],
    }))
    .filter((r) => r.components.length > 0);
  const findings = rawFindings
    .filter((f) => record(f))
    .map((f) => {
      const origMods = Array.isArray(f["modules"]) ? f["modules"] : [];
      const mods = origMods.filter((id) => typeof id === "string" && files.has(id));
      const links = Array.isArray(f["links"])
        ? f["links"].filter((id) => typeof id === "string" && declarations.has(id))
        : [];
      const syms = Array.isArray(f["symbols"])
        ? f["symbols"].filter((id) => typeof id === "string" && symbols.has(id))
        : [];
      return { origLen: origMods.length, item: { ...f, modules: mods, links, symbols: syms } };
    })
    .filter((entry) => entry.origLen === 0 || entry.item.modules.length > 0)
    .map((entry) => entry.item);

  return { ...raw, workflows, profiles, regions, findings };
}

export async function loadDiagnostics(model: Graph, signal: AbortSignal) {
  const response = await request("diagnostics", { revision: model.index.revision }, signal);
  const raw: unknown = await response.json();
  const report = scopeReportToModel(raw, model);
  if (!validReport(report, model)) throw new Error("Diagnostics do not match the current index.");
  return report;
}

export function healthModel(graph: Graph, report: Diagnostics) {
  const profiles = new Map(report.profiles.map((p) => [p.module, p]));
  const workflows = new Map(report.workflows.map((w) => [w.name, w]));
  const contributions = new Map<string, string[]>();
  for (const { name, symbols } of report.workflows) {
    for (const id of symbols) {
      const names = contributions.get(id) ?? [];
      names.push(name);
      contributions.set(id, names);
    }
  }
  function inspect(finding: Finding) {
    const participants = new Set(finding.symbols);
    const names = new Set<string>();
    const regions = new Set<string>();
    for (const link of finding.links) {
      const edge = graph.declarations.get(link);
      for (const peer of [edge?.from, edge?.to]) {
        if (!peer) continue;
        participants.add(peer.id);
        const owner = graph.owners.get(peer.id);
        if (owner) participants.add(owner.key);
      }
    }
    for (const id of finding.modules) {
      participants.add(id);
      const owner = graph.owners.get(id);
      if (owner) {
        participants.add(owner.key);
        regions.add(owner.key);
      }
      if (!finding.symbols.length)
        for (const feature of profiles.get(id)?.workflows ?? []) names.add(feature);
    }
    for (const id of finding.symbols)
      for (const name of contributions.get(id) ?? []) names.add(name);
    if (finding.rule === "checked" || finding.rule === "unchecked") names.clear();
    if (finding.rule === "flow" || finding.rule === "missingEntry") {
      names.clear();
      names.add(finding.title);
    }
    return {
      finding,
      regions,
      names,
      participants,
      links: new Set(finding.links),
      rule: report.rules[finding.rule],
    };
  }
  const results = report.findings.map(inspect);
  const fanOut = (f: Finding) => profiles.get(f.modules[0] ?? "")?.fanOut ?? 0;
  results.sort(
    (a, b) =>
      priorities.indexOf(a.rule.severity) - priorities.indexOf(b.rule.severity) ||
      Number(b.finding.rule === "flow") - Number(a.finding.rule === "flow") ||
      categories.indexOf(a.rule.category) - categories.indexOf(b.rule.category) ||
      (a.finding.rule === "peers" && b.finding.rule === "peers"
        ? fanOut(b.finding) - fanOut(a.finding)
        : 0),
  );
  const peers = new Map<string, ReturnType<typeof inspect>>();
  for (const review of results) {
    const { rule, modules } = review.finding;
    if (rule === "peers" && modules[0]) peers.set(modules[0], review);
  }
  return { results, workflows, contributions, peers, report, graph };
}
export type HealthModel = ReturnType<typeof healthModel>;
export type Review = HealthModel["results"][number];
