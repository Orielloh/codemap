import type { ExecutionCase, ExecutionEvent } from "./execution.js";
import type { FunctionTrace } from "./trace.js";

export interface Invocation {
  readonly frame: number;
  readonly parent: number | null;
  readonly symbol: string;
  readonly startUs: number;
  endUs: number | null;
  outcome: "open" | "failed" | "returned";
}

export function timeline(trace: FunctionTrace, sample: ExecutionCase) {
  const frames = new Map<number, Invocation>();
  const siblings = new Map<number | null, number>();
  const waiting = new Map<number, { step: number; atUs: number }>();
  const waits = new Map<number, number>();
  const state = new Map<number, number | null>();
  const previous = new Map<string, number>();
  const failures = new Map<number, number[]>();
  let peakSiblings = 0;
  for (const [i, event] of sample.events.entries()) {
    const step = trace.steps[event.step];
    if (!step) throw new Error("Unknown execution operation.");
    const { frame, atUs } = event;
    if (event.kind === "enter") {
      const parent = event.parent;
      frames.set(frame, {
        frame,
        parent,
        symbol: step.symbol,
        startUs: atUs,
        endUs: null,
        outcome: "open",
      });
      const active = (siblings.get(parent) ?? 0) + 1;
      siblings.set(parent, active);
      peakSiblings = Math.max(peakSiblings, active);
      continue;
    }
    const span = frames.get(frame);
    if (!span) throw new Error("Unknown invocation.");
    if (event.kind === "exit" || event.kind === "fail") {
      span.endUs = atUs;
      span.outcome = event.kind === "fail" ? "failed" : "returned";
      siblings.set(span.parent, (siblings.get(span.parent) ?? 1) - 1);
    }
    if (event.kind === "suspend") waiting.set(frame, { step: event.step, atUs });
    if (event.kind === "resume" || event.kind === "catch") {
      const start = waiting.get(frame);
      if (start?.step === event.step) waits.set(i, atUs - start.atUs);
      waiting.delete(frame);
    }
    if (step.kind === "bind" || step.kind === "write") {
      const storage = step.storage;
      if (storage) {
        const owner = storage.scope === "local" ? frame : step.symbol.split("#")[0];
        const key = `${owner}:${storage.offset}`;
        state.set(i, previous.get(key) ?? null);
        previous.set(key, i);
      } else state.set(i, null);
    }
    if ("fault" in event && event.fault !== null) {
      const path = failures.get(event.fault) ?? [];
      path.push(i);
      failures.set(event.fault, path);
    }
  }
  // Enter events are ordered. Merge intervals to avoid charging nested or concurrent time twice.
  let until = 0,
    coveredUs = 0,
    pending = 0;
  const spans = [...frames.values()].map((span) => {
    const { endUs, startUs } = span;
    if (endUs === null) pending++;
    else {
      coveredUs += Math.max(0, endUs - Math.max(startUs, until));
      until = Math.max(until, endUs);
    }
    return { ...span, durationUs: endUs === null ? null : endUs - startUs };
  });
  return {
    spans,
    state,
    failures,
    waits,
    summary: {
      coveredUs,
      pending,
      peakSiblings,
      invocations: spans.length,
      stateEvents: state.size,
      failedInvocations: spans.filter((s) => s.outcome === "failed").length,
    },
  };
}

export function cpuCostUsd(cpuUs: number, usdPerCpuHour: number) {
  if (
    !Number.isSafeInteger(cpuUs) ||
    cpuUs < 0 ||
    !Number.isFinite(usdPerCpuHour) ||
    usdPerCpuHour < 0
  )
    throw new Error("Expected nonnegative CPU time and hourly rate.");
  const price = (cpuUs / 3_600_000_000) * usdPerCpuHour;
  if (!Number.isFinite(price)) throw new Error("Cost exceeds numeric limits.");
  return price;
}

function samePoint(a: ExecutionEvent, b: ExecutionEvent) {
  return (
    a.kind === b.kind &&
    a.step === b.step &&
    a.frame === b.frame &&
    (!("parent" in a) || ("parent" in b && a.parent === b.parent)) &&
    (!("fault" in a) || ("fault" in b && a.fault === b.fault))
  );
}

export function compareExecutions(a: ExecutionCase, b: ExecutionCase) {
  const length = Math.min(a.events.length, b.events.length);
  let divergence: number | null = null;
  for (let i = 0; i < length; i++) {
    const left = a.events[i],
      right = b.events[i];
    if (left && right && !samePoint(left, right)) {
      divergence = i;
      break;
    }
  }
  const partial = !!(a.dropped || b.dropped);
  if (!partial && divergence === null && a.events.length !== b.events.length) divergence = length;
  return {
    divergence,
    partial,
    elapsedDeltaUs: a.elapsedUs - b.elapsedUs,
    cpuDeltaUs: a.cpuUs - b.cpuUs,
  };
}

// Limit potential impact to callers inside this trace. An observation never establishes
// that every caller must fail, or that an unobserved caller is unaffected.
export function failureImpact(
  trace: FunctionTrace,
  sample: ExecutionCase,
  path: readonly number[],
) {
  const escaped = new Set<string>();
  for (const i of path) {
    const event = sample.events[i];
    if (event?.kind !== "fail") continue;
    const step = trace.steps[event.step];
    if (step) escaped.add(step.symbol);
  }
  const incoming = new Map<string, Set<string>>();
  for (const step of trace.steps) {
    if (step.kind !== "call") continue;
    const callers = incoming.get(step.target) ?? new Set<string>();
    callers.add(step.symbol);
    incoming.set(step.target, callers);
  }
  const seen = new Set(escaped);
  for (const id of seen) for (const caller of incoming.get(id) ?? []) seen.add(caller);
  return { escaped: [...escaped], possible: [...seen].filter((id) => !escaped.has(id)) };
}
