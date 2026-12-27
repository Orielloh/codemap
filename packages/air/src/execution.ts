import { evaluationCaseLimit } from "./evaluation.js";
import type { AnalysisContext, ProjectIndex, SourceRange } from "./project.js";
import type { FunctionTrace, Step } from "./trace.js";

export const executionLimit = 2048;

interface Point {
  readonly atUs: number;
  readonly step: number;
  readonly frame: number;
}
export type ExecutionEvent = Point &
  (
    | { readonly kind: "enter"; readonly parent: number | null }
    | { readonly kind: "fail" | "throw" | "catch"; readonly fault: number | null }
    | {
        readonly kind:
          | "exit"
          | "true"
          | "false"
          | "present"
          | "nullish"
          | "suspend"
          | "resume"
          | "call"
          | "return"
          | "write"
          | "bind";
      }
  );

export interface ExecutionCase {
  readonly range: SourceRange;
  readonly line: number;
  readonly status: "passed" | "failed";
  readonly elapsedUs: number;
  readonly cpuUs: number;
  readonly dropped: number;
  readonly events: readonly ExecutionEvent[];
}

export interface Execution extends AnalysisContext {
  readonly schemaVersion: 1;
  readonly scope: "runtime-execution";
  readonly entry: string;
  readonly config: string;
  readonly suite: string;
  readonly node: string;
  readonly recordedAt: string;
  readonly identity: string;
  readonly operations: readonly string[];
  readonly cases: readonly ExecutionCase[];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function matches(kind: unknown, step: Step) {
  switch (kind) {
    case "enter":
    case "exit":
    case "fail":
      return step.kind === "entry";
    case "true":
    case "false":
      return step.kind === "decision" && step.predicate === "truthy";
    case "nullish":
    case "present":
      return step.kind === "decision" && step.predicate === "nullish";
    case "catch":
      return step.kind === "decision" && step.predicate === "catch";
    case "suspend":
    case "resume":
      return step.kind === "await";
    case "bind":
    case "write":
    case "call":
    case "return":
    case "throw":
      return kind === step.kind;
    default:
      return false;
  }
}

function validEvents(
  events: unknown[],
  trace: FunctionTrace,
  elapsedUs: number,
): events is ExecutionEvent[] {
  const frames = new Map<number, Step>();
  let previous = 0;
  for (const [sequence, event] of events.entries()) {
    if (!record(event)) return false;
    const { atUs, kind, step, frame, parent, fault } = event;
    if (!count(atUs) || atUs < previous || atUs > elapsedUs || !count(step) || !count(frame))
      return false;
    previous = atUs;
    const operation = trace.steps[step];
    if (!operation || !matches(kind, operation)) return false;
    const keys = Object.keys(event).length;
    if (kind === "enter") {
      if (
        keys !== 5 ||
        frame !== sequence ||
        !(
          parent === null ||
          (count(parent) &&
            parent < sequence &&
            record(events[parent]) &&
            events[parent]["kind"] === "enter")
        )
      )
        return false;
      frames.set(frame, operation);
      continue;
    }
    const owner = frames.get(frame);
    if (!owner || owner.symbol !== operation.symbol) return false;
    if (kind === "exit" || kind === "fail") frames.delete(frame);
    if (kind === "fail" || kind === "throw" || kind === "catch") {
      if (keys !== 5 || !(fault === null || (count(fault) && fault > 0 && fault <= executionLimit)))
        return false;
    } else if (keys !== 4) return false;
  }
  // A pending invocation can outlive the observed test window.
  return true;
}

export function readExecution(
  value: unknown,
  index: ProjectIndex,
  trace: FunctionTrace,
): Execution {
  if (!record(value)) throw new Error("Expected a runtime report.");
  const {
    schemaVersion,
    scope,
    repository,
    revision,
    analyzer,
    config,
    entry,
    suite,
    node,
    recordedAt,
    identity,
    operations,
    cases,
  } = value;
  if (
    schemaVersion !== 1 ||
    scope !== "runtime-execution" ||
    repository !== index.repository ||
    revision !== index.revision ||
    analyzer !== index.analyzer ||
    config !== index.config ||
    trace.repository !== repository ||
    trace.revision !== revision ||
    trace.analyzer !== analyzer ||
    entry !== trace.entry ||
    trace.direction !== "forward" ||
    trace.slice !== null ||
    !Array.isArray(operations) ||
    operations.length !== trace.steps.length ||
    !trace.steps.every((step, i) => step.id === operations[i])
  )
    throw new Error("Runtime report does not match the indexed revision and forward trace.");
  const file = index.modules.find((m) => m.path === suite);
  if (
    !file ||
    typeof suite !== "string" ||
    !/\.(test|spec)\.ts$/.test(suite) ||
    typeof node !== "string" ||
    !/^v24\.\d+\.\d+$/.test(node) ||
    typeof recordedAt !== "string" ||
    !Number.isFinite(Date.parse(recordedAt)) ||
    new Date(recordedAt).toISOString() !== recordedAt ||
    typeof identity !== "string" ||
    !/^[a-f0-9]{64}$/.test(identity) ||
    !Array.isArray(cases) ||
    !cases.length ||
    cases.length > evaluationCaseLimit
  )
    throw new Error("Invalid runtime test metadata.");
  let endOfCase = 0;
  let total = 0;
  const checked = cases.map((item: unknown): ExecutionCase => {
    if (!record(item) || !record(item["range"])) throw new Error("Invalid case record.");
    const {
      range: { start, end },
      line,
      status,
      elapsedUs,
      cpuUs,
      dropped,
      events,
    } = item;
    if (
      !count(start) ||
      !count(end) ||
      start < endOfCase ||
      end <= start ||
      end > file.length ||
      !count(line) ||
      !line ||
      line > start + 1 ||
      (status !== "passed" && status !== "failed") ||
      !count(elapsedUs) ||
      !count(cpuUs) ||
      !count(dropped) ||
      !Array.isArray(events) ||
      events.length + total > executionLimit ||
      !validEvents(events, trace, elapsedUs)
    )
      throw new Error("Invalid runtime event, timing or test range.");
    endOfCase = end;
    total += events.length;
    return { range: { start, end }, line, status, elapsedUs, cpuUs, dropped, events };
  });
  return {
    schemaVersion,
    scope,
    repository,
    revision,
    analyzer,
    config,
    entry,
    suite,
    node,
    recordedAt,
    identity,
    operations,
    cases: checked,
  };
}
