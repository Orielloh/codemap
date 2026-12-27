import type { FunctionTrace, LogicDiagram, ProjectIndex, Step, TraceQuery } from "@codemap/air";
import type { Graph } from "./graph.js";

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
    value["scope"] === "typescript-project" &&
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

export async function request(path: string, params: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(`/${path}?${new URLSearchParams(params)}`, {
    headers: { "X-CodeMap": "canvas" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!response.ok) throw new Error(await response.text());
  return response;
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
  if (!strings(value) || !value.every((id) => model.symbols.has(id)))
    throw new Error("Invalid trace entries.");
  return new Set(value);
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
