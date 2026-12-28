import {
  type ArchitectureBlueprint,
  type ArchitectureDiff,
  type ArchitectureIntent,
  type BlueprintReconciliation,
  type BlueprintTemplateId,
  type BoundaryRule,
  buildCapabilityMap,
  buildCustomFeatureStory,
  type DetectedFramework,
  discoverProductCapabilities,
  type FeatureEvolution,
  type FeatureMap,
  type FunctionTrace,
  type LogicDiagram,
  type PlatformFeature,
  type ProductCapabilityMap,
  type ProductCapabilitySummary,
  type ProjectIndex,
  type Step,
  type TraceQuery,
} from "@codemap/air";
import {
  demoOpenWorkspace,
  demoRequest,
  demoSaveBlueprint,
  demoSavePolicyBoundaries,
  isStaticDemo,
} from "./demo-adapter.js";
import type { Graph } from "./graph.js";
import { getMcpBridge } from "./mcp-bridge.js";

export async function capabilitiesCatalog(
  model: Graph,
  signal: AbortSignal,
): Promise<readonly ProductCapabilitySummary[]> {
  if (isStaticDemo()) {
    return discoverProductCapabilities(model.index, model.intent);
  }
  const res = await request("capabilities", { revision: model.index.revision }, signal);
  const parsed: unknown = await res.json();
  if (!Array.isArray(parsed)) throw new Error("Invalid capabilities payload.");
  return parsed as readonly ProductCapabilitySummary[];
}

export async function capabilityMapQuery(
  model: Graph,
  params: { readonly id?: string; readonly query?: string },
  signal: AbortSignal,
): Promise<ProductCapabilityMap> {
  if (isStaticDemo()) {
    if (params.id) {
      const caps = discoverProductCapabilities(model.index, model.intent);
      const hit = caps.find((c) => c.id === params.id);
      if (hit) {
        return buildCapabilityMap(model.index, model.intent, undefined, {
          id: hit.id,
          title: hit.title,
          summary: hit.summary,
          source: "discovered",
          moduleIds: hit.moduleIds,
          buildFromScratch: true,
        });
      }
    }
    return buildCustomFeatureStory(model.index, model.intent, undefined, {
      ...(params.query ? { query: params.query } : {}),
      buildFromScratch: true,
    });
  }
  const q: Record<string, string> = { revision: model.index.revision };
  if (params.id) q["id"] = params.id;
  if (params.query) q["query"] = params.query;
  const res = await request("capability", q, signal);
  const parsed: unknown = await res.json();
  if (!record(parsed) || !Array.isArray(parsed["modules"])) {
    throw new Error("Invalid capability map payload.");
  }
  return parsed as unknown as ProductCapabilityMap;
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function collection(value: unknown, valid: (v: Record<string, unknown>) => boolean) {
  return Array.isArray(value) && value.every((v) => record(v) && valid(v));
}
function evidence(value: unknown, length: number) {
  if (!record(value)) return false;
  const start = value["start"],
    end = value["end"];
  return (
    typeof start === "number" &&
    typeof end === "number" &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    start < end &&
    end <= length
  );
}
function validIndex(value: unknown): value is ProjectIndex {
  return (
    record(value) &&
    value["schemaVersion"] === 2 &&
    (value["scope"] === "typescript-project" ||
      value["scope"] === "python-project" ||
      value["scope"] === "polyglot-project") &&
    value["evidence"] === "static" &&
    typeof value["repository"] === "string" &&
    typeof value["revision"] === "string" &&
    typeof value["analyzer"] === "string" &&
    typeof value["config"] === "string" &&
    collection(value["modules"], (m) => {
      const length = m["length"];
      const link = (v: Record<string, unknown>) =>
        typeof v["name"] === "string" && (v["target"] === null || typeof v["target"] === "string");
      return (
        typeof m["path"] === "string" &&
        typeof m["id"] === "string" &&
        typeof m["config"] === "string" &&
        typeof length === "number" &&
        length >= 0 &&
        collection(m["exports"], link) &&
        collection(
          m["references"],
          (r) => typeof r["target"] === "string" && evidence(r["range"], length),
        ) &&
        collection(
          m["symbols"],
          (s) =>
            typeof s["name"] === "string" &&
            typeof s["id"] === "string" &&
            collection(
              s["declarations"],
              (d) => typeof d["kind"] === "string" && evidence(d["range"], length),
            ),
        ) &&
        collection(
          m["dependencies"],
          (d) =>
            typeof d["id"] === "string" &&
            typeof d["specifier"] === "string" &&
            (d["kind"] === "import" || d["kind"] === "re-export") &&
            (d["target"] === null || typeof d["target"] === "string") &&
            typeof d["typeOnly"] === "boolean" &&
            evidence(d["range"], length) &&
            collection(
              d["bindings"],
              (b) => link(b) && typeof b["typeOnly"] === "boolean" && evidence(b["range"], length),
            ),
        )
      );
    })
  );
}

const cacheableEndpoints = new Set([
  "capabilities",
  "capability",
  "features",
  "feature-evolution",
  "feature-map",
  "file-logic",
  "diagnostics",
  "functions",
  "diff-refs",
  "diff",
  "source",
]);

let cachedRevision = "";
const responseCache = new Map<string, { readonly body: string; readonly type: string }>();
const inflightRequests = new Map<
  string,
  Promise<{ readonly body: string; readonly type: string }>
>();
let activeBusyCount = 0;

function updateProgressBar() {
  const bar = document.getElementById("viewport-progress");
  if (bar) bar.hidden = activeBusyCount === 0;
}

export function clearRevisionCache() {
  cachedRevision = "";
  responseCache.clear();
  inflightRequests.clear();
}

function cacheKeyFor(path: string, params: Record<string, string>): string | undefined {
  if (!cacheableEndpoints.has(path)) return undefined;
  const rev = params["revision"];
  if (!rev) return undefined;
  if (cachedRevision && cachedRevision !== rev) {
    responseCache.clear();
    inflightRequests.clear();
  }
  cachedRevision = rev;
  const sorted = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k] ?? ""}`)
    .join("&");
  return `${path}?${sorted}`;
}

export function prewarmLightweight(model: Graph) {
  if (isStaticDemo()) return;
  const rev = model.index.revision;
  const run = () => {
    if (cachedRevision && cachedRevision !== rev) return;
    const ctrl = new AbortController();
    // Quietly warm fast derived caches in the background so first clicks on Features & Trace are instant.
    void request("capabilities", { revision: rev }, ctrl.signal, { silent: true }).catch(() => {});
    void request("features", { revision: rev }, ctrl.signal, { silent: true }).catch(() => {});
    void request("functions", { revision: rev }, ctrl.signal, { silent: true }).catch(() => {});
  };
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === "function") {
    win.requestIdleCallback(run, { timeout: 1200 });
  } else {
    window.setTimeout(run, 220);
  }
}

export async function request(
  path: string,
  params: Record<string, string>,
  signal: AbortSignal,
  opts?: { readonly silent?: boolean },
) {
  if (isStaticDemo()) {
    const response = await demoRequest(path, params);
    if (!response.ok) throw new Error(await response.text());
    return response;
  }
  const key = cacheKeyFor(path, params);
  if (key) {
    const hit = responseCache.get(key);
    if (hit) {
      return new Response(hit.body, { status: 200, headers: { "Content-Type": hit.type } });
    }
    const existing = inflightRequests.get(key);
    if (existing) {
      const done = await existing;
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      return new Response(done.body, { status: 200, headers: { "Content-Type": done.type } });
    }
  }

  const showBar = !opts?.silent && path !== "index" && path !== "workspaces";
  if (showBar) {
    activeBusyCount += 1;
    updateProgressBar();
  }

  const exec = async (): Promise<Response> => {
    const bridge = getMcpBridge();
    const response = bridge
      ? await bridge.request(path, params, "GET")
      : await fetch(`/${path}?${new URLSearchParams(params)}`, {
          headers: { "X-CodeMap": "canvas" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        });
    if (!response.ok) throw new Error(await response.text());
    if (key && response.status === 200) {
      const body = await response.text();
      const type = response.headers.get("Content-Type") ?? "application/json; charset=utf-8";
      if (responseCache.size >= 160) {
        const first = responseCache.keys().next().value;
        if (first) responseCache.delete(first);
      }
      responseCache.set(key, { body, type });
      return new Response(body, { status: 200, headers: { "Content-Type": type } });
    }
    return response;
  };

  try {
    if (key) {
      const promise = exec().then(async (res) => ({
        body: await res.text(),
        type: res.headers.get("Content-Type") ?? "application/json; charset=utf-8",
      }));
      inflightRequests.set(key, promise);
      try {
        const done = await promise;
        return new Response(done.body, { status: 200, headers: { "Content-Type": done.type } });
      } finally {
        inflightRequests.delete(key);
      }
    }
    return await exec();
  } finally {
    if (showBar) {
      activeBusyCount = Math.max(0, activeBusyCount - 1);
      updateProgressBar();
    }
  }
}

export async function load(revision: string, force: boolean, signal: AbortSignal) {
  const response = await request("index", force ? { revision, force: "1" } : { revision }, signal);
  if (response.status === 204) return;
  const value: unknown = await response.json();
  if (!validIndex(value)) throw new Error("Invalid project index. Rebuild the local server.");
  return value;
}
export async function source(id: string, revision: string, signal: AbortSignal) {
  const response = await request("source", { id, revision }, signal);
  // Keep the BOM because AIR offsets count it.
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    await response.arrayBuffer(),
  );
}

export async function functions(model: Graph, signal: AbortSignal): Promise<Set<string>> {
  const { revision } = model.index;
  const value: unknown = await (await request("functions", { revision }, signal)).json();
  if (!strings(value)) throw new Error("Invalid trace entries.");
  return new Set(value.filter((id) => model.symbols.has(id)));
}

const kinds: ReadonlySet<string> = new Set([
  "entry",
  "parameter",
  "bind",
  "write",
  "decision",
  "return",
  "throw",
  "await",
  "unresolved",
  "boundary",
  "call",
] satisfies Step["kind"][]);
export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}
export function validTrace(
  value: unknown,
  model: Graph,
  query: TraceQuery,
): value is FunctionTrace {
  const { index, symbols } = model;
  const ids = new Map<string, string>();
  if (!record(value)) return false;
  const {
    schemaVersion,
    evidence: origin,
    entry,
    direction,
    repository,
    revision,
    analyzer,
    truncated,
    steps,
    slice,
  } = value;
  if (
    schemaVersion !== 1 ||
    origin !== "static" ||
    entry !== query.entry ||
    direction !== query.direction ||
    revision !== index.revision ||
    repository !== index.repository ||
    analyzer !== index.analyzer ||
    typeof truncated !== "boolean"
  )
    return false;
  const valid = collection(
    steps,
    ({ id, kind, target, predicate, storage, symbol, range, label, inputs, guards }) => {
      if (
        typeof id !== "string" ||
        ids.has(id) ||
        typeof symbol !== "string" ||
        typeof kind !== "string"
      )
        return false;
      if (!ids.size && (symbol !== entry || kind !== "entry")) return false;
      const validStep =
        kinds.has(kind) &&
        (predicate === undefined ||
          (kind === "decision" &&
            (predicate === "truthy" || predicate === "nullish" || predicate === "catch"))) &&
        (storage === undefined ||
          ((kind === "write" || kind === "bind") &&
            record(storage) &&
            (storage["scope"] === "local" || storage["scope"] === "module") &&
            typeof storage["offset"] === "number" &&
            Number.isInteger(storage["offset"]) &&
            storage["offset"] >= 0 &&
            storage["offset"] < (symbols.get(symbol)?.file.length ?? 0))) &&
        (kind !== "call" || (typeof target === "string" && symbols.has(target))) &&
        typeof label === "string" &&
        strings(inputs) &&
        inputs.every((input) => ids.has(input)) &&
        evidence(range, symbols.get(symbol)?.file.length ?? -1) &&
        collection(
          guards,
          ({ decision, branch }) =>
            typeof decision === "string" &&
            ids.get(decision) === "decision" &&
            typeof branch === "string",
        );
      if (validStep) ids.set(id, kind);
      return validStep;
    },
  );
  return (
    valid &&
    ids.size > 0 &&
    (query.criterion === undefined
      ? slice === null
      : strings(slice) && slice.includes(query.criterion) && slice.every((id) => ids.has(id)))
  );
}

export async function trace(model: Graph, query: TraceQuery, signal: AbortSignal) {
  const params = { revision: model.index.revision, ...query };
  const response = await request("trace", params, signal);
  const value: unknown = await response.json();
  if (!validTrace(value, model, query)) throw new Error("Trace does not match the current index.");
  return value;
}

export interface FileFunctionSummary {
  readonly id: string;
  readonly name: string;
  readonly range: { readonly start: number; readonly end: number };
  readonly params: readonly string[];
  readonly summary: {
    readonly steps: number;
    readonly branches: number;
    readonly calls: number;
    readonly externalCalls: number;
    readonly returns: number;
    readonly throws: number;
  };
  readonly calls: readonly {
    readonly target: string;
    readonly name: string;
    readonly moduleId: string;
    readonly modulePath: string;
  }[];
  readonly externalCalls: readonly string[];
  readonly diagram: LogicDiagram;
}

export interface FileLogicData {
  readonly repository: string;
  readonly revision: string;
  readonly analyzer: string;
  readonly moduleId: string;
  readonly path: string;
  readonly functions: readonly FileFunctionSummary[];
  readonly internalEdges: readonly {
    readonly from: string;
    readonly to: string;
    readonly count: number;
  }[];
}

function validFileLogic(value: unknown, model: Graph, moduleId: string): value is FileLogicData {
  if (!record(value)) return false;
  const { index } = model;
  return (
    value["repository"] === index.repository &&
    value["revision"] === index.revision &&
    value["analyzer"] === index.analyzer &&
    value["moduleId"] === moduleId &&
    typeof value["path"] === "string" &&
    collection(
      value["functions"],
      (fn) =>
        typeof fn["id"] === "string" &&
        typeof fn["name"] === "string" &&
        record(fn["summary"]) &&
        record(fn["diagram"]) &&
        Array.isArray(fn["diagram"]["nodes"]) &&
        Array.isArray(fn["diagram"]["edges"]),
    ) &&
    collection(
      value["internalEdges"],
      (edge) =>
        typeof edge["from"] === "string" &&
        typeof edge["to"] === "string" &&
        typeof edge["count"] === "number",
    )
  );
}

export async function fileLogic(
  model: Graph,
  moduleId: string,
  signal: AbortSignal,
): Promise<FileLogicData> {
  const response = await request(
    "file-logic",
    { id: moduleId, revision: model.index.revision },
    signal,
  );
  const value: unknown = await response.json();
  if (!validFileLogic(value, model, moduleId)) {
    throw new Error("File logic does not match the current revision.");
  }
  return value;
}

export interface FeatureCatalog {
  readonly repository: string;
  readonly revision: string;
  readonly analyzer: string;
  readonly intent: ArchitectureIntent;
  readonly features: readonly PlatformFeature[];
}

function validFeatureCatalog(value: unknown, model: Graph): value is FeatureCatalog {
  if (!record(value)) return false;
  const { index } = model;
  return (
    value["repository"] === index.repository &&
    value["revision"] === index.revision &&
    value["analyzer"] === index.analyzer &&
    record(value["intent"]) &&
    record(value["intent"]["modules"]) &&
    record(value["intent"]["groups"]) &&
    collection(
      value["features"],
      (item) =>
        typeof item["id"] === "string" &&
        typeof item["title"] === "string" &&
        (item["category"] === "surface" ||
          item["category"] === "workflow" ||
          item["category"] === "capability") &&
        typeof item["moduleId"] === "string" &&
        typeof item["filePath"] === "string" &&
        typeof item["folder"] === "string" &&
        typeof item["group"] === "string" &&
        typeof item["upstreamCount"] === "number" &&
        typeof item["folderCount"] === "number" &&
        typeof item["summary"] === "string",
    )
  );
}

export async function featuresCatalog(model: Graph, signal: AbortSignal): Promise<FeatureCatalog> {
  const response = await request("features", { revision: model.index.revision }, signal);
  const value: unknown = await response.json();
  if (!validFeatureCatalog(value, model)) {
    throw new Error("Feature catalog does not match the current revision.");
  }
  return value;
}

function validFeatureEvolution(value: unknown, model: Graph): value is FeatureEvolution {
  if (!record(value)) return false;
  const { index } = model;
  return (
    value["repository"] === index.repository &&
    value["revision"] === index.revision &&
    value["analyzer"] === index.analyzer &&
    value["evidence"] === "static" &&
    typeof value["title"] === "string" &&
    typeof value["rootModuleId"] === "string" &&
    typeof value["rootPath"] === "string" &&
    typeof value["maxLayer"] === "number" &&
    typeof value["truncated"] === "boolean" &&
    typeof value["summary"] === "string" &&
    collection(
      value["folders"],
      (f) =>
        typeof f["path"] === "string" &&
        typeof f["name"] === "string" &&
        typeof f["moduleCount"] === "number" &&
        typeof f["minLayer"] === "number" &&
        typeof f["maxLayer"] === "number" &&
        typeof f["isFinalFolder"] === "boolean",
    ) &&
    collection(
      value["modules"],
      (m) =>
        typeof m["order"] === "number" &&
        typeof m["layer"] === "number" &&
        (m["stage"] === "foundation" || m["stage"] === "evolution" || m["stage"] === "final") &&
        typeof m["moduleId"] === "string" &&
        typeof m["path"] === "string" &&
        typeof m["folder"] === "string" &&
        typeof m["group"] === "string" &&
        typeof m["roleLabel"] === "string" &&
        strings(m["primarySymbols"]) &&
        strings(m["importedFrom"]) &&
        strings(m["providesTo"]) &&
        typeof m["narrative"] === "string",
    ) &&
    collection(
      value["edges"],
      (e) =>
        typeof e["from"] === "string" &&
        typeof e["to"] === "string" &&
        typeof e["count"] === "number" &&
        (e["kind"] === "import" || e["kind"] === "re-export" || e["kind"] === "mixed") &&
        typeof e["crossFolder"] === "boolean",
    )
  );
}

export async function featureEvolutionQuery(
  model: Graph,
  params: {
    readonly moduleId?: string;
    readonly entry?: string;
    readonly query?: string;
    readonly title?: string;
  },
  signal: AbortSignal,
): Promise<FeatureEvolution> {
  const qs: Record<string, string> = { revision: model.index.revision };
  if (params.moduleId) qs["module"] = params.moduleId;
  if (params.entry) qs["entry"] = params.entry;
  if (params.query) qs["query"] = params.query;
  if (params.title) qs["title"] = params.title;
  const response = await request("feature-evolution", qs, signal);
  const value: unknown = await response.json();
  if (!validFeatureEvolution(value, model)) {
    throw new Error("Feature evolution does not match the current revision.");
  }
  return value;
}

function validFeatureMap(value: unknown, model: Graph): value is FeatureMap {
  if (!record(value)) return false;
  const { index } = model;
  return (
    value["repository"] === index.repository &&
    value["revision"] === index.revision &&
    value["analyzer"] === index.analyzer &&
    value["evidence"] === "static" &&
    typeof value["title"] === "string" &&
    typeof value["entry"] === "string" &&
    typeof value["truncated"] === "boolean" &&
    typeof value["gaps"] === "number" &&
    typeof value["summary"] === "string" &&
    strings(value["groups"]) &&
    collection(
      value["stages"],
      (s) =>
        typeof s["order"] === "number" &&
        typeof s["symbolId"] === "string" &&
        typeof s["symbolName"] === "string" &&
        typeof s["moduleId"] === "string" &&
        typeof s["modulePath"] === "string" &&
        typeof s["group"] === "string" &&
        (s["role"] === "entry" ||
          s["role"] === "orchestrator" ||
          s["role"] === "collaborator" ||
          s["role"] === "leaf") &&
        strings(s["calls"]) &&
        typeof s["branches"] === "number" &&
        typeof s["returns"] === "number" &&
        typeof s["throws"] === "number" &&
        typeof s["narrative"] === "string",
    ) &&
    collection(
      value["edges"],
      (e) =>
        typeof e["from"] === "string" &&
        typeof e["to"] === "string" &&
        typeof e["count"] === "number" &&
        typeof e["crossGroup"] === "boolean",
    )
  );
}

export async function featureMapQuery(
  model: Graph,
  params: { readonly entry?: string; readonly query?: string; readonly title?: string },
  signal: AbortSignal,
): Promise<FeatureMap> {
  const qs: Record<string, string> = { revision: model.index.revision };
  if (params.entry) qs["entry"] = params.entry;
  if (params.query) qs["query"] = params.query;
  if (params.title) qs["title"] = params.title;
  const response = await request("feature-map", qs, signal);
  const value: unknown = await response.json();
  if (!validFeatureMap(value, model)) {
    throw new Error("Feature map does not match the current revision.");
  }
  return value;
}

export interface GitCommitOption {
  readonly ref: string;
  readonly shortSha: string;
  readonly label: string;
  readonly subject: string;
}

export interface GitDiffRefs {
  readonly available: boolean;
  readonly dirty: boolean;
  readonly defaultBase: string | null;
  readonly refs: readonly GitCommitOption[];
}

function validDiffRefs(value: unknown): value is GitDiffRefs {
  return (
    record(value) &&
    typeof value["available"] === "boolean" &&
    typeof value["dirty"] === "boolean" &&
    (value["defaultBase"] === null || typeof value["defaultBase"] === "string") &&
    collection(
      value["refs"],
      (r) =>
        typeof r["ref"] === "string" &&
        typeof r["shortSha"] === "string" &&
        typeof r["label"] === "string" &&
        typeof r["subject"] === "string",
    )
  );
}

export async function diffRefsQuery(model: Graph, signal: AbortSignal): Promise<GitDiffRefs> {
  const response = await request("diff-refs", { revision: model.index.revision }, signal);
  const value: unknown = await response.json();
  if (!validDiffRefs(value)) {
    throw new Error("Invalid git diff refs payload.");
  }
  return value;
}

function validArchitectureDiff(value: unknown, model: Graph): value is ArchitectureDiff {
  if (!record(value)) return false;
  const { index } = model;
  return (
    value["repository"] === index.repository &&
    value["currentRevision"] === index.revision &&
    value["evidence"] === "static" &&
    typeof value["baseLabel"] === "string" &&
    typeof value["baseRevision"] === "string" &&
    typeof value["currentLabel"] === "string" &&
    typeof value["summary"] === "string" &&
    record(value["counts"]) &&
    collection(
      value["modules"],
      (m) =>
        typeof m["id"] === "string" &&
        typeof m["path"] === "string" &&
        typeof m["folder"] === "string" &&
        typeof m["group"] === "string" &&
        (m["status"] === "added" || m["status"] === "modified" || m["status"] === "removed") &&
        typeof m["summary"] === "string",
    ) &&
    collection(
      value["edges"],
      (e) =>
        typeof e["from"] === "string" &&
        typeof e["to"] === "string" &&
        (e["status"] === "added" || e["status"] === "removed") &&
        typeof e["crossFolder"] === "boolean",
    ) &&
    collection(
      value["impactedFeatures"],
      (f) =>
        typeof f["id"] === "string" &&
        typeof f["title"] === "string" &&
        typeof f["moduleId"] === "string" &&
        typeof f["filePath"] === "string" &&
        typeof f["changedDirect"] === "boolean" &&
        typeof f["changedUpstreamCount"] === "number" &&
        typeof f["summary"] === "string",
    )
  );
}

export async function architectureDiffQuery(
  model: Graph,
  base: string | undefined,
  signal: AbortSignal,
): Promise<ArchitectureDiff> {
  const qs: Record<string, string> = { revision: model.index.revision };
  if (base) qs["base"] = base;
  const response = await request("diff", qs, signal);
  const value: unknown = await response.json();
  if (!validArchitectureDiff(value, model)) {
    throw new Error("Architectural diff does not match the current revision.");
  }
  return value;
}

export interface WorkspaceEntry {
  readonly rootDir: string;
  readonly name: string;
  readonly source: "local" | "github";
  readonly displayTarget: string;
}

export interface WorkspaceState {
  readonly active: WorkspaceEntry;
  readonly recent: readonly WorkspaceEntry[];
  readonly frameworks: readonly DetectedFramework[];
}

function validWorkspaceEntry(value: unknown): value is WorkspaceEntry {
  return (
    record(value) &&
    typeof value["rootDir"] === "string" &&
    typeof value["name"] === "string" &&
    (value["source"] === "local" || value["source"] === "github") &&
    typeof value["displayTarget"] === "string"
  );
}

function validWorkspaceState(value: unknown): value is WorkspaceState {
  return (
    record(value) &&
    validWorkspaceEntry(value["active"]) &&
    Array.isArray(value["recent"]) &&
    value["recent"].every(validWorkspaceEntry) &&
    collection(
      value["frameworks"],
      (f) =>
        typeof f["id"] === "string" &&
        typeof f["label"] === "string" &&
        typeof f["kind"] === "string",
    )
  );
}

export async function workspacesQuery(signal: AbortSignal): Promise<WorkspaceState> {
  const response = await request("workspaces", {}, signal);
  const value: unknown = await response.json();
  if (!validWorkspaceState(value)) throw new Error("Invalid workspace metadata.");
  return value;
}

export async function openWorkspace(target: string, signal: AbortSignal): Promise<WorkspaceState> {
  if (isStaticDemo()) return demoOpenWorkspace(target);
  const bridge = getMcpBridge();
  const response = bridge
    ? await bridge.request("workspaces/open", {}, "POST", { target })
    : await fetch("/workspaces/open", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CodeMap": "canvas",
        },
        body: JSON.stringify({ target }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(65000)]),
      });
  if (!response.ok) throw new Error(await response.text());
  const value: unknown = await response.json();
  if (!validWorkspaceState(value)) throw new Error("Invalid workspace response.");
  return value;
}

export async function createBlueprintWorkspace(
  target: string,
  title: string | undefined,
  template: BlueprintTemplateId,
  signal: AbortSignal,
): Promise<WorkspaceState> {
  if (isStaticDemo()) {
    throw new Error(
      "Run `npx codemap --blueprint` locally to create a new blueprint folder on disk.",
    );
  }
  const response = await fetch("/workspaces/new-blueprint", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-CodeMap": "canvas",
    },
    body: JSON.stringify({ target, ...(title ? { title } : {}), template }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!response.ok) throw new Error(await response.text());
  const value: unknown = await response.json();
  if (!validWorkspaceState(value)) throw new Error("Invalid greenfield workspace response.");
  return value;
}

export interface BlueprintPayload {
  readonly exists: boolean;
  readonly file: string;
  readonly stamp: string;
  readonly blueprint: ArchitectureBlueprint | null;
  readonly reconciliation: BlueprintReconciliation | null;
}

function validBlueprintPayload(value: unknown): value is BlueprintPayload {
  return (
    record(value) &&
    typeof value["exists"] === "boolean" &&
    typeof value["file"] === "string" &&
    typeof value["stamp"] === "string"
  );
}

export async function blueprintQuery(signal: AbortSignal): Promise<BlueprintPayload> {
  const response = await request("blueprint", {}, signal);
  const value: unknown = await response.json();
  if (!validBlueprintPayload(value)) throw new Error("Invalid blueprint response.");
  return value;
}

export async function saveBlueprint(
  blueprint: ArchitectureBlueprint,
  signal: AbortSignal,
): Promise<BlueprintPayload> {
  if (isStaticDemo()) return demoSaveBlueprint(blueprint);
  const bridge = getMcpBridge();
  const response = bridge
    ? await bridge.request("blueprint", {}, "POST", { blueprint })
    : await fetch("/blueprint", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CodeMap": "canvas",
        },
        body: JSON.stringify({ blueprint }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
  if (!response.ok) throw new Error(await response.text());
  const value: unknown = await response.json();
  if (!validBlueprintPayload(value)) throw new Error("Invalid saved blueprint response.");
  return value;
}

export async function savePolicyBoundaries(
  boundaries: readonly BoundaryRule[],
  signal: AbortSignal,
): Promise<{
  readonly saved: boolean;
  readonly file: string;
  readonly boundaries: readonly BoundaryRule[];
}> {
  if (isStaticDemo()) return demoSavePolicyBoundaries(boundaries);
  const bridge = getMcpBridge();
  const response = bridge
    ? await bridge.request("policy", {}, "POST", { boundaries })
    : await fetch("/policy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CodeMap": "canvas",
        },
        body: JSON.stringify({ boundaries }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
  if (!response.ok) throw new Error(await response.text());
  const value: unknown = await response.json();
  if (!record(value) || value["saved"] !== true || typeof value["file"] !== "string") {
    throw new Error("Invalid policy save response.");
  }
  return {
    saved: true,
    file: value["file"],
    boundaries: Array.isArray(value["boundaries"])
      ? (value["boundaries"] as BoundaryRule[])
      : boundaries,
  };
}
