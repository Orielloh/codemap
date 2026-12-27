import { AsyncLocalStorage } from "node:async_hooks";
import type { ExecutionEvent } from "@codemap/typescript-analysis";

type Mark = Exclude<ExecutionEvent["kind"], "enter" | "exit" | "fail">;
function begin() {
  const start = process.hrtime.bigint();
  const cpu = process.cpuUsage();
  const clock = () => Number((process.hrtime.bigint() - start) / 1000n);
  const events: ExecutionEvent[] = [];
  const result = { events, dropped: 0, elapsedUs: 0, cpuUs: 0 };
  const faults = new WeakMap<object, number>();
  let serial = 0;
  function fault(value: unknown) {
    if (!value || (typeof value !== "object" && typeof value !== "function")) return null;
    let id = faults.get(value);
    if (id === undefined) {
      id = ++serial;
      faults.set(value, id);
    }
    return id;
  }
  return {
    result,
    clock,
    fault,
    open: true,
    close() {
      this.open = false;
      result.elapsedUs = clock();
      const usage = process.cpuUsage(cpu);
      result.cpuUs = usage.user + usage.system;
    },
  };
}

type Scope = { run: ReturnType<typeof begin>; frame: number | null };

export function installRecorder(limit: number) {
  const active = new AsyncLocalStorage<Scope>();
  const records: Scope["run"]["result"][] = [];
  function available(run: Scope["run"]) {
    if (!run.open) return false;
    if (limit > 0) {
      limit--;
      return true;
    }
    run.result.dropped++;
    return false;
  }
  function mark(kind: Mark, step: number, value?: unknown) {
    const scope = active.getStore();
    if (!scope || scope.frame === null || !available(scope.run)) return value;
    const { run, frame } = scope;
    const point = { step, frame, atUs: run.clock() };
    run.result.events.push(
      kind === "throw" || kind === "catch"
        ? { ...point, kind, fault: run.fault(value) }
        : { ...point, kind },
    );
    return value;
  }
  function span(step: number, asyncBody: boolean, body: () => unknown) {
    const scope = active.getStore();
    if (!scope || !available(scope.run)) return body();
    const { run } = scope;
    const events = run.result.events;
    const frame = events.length;
    events.push({ kind: "enter", step, frame, parent: scope.frame, atUs: run.clock() });
    function finish(value: unknown) {
      if (available(run)) events.push({ kind: "exit", step, frame, atUs: run.clock() });
      return value;
    }
    function fail(error: unknown): never {
      if (available(run))
        events.push({ kind: "fail", step, frame, atUs: run.clock(), fault: run.fault(error) });
      throw error;
    }
    try {
      const value = active.run({ run, frame }, body);
      // A synchronous function can hand a promise to its caller without awaiting it.
      return asyncBody && value instanceof Promise ? value.then(finish, fail) : finish(value);
    } catch (error) {
      return fail(error);
    }
  }
  Object.defineProperty(globalThis, "__codemapEvaluation", {
    value: {
      mark,
      span,
      truthy: (step: number, value: unknown) => mark(value ? "true" : "false", step, value),
      nullish: (step: number, value: unknown) =>
        mark(value == null ? "nullish" : "present", step, value),
      test(slot: number, callback: (context: unknown) => unknown) {
        return function (this: unknown, context: unknown) {
          const run = begin();
          records[slot] = run.result;
          try {
            const result = active.run({ run, frame: null }, () => callback.call(this, context));
            if (result instanceof Promise) return result.finally(() => run.close());
            run.close();
            return result;
          } catch (error) {
            run.close();
            throw error;
          }
        };
      },
    },
  });
  return records;
}
